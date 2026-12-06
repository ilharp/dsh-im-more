import { Context, Service } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { Fragment, Session } from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { RenderedContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Config, DingtalkBot } from '../src/adapter.ts'
import type { DingtalkConfig } from '../src/adapter.ts'
import type { Message } from '../src/types/index.ts'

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
export async function mountDingtalk(
  overrides: Partial<DingtalkConfig> = {},
  options: { webServer?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const config = Config({
    appkey: 'dingtest',
    secret: 'secret',
    protocol: 'ws',
    ...overrides,
  } as DingtalkConfig)
  const bot = new DingtalkBot(ctx, config)
  // Deterministic keys so conformance and goldens render the same payloads on every run.
  bot.upload = async (ref) => ({ key: `dingtalk-media:${ref.kind}:${ref.src}` })
  return { ctx, bot, config }
}

/** Render one content tree through the `markdown` mode, offline, on a throw-away context. */
export async function renderMarkdown(
  content: Fragment,
  overrides: Partial<DingtalkConfig> = {},
): Promise<RenderedContent> {
  const { ctx, bot } = await mountDingtalk(overrides)
  try {
    return await renderContent(bot, content, {
      target: { chat: { id: 'cid-1', type: 'group' } },
      mode: bot.modes.markdown,
    })
  } finally {
    await ctx.fiber.dispose()
  }
}

/** The `msgParam` objects of one rendered tree, for assertions. */
export function msgParamsOf(
  rendered: RenderedContent,
): Record<string, unknown>[] {
  return rendered.payloads.map(
    (payload) => (payload as { msgParam: Record<string, unknown> }).msgParam,
  )
}

/** One request the fake transport answered. */
export interface ApiCall {
  method: string
  path: string
  query: URLSearchParams
  /** JSON text, form body, or bytes, as the transport encoded it. */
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
 * Route every REST request of a context through `answer`, recording what was asked for.
 * @param ctx - the context whose `http` service makes the requests.
 * @param answer - the platform stand-in.
 * @returns the recorded calls.
 */
export function hookApi(
  ctx: Context,
  answer: ApiAnswer = (call) => {
    throw new Error(
      `unexpected DingTalk call ${call.method} ${call.path} in this test`,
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

/** The default answer of the access-token endpoint. */
export function tokenAnswer(): Response {
  return jsonAnswer({ accessToken: 'token-1', expireIn: 7_200 })
}

/** The request path of the access-token endpoint. */
export const TOKEN_PATH = '/v1.0/oauth2/accessToken'

/**
 * Answer by request path, with the token endpoint answered unless the table overrides it.
 * @param table - per-path answers.
 * @returns the answer function.
 */
export function answering(
  table: Record<string, (call: ApiCall) => Response | Promise<Response>>,
): ApiAnswer {
  return (call) => {
    const handler = table[call.path]
    if (handler !== undefined) return handler(call)
    if (call.path === TOKEN_PATH) return tokenAnswer()
    throw new Error(`unexpected DingTalk call ${call.method} ${call.path}`)
  }
}

/** The JSON body of one request. */
export function bodyOf(call: ApiCall): Record<string, unknown> {
  if (typeof call.body === 'string') {
    return JSON.parse(call.body) as Record<string, unknown>
  }
  if (call.body instanceof URLSearchParams) {
    return Object.fromEntries(call.body.entries())
  }
  if (call.body instanceof FormData) {
    return Object.fromEntries(call.body.entries())
  }
  throw new Error('the request carried no form or JSON body')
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
  const dials: string[] = []
  const sockets: FakeWebSocket[] = []
  ctx.on('http/websocket', (url) => {
    dials.push(url.href)
    const socket = new FakeWebSocket()
    sockets.push(socket)
    return socket as unknown as OpenedSocket
  })
  return { dials, sockets }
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
export function captureSessions(bot: DingtalkBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
}

/** One `CALLBACK` frame around a callback body. */
export function callbackFrame(
  body: unknown,
  messageId = 'frame-1',
  topic = '/v1.0/im/bot/messages/get',
): Record<string, unknown> {
  return {
    specVersion: '1.0',
    type: 'CALLBACK',
    headers: { topic, messageId, contentType: 'application/json' },
    data: typeof body === 'string' ? body : JSON.stringify(body),
  }
}

/** One `SYSTEM` frame. */
export function systemFrame(
  topic: string,
  data: unknown,
  messageId = 'frame-1',
): Record<string, unknown> {
  return {
    specVersion: '1.0',
    type: 'SYSTEM',
    headers: { topic, messageId },
    data: typeof data === 'string' ? data : JSON.stringify(data),
  }
}

/** A callback body of one text message in a group. */
export function groupBody(overrides: Record<string, unknown> = {}) {
  return {
    msgtype: 'text',
    text: { content: 'hello' },
    msgId: 'msg-1',
    createAt: '1750000000000',
    conversationType: '2',
    conversationId: 'cid-1',
    conversationTitle: 'A group',
    senderId: 'sender-encrypted',
    senderStaffId: 'staff-1',
    senderNick: 'Alice',
    sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=abc',
    sessionWebhookExpiredTime: 1750003600000,
    chatbotUserId: 'chatbot-1',
    robotCode: 'dingtest',
    atUsers: [{ dingtalkId: 'chatbot-1' }],
    ...overrides,
  }
}

/** A callback body of one text message in a single chat. */
export function directBody(overrides: Record<string, unknown> = {}) {
  return groupBody({
    conversationType: '1',
    conversationId: 'cid-direct',
    conversationTitle: undefined,
    ...overrides,
  })
}

/**
 * One callback body as the transports hand it to decoding: a value parsed from JSON.
 * @param body - the body to encode and parse.
 * @returns the wire-typed body.
 */
export function wire(body: Record<string, unknown>): Message {
  return JSON.parse(JSON.stringify(body)) as Message
}
