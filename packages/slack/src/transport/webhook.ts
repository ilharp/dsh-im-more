/**
 * Events API transport (`protocol: 'http'`).
 *
 * The profile's `webServer` owns the listener, so this transport only registers one anonymous route at `path` and
 * authenticates every request itself: `v0:` HMAC-SHA256 over `v0:<timestamp>:<raw body>`, inside a five-minute window
 * and compared in constant time. Interactive payloads (a form body) are refused, because v1 publishes no controls.
 *
 * `event_callback` is answered `200` before its event reaches intake. Slack redelivers whatever it could not confirm
 * within three seconds and gives up after three retries, so a slow intake must not delay the confirmation; the cost is
 * that a crash between the confirmation and the store loses the event.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SlackBot } from '../bot.ts'
import { routePath } from '../config.ts'
import { decodeEvent } from '../decode.ts'
import type { SlackEnvelopeLike } from '../decode.ts'

/** The part of `ctx.webServer` this adapter uses. */
interface WebServerLike {
  register(route: {
    kind: 'exact'
    path: string
    auth: 'anonymous'
    handler: (
      request: IncomingMessage,
      response: ServerResponse,
    ) => void | Promise<void>
  }): () => void
}

/** How far a request's timestamp may be from now before it is refused as a replay. */
const TIMESTAMP_WINDOW_SECONDS = 5 * 60

/**
 * The `X-Slack-Signature` value of one request.
 * @param signing - the app's signing secret.
 * @param timestamp - `X-Slack-Request-Timestamp`.
 * @param body - the raw request body, before parsing.
 * @returns `v0=<hex digest>`.
 */
export function signatureOf(
  signing: string,
  timestamp: string,
  body: string,
): string {
  const digest = createHmac('sha256', signing)
    .update(`v0:${timestamp}:${body}`)
    .digest('hex')
  return `v0=${digest}`
}

/**
 * Compare two signature strings without leaking where they differ.
 * @param expected - the signature computed from the body.
 * @param received - the signature the request carried.
 * @returns whether they are equal.
 */
export function matchesSignature(expected: string, received: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(received, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** One header of an inbound request, when it arrived exactly once. */
function headerOf(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  return typeof value === 'string' ? value : undefined
}

/** Read a request body to its end. The adapter imposes no size limit, as the upstream plugin does not. */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
    )
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Answer one request without a body. */
function writeStatus(
  response: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, headers)
  response.end()
}

/** Confirm one request: `200` with the plain-text body Slack's own examples use. */
function writeOk(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('ok')
}

/** Whether a request body claims to be JSON. */
function isJson(contentType: string | undefined): boolean {
  if (contentType === undefined) return false
  return contentType.split(';')[0]!.trim().toLowerCase() === 'application/json'
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The Events API transport of one bot. */
export class SlackWebhook {
  private dispose: (() => void) | undefined

  constructor(private readonly bot: SlackBot) {}

  /** Register the route; a profile without a web server fails with an actionable message. */
  async start(): Promise<void> {
    const webServer = this.bot.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      throw this.failStart(
        'slack: protocol "http" needs a profile-provided webServer; use protocol "ws" instead',
      )
    }
    this.dispose = webServer.register({
      kind: 'exact',
      path: routePath(this.bot.config.path),
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
    this.bot.online()
  }

  /** Release the route. The platform keeps posting to it until the app's Request URL changes. */
  async stop(): Promise<void> {
    this.dispose?.()
    this.dispose = undefined
  }

  /**
   * Log a fatal start failure before the caller throws it, because `Bot.start` only stores a connect failure on
   * `bot.error`.
   * @param message - error text that also names the corrective action.
   * @returns the error for the caller to throw.
   */
  private failStart(message: string): Error {
    this.bot.ctx.logger.error(message)
    return new Error(message)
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
      if (!isJson(headerOf(request, 'content-type'))) {
        // The Events API posts JSON; an Interactivity payload (`payload=<json>`) is a form body and out of scope.
        writeStatus(response, 400)
        return
      }
      const timestamp = headerOf(request, 'x-slack-request-timestamp')
      const signature = headerOf(request, 'x-slack-signature')
      if (timestamp === undefined || signature === undefined) {
        writeStatus(response, 401)
        return
      }
      const seconds = Number(timestamp)
      const now = Math.floor(Date.now() / 1000)
      if (
        !Number.isFinite(seconds) ||
        Math.abs(now - seconds) > TIMESTAMP_WINDOW_SECONDS
      ) {
        writeStatus(response, 403)
        return
      }
      // The signature covers the raw bytes, so the body is read before JSON.parse and never re-serialized.
      const body = await readBody(request)
      const expected = signatureOf(this.bot.config.signing, timestamp, body)
      if (!matchesSignature(expected, signature)) {
        writeStatus(response, 403)
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch (error) {
        this.bot.ctx.logger.warn(
          'slack: cannot parse an Events API request: %s',
          messageOf(error),
        )
        writeStatus(response, 400)
        return
      }
      if (typeof parsed !== 'object' || parsed === null) {
        writeStatus(response, 400)
        return
      }
      const retryNum = headerOf(request, 'x-slack-retry-num')
      if (retryNum !== undefined) {
        // Redelivery is not skipped: `event_id` dedupe keeps the copy out of the store, while a skipped retry would be
        // a lost message whenever an earlier attempt failed after the platform had given up on it.
        this.bot.ctx.logger.debug(
          'slack: redelivery #%s (%s)',
          retryNum,
          headerOf(request, 'x-slack-retry-reason') ?? 'no reason given',
        )
      }
      const type = (parsed as { type?: unknown }).type
      if (type === 'url_verification') {
        const challenge = (parsed as { challenge?: unknown }).challenge
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            challenge: typeof challenge === 'string' ? challenge : '',
          }),
        )
        return
      }
      if (type === 'event_callback') {
        // Confirm first: the delivery timeout is three seconds, and intake may take longer.
        writeOk(response)
        await this.deliver(parsed)
        return
      }
      writeOk(response)
      this.bot.ctx.logger.debug(
        'slack: ignored an Events API request of type "%s"',
        String(type ?? 'unknown'),
      )
    } catch (error) {
      this.bot.ctx.logger.warn(
        'slack: Events API delivery failed: %s',
        messageOf(error),
      )
      if (!response.headersSent) writeStatus(response, 500)
      else response.end()
    }
  }

  /** Hand one confirmed event to intake; a failed intake is logged because the confirmation already went out. */
  private async deliver(envelope: SlackEnvelopeLike): Promise<void> {
    let session
    try {
      session = decodeEvent(this.bot, envelope)
    } catch (error) {
      this.bot.ctx.logger.error(
        'slack: cannot decode an event: %s',
        messageOf(error),
      )
      return
    }
    if (session === undefined) {
      this.bot.ctx.logger.debug(
        'slack: ignored an %s event',
        envelope.event?.type ?? 'unknown',
      )
      return
    }
    try {
      await this.bot.receive(session)
    } catch (error) {
      this.bot.ctx.logger.error('slack: intake failed: %s', messageOf(error))
    }
  }
}
