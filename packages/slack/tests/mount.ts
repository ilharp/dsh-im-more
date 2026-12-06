import { Context, Service } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Config, SlackBot } from '../src/adapter.ts'
import type { SlackConfig } from '../src/adapter.ts'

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
export async function mountSlack(
  overrides: Partial<SlackConfig> = {},
  options: { webServer?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const config = Config({
    selfId: 'U0BOT',
    botToken: 'xoxb-test',
    token: 'xapp-test',
    signing: 'signing-secret',
    protocol: 'ws',
    ...overrides,
  } as SlackConfig)
  const bot = new SlackBot(ctx, config)
  // Deterministic keys so conformance and goldens render the same payloads on every run.
  bot.upload = async (ref) => ({ key: `slack-file:${ref.src}` })
  return { ctx, bot, config }
}

/** One Web API request the fake transport answered. */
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

/** A JSON answer, as the Web API sends it. */
export function jsonAnswer(body: unknown, init: ResponseInit = {}): Response {
  return Response.json(body, init)
}

/**
 * Route every Web API request of a context through `answer`, recording what was asked for.
 * @param ctx - the context whose `http` service makes the requests.
 * @param answer - the platform stand-in.
 * @returns the recorded calls.
 */
export function hookApi(
  ctx: Context,
  answer: ApiAnswer = (call) => {
    throw new Error(
      `unexpected Slack call ${call.method} ${call.path} in this test`,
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

/** Answer by Slack method path, failing the test on an unexpected call. */
export function answering(
  table: Record<string, (call: ApiCall) => Response | Promise<Response>>,
): ApiAnswer {
  return (call) => {
    const handler = table[call.path]
    if (handler === undefined) {
      throw new Error(`unexpected Slack call ${call.method} ${call.path}`)
    }
    return handler(call)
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
export function captureSessions(bot: SlackBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
}

/** A `hello` frame, as the socket sends it first. */
export const HELLO = { type: 'hello', num_connections: 1 }

/** One `events_api` envelope around `event`. */
export function eventsApi(
  event: Record<string, unknown>,
  envelopeId = 'env-1',
  eventId = 'Ev-1',
): Record<string, unknown> {
  return {
    type: 'events_api',
    envelope_id: envelopeId,
    payload: {
      type: 'event_callback',
      event_id: eventId,
      event,
    },
  }
}
