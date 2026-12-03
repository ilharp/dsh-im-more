/**
 * The Application Service inbound transport.
 *
 * The profile's `webServer` owns the listener, so this transport registers one anonymous prefix route at the configured
 * path and implements the Application Service API under it: transaction pushes (current and legacy path forms), the
 * `users` query, the `rooms` query (always unknown) and the v1.7 `ping`. Every request is authenticated by `hs_token`,
 * with the legacy `?access_token=` form accepted and refused when it contradicts a Bearer header.
 *
 * A transaction is confirmed only after every event reached intake: a failed event answers `500`, so the homeserver
 * redelivers the batch with the same transaction id and the host's event-id deduplication removes the copies it already
 * stored. That is the opposite of the upstream adapter's confirm-first order, which loses an event whose store failed.
 */

import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { MatrixBot } from './bot.ts'
import { routePath } from './config.ts'
import type { ClientEvent } from './types.ts'

/** The part of `ctx.webServer` this adapter uses. */
interface WebServerLike {
  register(route: {
    kind: 'prefix'
    path: string
    auth: 'anonymous'
    handler: (
      request: IncomingMessage,
      response: ServerResponse,
    ) => void | Promise<void>
  }): () => void
}

/** The prefixes a transaction push uses: the current Application Service path and the legacy one. */
const TRANSACTION_PREFIXES = ['/_matrix/app/v1/transactions/', '/transactions/']

/** The route families whose methods are fixed. */
const PING_PATH = '/_matrix/app/v1/ping'
const USERS_PREFIX = '/_matrix/app/v1/users/'
const ROOMS_PREFIX = '/_matrix/app/v1/rooms/'

/** Compare two secrets without leaking where they differ. */
function secretMatches(expected: string, received: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(received, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** The Bearer token of a request, when it used the current scheme. */
function bearerOf(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match?.[1]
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
  if (response.headersSent) {
    response.end()
    return
  }
  response.writeHead(status, headers)
  response.end()
}

/** Write one JSON answer. */
function writeJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (response.headersSent) {
    response.end()
    return
  }
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

/** The `M_UNRECOGNIZED` answer the specification asks unknown routes to use. */
function writeUnrecognized(response: ServerResponse): void {
  writeJson(response, 404, {
    errcode: 'M_UNRECOGNIZED',
    error: 'Unrecognized request',
  })
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The transaction id of one subpath, when the subpath is a transaction route. */
function transactionIdOf(sub: string): string | undefined {
  for (const prefix of TRANSACTION_PREFIXES) {
    if (!sub.startsWith(prefix)) continue
    const id = sub.slice(prefix.length)
    return id === '' ? undefined : id
  }
  return undefined
}

/** The Application Service transport of one bot. */
export class MatrixAppService {
  private dispose: (() => void) | undefined

  constructor(private readonly bot: MatrixBot) {}

  /** Register the prefix route; a profile without a web server fails with an actionable message. */
  async start(): Promise<void> {
    const webServer = this.bot.ctx.get('webServer') as WebServerLike | undefined
    if (webServer === undefined) {
      throw this.fail(
        'matrix: the Application Service needs a profile-provided webServer; ' +
          "the homeserver must reach the route named by the registration's url",
      )
    }
    this.dispose = webServer.register({
      kind: 'prefix',
      path: routePath(this.bot.config.path),
      auth: 'anonymous',
      handler: (request, response) => this.handle(request, response),
    })
  }

  /** Release the route. */
  async stop(): Promise<void> {
    this.dispose?.()
    this.dispose = undefined
  }

  /** Log a fatal start failure before the caller throws it (`Bot.start` only stores a connect failure). */
  private fail(message: string): Error {
    this.bot.ctx.logger.error(message)
    return new Error(message)
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      const base = routePath(this.bot.config.path)
      const url = new URL(request.url ?? '/', 'http://matrix.invalid')
      const inside =
        base === '/' ||
        url.pathname === base ||
        url.pathname.startsWith(`${base}/`)
      if (!inside) {
        writeUnrecognized(response)
        return
      }
      if (!this.authorized(request, url.searchParams)) {
        writeStatus(response, 403)
        return
      }
      const sub = base === '/' ? url.pathname : url.pathname.slice(base.length)
      const txnId = transactionIdOf(sub)
      if (txnId !== undefined) {
        if (request.method !== 'PUT') {
          writeStatus(response, 405, { allow: 'PUT' })
          return
        }
        await this.transaction(request, response, txnId)
        return
      }
      if (sub === PING_PATH) {
        if (request.method !== 'POST') {
          writeStatus(response, 405, { allow: 'POST' })
          return
        }
        writeJson(response, 200, {})
        return
      }
      if (sub.startsWith(USERS_PREFIX)) {
        if (request.method !== 'GET') {
          writeStatus(response, 405, { allow: 'GET' })
          return
        }
        this.users(response, sub.slice(USERS_PREFIX.length))
        return
      }
      if (sub.startsWith(ROOMS_PREFIX)) {
        if (request.method !== 'GET') {
          writeStatus(response, 405, { allow: 'GET' })
          return
        }
        writeUnrecognized(response)
        return
      }
      writeUnrecognized(response)
    } catch (error) {
      // A route must never leave the listener without an answer.
      this.bot.ctx.logger.warn(
        'matrix: Application Service request failed: %s',
        messageOf(error),
      )
      writeStatus(response, 500)
    }
  }

  /** Whether one request carries the registration's `hs_token` in exactly one consistent form. */
  private authorized(
    request: IncomingMessage,
    query: URLSearchParams,
  ): boolean {
    const bearer = bearerOf(request)
    const legacy = query.get('access_token') ?? undefined
    if (bearer !== undefined && legacy !== undefined && bearer !== legacy)
      return false
    const token = bearer ?? legacy
    if (token === undefined) return false
    return secretMatches(this.bot.config.hsToken, token)
  }

  /** Read and process one transaction; the answer is `200 {}` only after every event reached intake. */
  private async transaction(
    request: IncomingMessage,
    response: ServerResponse,
    txnId: string,
  ): Promise<void> {
    const body = await readBody(request)
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch (error) {
      this.bot.ctx.logger.warn(
        'matrix: cannot parse transaction %s: %s',
        txnId,
        messageOf(error),
      )
      writeStatus(response, 400)
      return
    }
    if (typeof parsed !== 'object' || parsed === null) {
      writeStatus(response, 400)
      return
    }
    const events = (parsed as { events?: unknown }).events
    if (!Array.isArray(events)) {
      writeStatus(response, 400)
      return
    }
    try {
      for (const raw of events) {
        if (typeof raw !== 'object' || raw === null) continue
        const session = await this.bot.decode(raw as ClientEvent)
        if (session !== undefined) await this.bot.receive(session)
      }
    } catch (error) {
      this.bot.noteRuntimeError(error)
      this.bot.ctx.logger.warn(
        'matrix: transaction %s failed; the homeserver redelivers it: %s',
        txnId,
        messageOf(error),
      )
      writeStatus(response, 500)
      return
    }
    writeJson(response, 200, {})
  }

  /** Answer the `users` query: only the AS virtual user exists. */
  private users(response: ServerResponse, encoded: string): void {
    let userId = encoded
    try {
      userId = decodeURIComponent(encoded)
    } catch {
      // A malformed escape is simply not a user this service owns.
    }
    if (userId !== this.bot.selfId) {
      writeUnrecognized(response)
      return
    }
    writeJson(response, 200, {})
  }
}
