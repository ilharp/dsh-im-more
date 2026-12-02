/**
 * The webhook transport.
 *
 * The Cloud API has no long connection, polling or gateway: Meta posts every event to one public HTTPS callback, and
 * the subscription is confirmed once by a `GET` handshake on the same path. The route is registered on the profile's
 * `webServer`, which owns the listener and the public address; the adapter keeps the handler anonymous and
 * authenticates every delivery with the App Secret.
 *
 * A delivery is acknowledged only after intake stored every message it carries, so a retrying platform can resend a
 * delivery whose intake failed, and every refusal happens before any work is done.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WhatsappBot } from '../bot.ts'
import { routePath } from '../config.ts'
import { decodeChange } from '../decode.ts'
import {
  constantTimeEqual,
  matchesSignature,
  SIGNATURE_HEADER,
} from '../signature.ts'
import type { WebhookBody } from '../types.ts'

/** The part of `ctx.webServer` this adapter registers on. */
export interface WebServerLike {
  register(route: WebHandlerRoute): () => void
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

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One header of an inbound request, when it arrived exactly once. */
function headerOf(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  return typeof value === 'string' ? value : undefined
}

/** One plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read a request body to its end. The platform publishes no delivery-size limit, so the adapter imposes none. */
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

/** Write one answer with a body. */
function writeBody(
  response: ServerResponse,
  status: number,
  body: string,
  contentType: string,
): void {
  response.writeHead(status, { 'content-type': contentType })
  response.end(body)
}

/**
 * Whether a parsed JSON value is a delivery this handler can read.
 *
 * A change of the `messages` field carries the routing key, so its value is validated down to that key; every other
 * change family is only logged, so its value is taken as it came.
 * @param value - the parsed JSON value.
 * @returns whether the value is a webhook delivery.
 */
function isWebhookBody(value: unknown): value is WebhookBody {
  if (
    !isRecord(value) ||
    typeof value.object !== 'string' ||
    !Array.isArray(value.entry)
  )
    return false
  for (const entry of value.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) return false
    for (const change of entry.changes) {
      if (
        !isRecord(change) ||
        typeof change.field !== 'string' ||
        !isRecord(change.value)
      )
        return false
      if (change.field !== 'messages') continue
      const current = change.value
      if (
        !isRecord(current.metadata) ||
        typeof current.metadata.phone_number_id !== 'string'
      )
        return false
      if (current.messages !== undefined && !Array.isArray(current.messages))
        return false
      if (current.statuses !== undefined && !Array.isArray(current.statuses))
        return false
    }
  }
  return true
}

/**
 * The webhook route.
 *
 * `start` registers the one route that answers both the handshake and every delivery; `stop` releases it.
 */
export class WhatsappWebhook {
  private dispose: (() => void) | undefined

  constructor(
    private readonly bot: WhatsappBot,
    private readonly webServer: WebServerLike,
  ) {}

  /** Register the route. */
  start(): void {
    this.dispose = this.webServer.register({
      kind: 'exact',
      path: routePath(this.bot.config.webhook.path),
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
  }

  /** Release the route. */
  stop(): void {
    this.dispose?.()
    this.dispose = undefined
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      if (request.method === 'GET') {
        this.verify(request, response)
        return
      }
      if (request.method !== 'POST') {
        writeStatus(response, 405, { allow: 'GET, POST' })
        return
      }
      await this.deliver(request, response)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'whatsapp: webhook delivery failed: %s',
        messageOf(error),
      )
      if (!response.headersSent) writeStatus(response, 500)
      else response.end()
    }
  }

  /**
   * The subscription handshake: `hub.mode` and `hub.verify_token` are checked, then `hub.challenge` is echoed.
   *
   * The token is a value a human typed into the Meta app panel, not a secret of the API surface, but it is compared in
   * constant time like the signature so the endpoint is not an oracle for it.
   */
  private verify(request: IncomingMessage, response: ServerResponse): void {
    const query = new URL(request.url ?? '', 'http://localhost').searchParams
    const mode = query.get('hub.mode')
    const challenge = query.get('hub.challenge')
    const token = query.get('hub.verify_token') ?? undefined
    if (
      mode !== 'subscribe' ||
      challenge === null ||
      !constantTimeEqual(this.bot.config.verifyToken, token)
    ) {
      writeStatus(response, 403)
      return
    }
    writeBody(response, 200, challenge, 'text/plain')
  }

  /** Verify, parse and store one delivery. */
  private async deliver(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    // A request without a signature is not from Meta; there is no reason to read its body.
    const received = headerOf(request, SIGNATURE_HEADER)
    if (received === undefined) {
      writeStatus(response, 401)
      return
    }
    const body = await readBody(request)
    // The signature covers the body as it arrived, so it is verified before the body is interpreted.
    if (!matchesSignature(this.bot.config.secret, body, received)) {
      writeStatus(response, 401)
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'whatsapp: cannot parse a webhook delivery: %s',
        messageOf(error),
      )
      writeStatus(response, 400)
      return
    }
    if (!isWebhookBody(parsed)) {
      this.bot.ctx.logger.warn(
        'whatsapp: a webhook delivery is not a WhatsApp payload',
      )
      writeStatus(response, 400)
      return
    }
    if (parsed.object !== 'whatsapp_business_account') {
      // Another Meta product shares the app secret; its deliveries are none of this adapter's business.
      this.bot.ctx.logger.debug(
        'whatsapp: ignoring a %s delivery',
        parsed.object,
      )
      writeStatus(response, 200)
      return
    }
    for (const entry of parsed.entry) {
      for (const change of entry.changes) {
        // One callback address serves every number of the app; each row answers only its own number.
        if (
          change.field === 'messages' &&
          change.value.metadata.phone_number_id !==
            this.bot.config.phoneNumberId
        ) {
          this.bot.ctx.logger.debug(
            'whatsapp: skipping a change of number %s',
            change.value.metadata.phone_number_id,
          )
          continue
        }
        for (const session of decodeChange(this.bot, change))
          await this.bot.receive(session)
      }
    }
    writeStatus(response, 200)
  }
}
