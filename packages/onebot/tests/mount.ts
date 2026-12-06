import { Context, Service } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import type { Dict } from '@deepseek-ai/cosmokit'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Duplex, Readable } from 'node:stream'
import { Config, OneBotBot } from '../src/adapter.ts'
import type { OneBotConfig } from '../src/adapter.ts'
import { normalizeSource } from '../src/send.ts'

/** One recorded route of the fake web server. */
export interface FakeRoute {
  kind: string
  path: string
  auth: string
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>
}

/** One recorded upgrade route of the fake web server. */
export interface FakeUpgradeRoute {
  path: string
  auth: string
  handler: (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => void | Promise<void>
}

/** Stand-in for the profile's `webServer` service. */
export class FakeWebServer extends Service {
  readonly routes: FakeRoute[] = []
  readonly upgrades: FakeUpgradeRoute[] = []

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

  registerUpgrade(route: FakeUpgradeRoute): () => void {
    this.upgrades.push(route)
    return () => {
      const index = this.upgrades.indexOf(route)
      if (index >= 0) this.upgrades.splice(index, 1)
    }
  }
}

/** Mount one adapter on a fresh context without starting a transport. */
export async function mountOneBot(overrides: Partial<OneBotConfig> = {}) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const config = Config({ selfId: '10000', ...overrides } as OneBotConfig)
  const bot = new OneBotBot(ctx, config)
  // Deterministic keys so conformance, goldens and send tests render the same payloads every run. Media keys keep the
  // real source normalization; a file has no local path here, so it gets a stable stand-in instead of a download.
  bot.upload = async (ref) =>
    ref.kind === 'file'
      ? { key: `onebot-download:${ref.src}` }
      : { key: normalizeSource(ref.src) }
  return { ctx, bot, config }
}

/** Record every action the adapter sends and answer it with a fixed `data` payload. */
export function recordActions(
  bot: OneBotBot,
  answer: (action: string, params: Dict) => unknown = () => ({
    message_id: 42,
  }),
) {
  const calls: { action: string; params: Dict }[] = []
  bot.internal._request = async (action, params) => {
    calls.push({ action, params })
    return { status: 'ok', retcode: 0, data: answer(action, params) }
  }
  return calls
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

/** A raw connection that records what a refused upgrade wrote. */
export class FakeSocket extends Duplex {
  written = ''

  override _read(): void {}

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.written += chunk.toString()
    callback()
  }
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

  frames(): { action: string; params: Dict; echo: number }[] {
    return this.sent.map((item) => JSON.parse(item))
  }
}

/** A `ws` server-side socket stand-in (event-emitter API). */
export class FakeServerSocket {
  readonly sent: string[] = []
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  closed: { code: number; reason: string } | undefined

  on(event: string, listener: (...args: unknown[]) => void): this {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
    return this
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(code = 1000, reason = ''): void {
    if (this.closed !== undefined) return
    this.closed = { code, reason }
    this.emit('close', code, reason)
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }

  receive(data: unknown): void {
    this.emit(
      'message',
      Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)),
    )
  }

  frames(): { action: string; params: Dict; echo: number }[] {
    return this.sent.map((item) => JSON.parse(item))
  }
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
export function captureSessions(bot: OneBotBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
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

/** Complete the login handshake of one socket. */
export async function answerLogin(
  socket: FakeWebSocket,
  data: unknown = { user_id: 10000, nickname: 'Bot' },
  retcode = 0,
): Promise<void> {
  socket.open()
  await until(() => socket.frames().length === 1)
  const frame = socket.frames()[0]!
  socket.receive({ status: 'ok', retcode, data, echo: frame.echo })
}
