/**
 * HTTP callback transport (`protocol: 'http'`).
 *
 * The platform posts bot messages to a URL configured in the developer console; the adapter registers that path on the
 * profile's `webServer` and verifies the request with the platform's own `secret`
 * (`Base64(HMAC-SHA256(key = secret, message = timestamp + "\n" + secret))`).
 *
 * The handler answers `200` once the message is stored and `500` when intake failed, so a retrying platform can resend;
 * every refusal is answered before any work is done.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DingtalkBot } from '../bot.ts'
import { routePath } from '../config.ts'
import { decodeMessage } from '../decode.ts'
import type { Message } from '../types/index.ts'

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

/** How far a request's `timestamp` may be from now; the platform documents an hour. */
export const TIMESTAMP_WINDOW_MS = 60 * 60 * 1_000

/**
 * The `sign` header value of one request.
 *
 * @param secret - the application Client Secret.
 * @param timestamp - the request's `timestamp` header.
 * @returns the base64 HMAC-SHA256 of `timestamp + "\n" + secret`.
 */
export function signOf(secret: string, timestamp: string): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}\n${secret}`)
    .digest('base64')
}

/**
 * Compare two signatures without leaking where they differ.
 *
 * @param expected - the signature computed from the headers.
 * @param received - the signature the request carried.
 * @returns whether they are equal.
 */
export function matchesSign(expected: string, received: string): boolean {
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

/** Read a request body to its end. The adapter imposes no size limit of its own. */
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

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The HTTP callback transport.
 *
 * The route is anonymous at the Web server layer and authenticated by the platform's signature, so a profile without
 * `webServer` fails loudly instead of silently receiving nothing.
 */
export class DingtalkWebhook {
  private dispose: (() => void) | undefined

  constructor(private readonly bot: DingtalkBot) {}

  /** Register the route over the profile's `webServer`. */
  async start(): Promise<void> {
    const webServer = this.bot.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      throw this.failStart(
        'dingtalk: protocol "http" needs a profile-provided webServer; use protocol "ws" instead',
      )
    }
    // A profile that cannot mint a token cannot answer a callback either, so the failure surfaces at start rather than
    // on the first incoming message.
    await this.bot.tokens.get()
    this.dispose = webServer.register({
      kind: 'exact',
      path: routePath(this.bot.config.path),
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
    this.bot.online()
  }

  /** Release the route. */
  async stop(): Promise<void> {
    this.dispose?.()
    this.dispose = undefined
  }

  /**
   * Log a fatal start failure before the caller throws it, because `Bot.start` only stores a connect failure on
   * `bot.error`.
   *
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
      const timestamp = headerOf(request, 'timestamp')
      const sign = headerOf(request, 'sign')
      if (timestamp === undefined || sign === undefined) {
        writeStatus(response, 401)
        return
      }
      const sentAt = Number(timestamp)
      if (
        !Number.isFinite(sentAt) ||
        Math.abs(Date.now() - sentAt) > TIMESTAMP_WINDOW_MS
      ) {
        writeStatus(response, 401)
        return
      }
      const body = await readBody(request)
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch (error) {
        this.bot.ctx.logger.warn(
          'dingtalk: cannot parse a callback request: %s',
          messageOf(error),
        )
        writeStatus(response, 400)
        return
      }
      if (typeof parsed !== 'object' || parsed === null) {
        writeStatus(response, 400)
        return
      }
      if (!matchesSign(signOf(this.bot.config.secret, timestamp), sign)) {
        writeStatus(response, 401)
        return
      }
      const session = decodeMessage(this.bot, parsed as Message)
      if (session !== undefined) await this.bot.receive(session)
      writeStatus(response, 200)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'dingtalk: HTTP callback delivery failed: %s',
        messageOf(error),
      )
      if (!response.headersSent) writeStatus(response, 500)
      else response.end()
    }
  }
}
