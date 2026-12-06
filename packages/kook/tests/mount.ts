import { Context, Service } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import type {} from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Config, KookBot } from '../src/adapter.ts'
import type { KookConfig } from '../src/adapter.ts'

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

/** Mount one adapter on a fresh context without starting a transport. */
export async function mountKook(
  overrides: Partial<KookConfig> = {},
  options: { webServer?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const config = Config({
    token: 'kook-token',
    selfId: '10000',
    protocol: 'ws',
    ...overrides,
  } as KookConfig)
  const bot = new KookBot(ctx, config)
  // Deterministic keys so conformance, goldens and send tests render the same payloads on every run.
  bot.upload = async (ref) => ({ key: `kook-media:${ref.kind}:${ref.src}` })
  return { ctx, bot, config }
}

/** One API request the fake transport answered. */
export interface ApiCall {
  method: string
  path: string
  query: URLSearchParams
  /** JSON text, multipart body, or bytes, as the transport encoded it. */
  body: unknown
  headers: Headers
}

/** What the fake platform answers for one request. */
export type ApiAnswer = (call: ApiCall) => Response | Promise<Response>

/** A `{ code: 0, message, data }` envelope answer. */
export function envelope(data: unknown, init: ResponseInit = {}): Response {
  return Response.json({ code: 0, message: '操作成功', data }, init)
}

/** A non-zero business code answer. */
export function refusal(
  code: number,
  message = '操作失败',
  init: ResponseInit = {},
): Response {
  return Response.json({ code, message, data: null }, init)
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
      `unexpected KOOK call ${call.method} ${call.path} in this test`,
    )
  },
): ApiCall[] {
  const calls: ApiCall[] = []
  ctx.on('http/fetch', async (url, init) => {
    const call: ApiCall = {
      method: init.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: init.body,
      headers: new Headers(init.headers as Record<string, string> | undefined),
    }
    calls.push(call)
    return await answer(call)
  })
  return calls
}

/** Answer by endpoint path, failing the test on an unexpected call. */
export function answering(
  table: Record<string, (call: ApiCall) => Response | Promise<Response>>,
): ApiAnswer {
  return (call) => {
    const handler = table[call.path]
    if (handler === undefined) {
      throw new Error(`unexpected KOOK call ${call.method} ${call.path}`)
    }
    return handler(call)
  }
}

/** The JSON body of one request. */
export function bodyOf(call: ApiCall): Record<string, unknown> {
  if (typeof call.body === 'string') {
    return JSON.parse(call.body) as Record<string, unknown>
  }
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

/** A request whose body is `body` and whose headers are `headers`. */
export function fakeRequest(
  body: string,
  headers: Record<string, string> = {},
  method = 'POST',
): IncomingMessage {
  const request = Readable.from([
    Buffer.from(body),
  ]) as unknown as IncomingMessage
  request.method = method
  request.headers = headers
  return request
}

/** A WebSocket stand-in the adapter can send on and that a test can drive. */
export class FakeWebSocket {
  readonly sent: string[] = []
  readonly listeners = new Map<string, Set<(event: unknown) => void>>()
  closed: { code: number; reason: string } | undefined

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(code = 1000, reason = ''): void {
    if (this.closed !== undefined) return
    this.closed = { code, reason }
    this.emit('close', { code, reason })
  }

  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  open(): void {
    this.emit('open', {})
  }

  receive(data: unknown): void {
    this.emit('message', {
      data: typeof data === 'string' ? data : JSON.stringify(data),
    })
  }

  frames(): Record<string, unknown>[] {
    return this.sent.map((item) => JSON.parse(item) as Record<string, unknown>)
  }
}

/** The socket type the `http` service opens. */
export type OpenedSocket = ReturnType<Context['http']['ws']>

/** Answer every dial with a fake socket and record what it asked for. */
export function hookWebSocket(ctx: Context) {
  const dials: { url: string; headers: Headers }[] = []
  const sockets: FakeWebSocket[] = []
  ctx.on('http/websocket', (url, init) => {
    dials.push({
      url: url.href,
      headers: new Headers(init.headers as Record<string, string> | undefined),
    })
    const socket = new FakeWebSocket()
    sockets.push(socket)
    return socket as unknown as OpenedSocket
  })
  return { dials, sockets }
}

/** The HELLO frame of a successful handshake. */
export function helloFrame(sessionId = 'session-1'): Record<string, unknown> {
  return { s: 1, d: { code: 0, session_id: sessionId } }
}

/** Wait until `predicate` holds, letting microtasks and timers run. */
export async function until(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('until: condition not reached')
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

/** Sessions the bot would publish, when `receive` is replaced. */
export function captureSessions(bot: KookBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
}

/** The default author of one event. */
export function author(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'user-1',
    username: 'Ann',
    identify_num: '0001',
    nickname: 'ann',
    bot: false,
    ...overrides,
  }
}

/** One `extra` object of a message event. */
export function messageExtra(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: 9,
    guild_id: 'guild-1',
    channel_name: 'general',
    code: '',
    author: author(),
    mention: [],
    mention_all: false,
    mention_roles: [],
    mention_here: false,
    attachments: {
      type: 'image',
      name: 'pic.png',
      url: '',
      file_type: '',
      size: 0,
      duration: 0,
      width: 0,
      height: 0,
    },
    ...overrides,
  }
}

// The event builders assemble untyped wire JSON, which is exactly what the transports hand the decoder.
/** One received message event (`s: 0` payload's `d`). */
export function messageEvent(overrides: Record<string, unknown> = {}): any {
  const extra = messageExtra(
    overrides.extra as Record<string, unknown> | undefined,
  )
  return {
    channel_type: 'GROUP',
    type: 9,
    content: 'hello',
    target_id: 'channel-1',
    msg_id: 'msg-1',
    msg_timestamp: 1_700_000_000_000,
    nonce: '',
    verify_token: '',
    challenge: '',
    author_id: 'user-1',
    ...overrides,
    extra,
  }
}

/** One system event payload (a notice). */
export function noticeEvent(
  type: string,
  body: Record<string, unknown> = {},
): any {
  return {
    channel_type: 'PERSON',
    type: 255,
    content: '',
    target_id: '',
    msg_id: '',
    msg_timestamp: 1_700_000_000_000,
    nonce: '',
    verify_token: '',
    challenge: '',
    author_id: '',
    extra: { type, body: { event_time: 1_700_000_000_000, ...body } },
  }
}

/** A private chat event: `channel_type: PERSON` and the conversation in `extra.code`. */
export function privateMessageEvent(
  overrides: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): any {
  return messageEvent({
    channel_type: 'PERSON',
    target_id: '',
    ...overrides,
    extra: messageExtra({ code: 'a'.repeat(32), ...extra }),
  })
}

/** Wire-encode one event for the WebSocket. */
export function eventFrame(data: Record<string, unknown>, sn = 1): any {
  return { s: 0, sn, d: data }
}
