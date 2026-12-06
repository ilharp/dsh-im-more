import { Context, Service } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Config, MatrixBot } from '../src/adapter.ts'
import type { MatrixConfig } from '../src/adapter.ts'
import type { ClientEvent, Sync } from '../src/types.ts'

/** The virtual user of the base configuration. */
export const SELF_ID = '@dshbot:matrix.test'
/** The room every test event belongs to. */
export const ROOM_ID = '!room:matrix.test'
/** A target a render publishes into. */
export const GROUP_TARGET = { chat: { id: ROOM_ID, type: 'group' as const } }

/** One recorded route of the fake web server. */
export interface FakeRoute {
  kind: string
  path: string
  auth: string | undefined
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>
}

/** Stand-in for the profile's `webServer` service. */
export class FakeWebServer extends Service {
  readonly routes: FakeRoute[] = []

  constructor(ctx: Context) {
    super(ctx, 'webServer')
  }

  register(route: FakeRoute): () => void {
    this.routes.push(route)
    return () => {
      const index = this.routes.indexOf(route)
      if (index >= 0) this.routes.splice(index, 1)
    }
  }
}

/** The smallest valid configuration; schemastery fills the rest. */
export const BASE_CONFIG = {
  host: 'matrix.test',
  id: 'dshbot',
  asToken: 'as-secret',
  hsToken: 'hs-secret',
} as MatrixConfig

/**
 * Mount one adapter on a fresh context without connecting it.
 * @param overrides - configuration fields to replace.
 * @param options - `webServer` mounts the fake service; `deterministicUpload: false` keeps the real upload.
 * @returns the context, the bot and its validated configuration.
 */
export async function mountMatrix(
  overrides: Partial<MatrixConfig> = {},
  options: { webServer?: boolean; deterministicUpload?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const config = Config({ ...BASE_CONFIG, ...overrides })
  const bot = new MatrixBot(ctx, config)
  if (options.deterministicUpload !== false) {
    bot.upload = async (ref) => ({ key: `matrix:${ref.kind}:${ref.src}` })
  }
  return { ctx, bot, config }
}

/** One request the fake transport answered. */
export interface ApiCall {
  method: string
  path: string
  query: URLSearchParams
  /** JSON text or raw bytes, as the transport encoded them. */
  body: unknown
  headers: Headers
}

/** What the fake platform answers for one request. */
export type ApiAnswer = (call: ApiCall) => Response | Promise<Response>

/** A JSON answer. */
export function jsonAnswer(body: unknown, init: ResponseInit = {}): Response {
  return Response.json(body, init)
}

/**
 * Route every API request of a context through `answer`, recording what was asked for.
 * @param ctx - the context whose `http` service makes the requests.
 * @param answer - the platform stand-in.
 * @returns the recorded calls.
 */
export function hookApi(
  ctx: Context,
  answer: ApiAnswer = (call) => {
    throw new Error(
      `unexpected Matrix call ${call.method} ${call.path} in this test`,
    )
  },
): ApiCall[] {
  const calls: ApiCall[] = []
  ctx.on('http/fetch', async (url, init) => {
    calls.push({
      method: init.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: init.body,
      headers: new Headers(init.headers as Record<string, string> | undefined),
    })
    return await answer({
      method: init.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: init.body,
      headers: new Headers(init.headers as Record<string, string> | undefined),
    })
  })
  return calls
}

/** Answer by request path, failing the test on an unexpected call. */
export function answering(
  table: Record<string, (call: ApiCall) => Response | Promise<Response>>,
): ApiAnswer {
  return (call) => {
    const handler = table[call.path]
    if (handler === undefined) {
      throw new Error(`unexpected Matrix call ${call.method} ${call.path}`)
    }
    return handler(call)
  }
}

/** The JSON body of one request. */
export function bodyOf(call: ApiCall): Record<string, unknown> {
  if (typeof call.body === 'string')
    return JSON.parse(call.body) as Record<string, unknown>
  if (call.body instanceof Uint8Array)
    return JSON.parse(Buffer.from(call.body).toString('utf8')) as Record<
      string,
      unknown
    >
  throw new Error('the request carried no JSON body')
}

/** A response object the fake request handlers can write to. */
export function fakeResponse() {
  const state = {
    status: 0,
    headers: {} as Record<string, string>,
    body: '',
    headersSent: false,
  }
  const response = {
    writeHead(status: number, headers?: Record<string, string>) {
      state.status = status
      state.headers = headers ?? {}
      state.headersSent = true
      return response
    },
    end(body?: string) {
      state.body = body ?? ''
    },
    get headersSent() {
      return state.headersSent
    },
  } as unknown as ServerResponse
  return { response, state }
}

/** A request whose body is `body`, headers are `headers` and URL is `path`. */
export function fakeRequest(
  body: string,
  headers: Record<string, string> = {},
  method = 'POST',
  path = '/matrix/_matrix/app/v1/transactions/txn-1',
): IncomingMessage {
  const request = Readable.from([
    Buffer.from(body),
  ]) as unknown as IncomingMessage
  request.method = method
  request.headers = headers
  request.url = path
  return request
}

/** A body carrying an empty transaction. */
export const EMPTY_TRANSACTION = JSON.stringify({ events: [] })

/** Sessions the bot would publish, with `receive` replaced. */
export function captureSessions(bot: MatrixBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
}

/** One wire event with the fields the decoder always sees. */
export function matrixEvent(overrides: Partial<ClientEvent> = {}): ClientEvent {
  return {
    content: {},
    event_id: '$event-1',
    origin_server_ts: 1_700_000_000_000,
    room_id: ROOM_ID,
    sender: '@alice:matrix.test',
    type: 'm.room.message',
    ...overrides,
  }
}

/** One `m.room.message` event. */
export function messageEvent(
  content: Record<string, unknown>,
  overrides: Partial<ClientEvent> = {},
): ClientEvent {
  return matrixEvent({ content, ...overrides })
}

/** One text message event. */
export function textEvent(
  body = 'hello',
  content: Record<string, unknown> = {},
): ClientEvent {
  return messageEvent({ msgtype: 'm.text', body, ...content })
}

/** One `m.room.member` state event. */
export function memberEvent(
  userId: string,
  membership: string,
  overrides: Partial<ClientEvent> = {},
): ClientEvent {
  return matrixEvent({
    type: 'm.room.member',
    state_key: userId,
    content: { membership },
    ...overrides,
  })
}

/** One sync answer with no rooms. */
export function syncAnswer(overrides: Partial<Sync> = {}): Sync {
  return { next_batch: 's1', ...overrides }
}
