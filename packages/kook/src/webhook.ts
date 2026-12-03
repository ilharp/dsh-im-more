/**
 * Webhook transport (`protocol: 'http'`).
 *
 * The profile's `webServer` owns the listener, so this transport only registers one anonymous route at `path` and
 * checks every request itself: `verify_token` must match the platform-issued token, and the challenge handshake is
 * answered within the one second KOOK allows.
 *
 * The platform is confirmed only after `bot.receive` accepted the frame; a failure answers `500`, which makes KOOK
 * redeliver (2/4/8/16/32/64 s, at most five times). The cost is that a slow intake occasionally exceeds the one-second
 * challenge budget and triggers a redelivery, which the host de-duplicates on `msg_id`.
 *
 * KOOK only configures callbacks in the developer console, so there is nothing to register with the platform here and
 * no `publicUrl` option; the operator must append `?compress=0` to the callback URL because v1 does not decompress
 * bodies.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { KookBot } from './bot.ts'
import { routePath } from './config.ts'
import { decodeEvent } from './decode.ts'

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

/** One JSON object of an inbound body. */
type Dict = Record<string, unknown>

function asRecord(value: unknown): Dict | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Dict)
    : undefined
}

function asString(value: unknown): string | undefined {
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

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The Webhook transport of one bot. */
export class KookWebhook {
  private dispose: (() => void) | undefined

  constructor(private readonly bot: KookBot) {}

  /** Register the route; a profile without a web server fails with an actionable message. */
  async start(): Promise<void> {
    const webServer = this.bot.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      throw this.failStart(
        'kook: protocol "http" needs a profile-provided webServer; use protocol "ws" instead',
      )
    }
    this.dispose = webServer.register({
      kind: 'exact',
      path: routePath(this.bot.config.path),
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
    // A webhook bot is online as soon as its callback URL is configured on the platform; there is no HELLO.
    this.bot.online()
  }

  /** Release the route. The platform keeps posting to it until the console's callback URL changes. */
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
      const body = await readBody(request)
      // The platform's JSON is untyped wire data; the fields this handler reads are narrowed one by one below.
      let parsed: any
      try {
        parsed = JSON.parse(body)
      } catch (error) {
        // A compressed body (the callback URL without `?compress=0`) lands here; the status is the diagnosis.
        this.bot.ctx.logger.warn(
          'kook: cannot parse a webhook body: %s',
          messageOf(error),
        )
        writeStatus(response, 400)
        return
      }
      const frame = asRecord(parsed)
      const data = asRecord(frame?.d)
      if (frame === undefined || data === undefined) {
        writeStatus(response, 400)
        return
      }
      const verifyToken = asString(data.verify_token)
      if (verifyToken !== this.bot.config.verifyToken) {
        writeStatus(response, 403)
        return
      }
      const challenge = asString(data.challenge)
      if (challenge !== undefined && challenge !== '') {
        // The platform's one-time handshake: answer in under a second with the same string.
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ challenge }))
        return
      }
      // `data` is the same object narrowed field by field; the decoder takes the untyped payload whole.
      const rawData: any = frame.d
      const session = decodeEvent(this.bot, rawData)
      if (session !== undefined) await this.bot.receive(session)
      writeStatus(response, 200)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'kook: webhook delivery failed: %s',
        messageOf(error),
      )
      if (!response.headersSent) writeStatus(response, 500)
      else response.end()
    }
  }
}
