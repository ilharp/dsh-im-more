/**
 * The webhook transport.
 *
 * LINE has no long connection, polling or gateway: the only inbound path is an HTTPS POST to a URL configured in the
 * console. The route is registered on the profile's `webServer`, which owns the listener and the public address; the
 * adapter keeps the handler anonymous and authenticates every request with the channel secret.
 *
 * The handler answers `200` only after intake stored the events, so a retrying platform can resend a failed delivery,
 * and it answers every refusal before any work is done.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { LineBot } from '../bot.ts'
import { publicBase, routePath } from '../config.ts'
import { decodeEvent } from '../decode.ts'
import { matchesSignature, signatureOf } from '../signature.ts'
import type {
  EventSource,
  WebhookEvent,
  WebhookRequestBody,
} from '../types/index.ts'

/** The part of `ctx.webServer` this adapter registers on. */
export interface WebServerLike {
  register(route: WebHandlerRoute | WebResourceRoute): () => void
}

/** One exact path answered by a handler that owns the whole response. */
export interface WebHandlerRoute {
  kind: 'exact'
  path: string
  auth: 'anonymous'
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>
}

/** One path prefix answered by a Fetch resource. */
export interface WebResourceRoute {
  kind: 'prefix'
  path: string
  auth: 'anonymous'
  resource: (request: Request) => Promise<Response>
}

/** Header LINE signs the request with. */
const SIGNATURE_HEADER = 'x-line-signature'

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One header of an inbound request, when it arrived exactly once. */
function headerOf(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  return typeof value === 'string' ? value : undefined
}

/** Read a request body to its end. LINE publishes no body-size limit, so the adapter imposes none. */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
    )
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Write one bodiless answer. */
function writeStatus(
  response: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, headers)
  response.end()
}

/** One event source, when the payload names a conversation kind this adapter knows. */
function isEventSource(value: unknown): value is EventSource {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  switch (record.type) {
    case 'user':
      return typeof record.userId === 'string'
    case 'group':
      return typeof record.groupId === 'string'
    case 'room':
      return typeof record.roomId === 'string'
    default:
      return false
  }
}

/** One event envelope, as far as decoding needs it: a type, a channel mode, a time and a source. */
function isWebhookEvent(value: unknown): value is WebhookEvent {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.type === 'string' &&
    (record.mode === 'active' || record.mode === 'standby') &&
    typeof record.timestamp === 'number' &&
    isEventSource(record.source)
  )
}

/**
 * The parsed webhook body, when its envelope is complete.
 *
 * @param value - the parsed JSON value.
 * @returns the typed body, or undefined when the value is not a webhook body.
 */
function parseWebhookBody(value: unknown): WebhookRequestBody | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.destination !== 'string') return undefined
  if (!Array.isArray(record.events)) return undefined
  const events: WebhookEvent[] = []
  for (const item of record.events) {
    if (!isWebhookEvent(item)) return undefined
    events.push(item)
  }
  return { destination: record.destination, events }
}

/**
 * The webhook route.
 *
 * `start` registers the route and `announce` points the channel at it, so the media route of the same connect is in
 * place before the channel starts delivering anything.
 */
export class LineWebhook {
  private dispose: (() => void) | undefined

  constructor(
    private readonly bot: LineBot,
    private readonly webServer: WebServerLike,
  ) {}

  /** Register the route. */
  start(): void {
    const path = routePath(this.bot.config.webhook.path)
    this.dispose = this.webServer.register({
      kind: 'exact',
      path,
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
  }

  /**
   * Point the channel at the registered route and read the endpoint state back.
   *
   * A profile that cannot receive anything fails at connect with an actionable message instead of silently getting no
   * events; the route is released on that failure so a half-configured connect leaves nothing behind.
   */
  async announce(): Promise<void> {
    try {
      await this.bot.internal.setWebhookEndpoint({
        endpoint: `${publicBase(this.bot.config.publicUrl)}${routePath(this.bot.config.webhook.path)}`,
      })
    } catch (error) {
      this.stop()
      this.bot.ctx.logger.error(
        'line: setWebhookEndpoint failed: %s',
        messageOf(error),
      )
      throw error
    }
    await this.readBackEndpoint()
  }

  /** Release the route. The channel keeps its endpoint: clearing it would point LINE at a 404. */
  stop(): void {
    this.dispose?.()
    this.dispose = undefined
  }

  /**
   * Read the endpoint state back after registering it.
   *
   * A channel whose "Use webhook" switch is off answers `active: false`; the console takes up to a minute to apply the
   * new endpoint, so this only warns and never fails the connect.
   */
  private async readBackEndpoint(): Promise<void> {
    try {
      const state = await this.bot.internal.getWebhookEndpoint()
      if (!state.active) {
        this.bot.ctx.logger.warn(
          'line: the webhook endpoint is not active; turn on "Use webhook" in the LINE console',
        )
      }
    } catch (error) {
      this.bot.ctx.logger.warn(
        'line: the webhook endpoint could not be read back: %s',
        messageOf(error),
      )
    }
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      if (request.method !== 'POST') {
        writeStatus(response, 405, { allow: 'POST' })
        return
      }
      // A request without a signature is not from LINE; there is no reason to read its body.
      const received = headerOf(request, SIGNATURE_HEADER)
      if (received === undefined) {
        writeStatus(response, 401)
        return
      }
      const body = await readBody(request)
      // The signature covers the body as it arrived, so it is verified before the body is interpreted.
      if (
        !matchesSignature(signatureOf(this.bot.config.secret, body), received)
      ) {
        writeStatus(response, 401)
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch (error) {
        this.bot.ctx.logger.warn(
          'line: cannot parse a webhook request: %s',
          messageOf(error),
        )
        writeStatus(response, 400)
        return
      }
      const payload = parseWebhookBody(parsed)
      if (payload === undefined) {
        writeStatus(response, 400)
        return
      }
      if (payload.destination !== this.bot.selfId) {
        writeStatus(response, 403)
        return
      }
      if (payload.events.length === 0) {
        // The console sends an eventless body to probe the endpoint; it has to answer 200.
        writeStatus(response, 200)
        return
      }
      for (const event of payload.events) {
        const session = decodeEvent(this.bot, event)
        if (session !== undefined) await this.bot.receive(session)
      }
      writeStatus(response, 200)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'line: webhook delivery failed: %s',
        messageOf(error),
      )
      if (!response.headersSent) writeStatus(response, 500)
      else response.end()
    }
  }
}
