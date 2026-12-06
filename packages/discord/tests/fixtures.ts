/**
 * Fixtures shared by the adapter tests: a REST router delivered through the `http/fetch` hook, a stand-in gateway
 * socket delivered through `http/websocket`, and Discord payload builders. Nothing here touches the network.
 */

import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { WebSocket } from '@deepseek-ai/cordis-plugin-im-core'
import { vi } from 'vitest'
import { Config, DiscordBot } from '../src/adapter.ts'
import type { DiscordConfig } from '../src/adapter.ts'
import { createDiscordRequest } from '../src/request.ts'
import type { DiscordRequest } from '../src/request.ts'
import type { Interaction, Message, User } from '../src/types/index.ts'

/**
 * Fix the adapter's only randomness — the heartbeat jitter and the delay an invalidated session waits — to a
 * deterministic value, so a timing assertion does not depend on `Math.random()`.
 *
 * The caller restores it with `vi.restoreAllMocks()` in `afterEach`.
 *
 * @param value - the value `Math.random()` returns from now on.
 */
export function fixRandom(value: number): void {
  vi.spyOn(Math, 'random').mockReturnValue(value)
}

/** Let one macrotask run, so the adapter has attached its socket listeners. */
export function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

/** Base URL the fake API lives under, matching the default path prefix of the real one. */
export const API = 'https://discord.test/api/v10'

/** Gateway address the fake `/gateway/bot` answer names. */
export const GATEWAY_URL = 'wss://gateway.test'

/** The account every fixture authenticates. */
export const SELF: User = {
  id: '10001',
  username: 'dsh-bot',
  global_name: 'DSH Bot',
  discriminator: '0',
  bot: true,
}

/** One REST call the adapter made. */
export interface Call {
  method: string
  /** Path below `/api/v10` (`/channels/1/messages`). */
  path: string
  url: URL
  query: URLSearchParams
  headers: Headers
  /** Parsed JSON body, when the call carried one. */
  body: Record<string, unknown> | undefined
  /** Multipart body, when the call uploaded an attachment. */
  form: FormData | undefined
}

/**
 * The multipart body of a request, when it carried one.
 *
 * The transport rebuilds a global `FormData` in the `undici` package's class, so a test cannot rely on `instanceof
 * FormData` alone.
 * @param body - `init.body` of the intercepted request.
 * @returns the form, or `undefined` for a body of another kind.
 */
export function formOf(body: unknown): FormData | undefined {
  if (body instanceof FormData) return body
  const Native = Http.undici?.FormData as (new () => object) | undefined
  if (Native !== undefined && body instanceof Native) return body as FormData
  return undefined
}

/** What the fake API answers: `undefined` falls back to the default router. */
export type Answer = (
  call: Call,
) => Response | undefined | Promise<Response | undefined>

/** A JSON answer. */
export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** Discord's error answer: a JSON `code` and a message. */
export function failure(
  status: number,
  code: number,
  message = 'refused',
  retryAfter?: number,
): Response {
  return json(
    {
      code,
      message,
      ...(retryAfter === undefined ? {} : { retry_after: retryAfter }),
    },
    status,
  )
}

/** A `204 No Content` answer. */
export function noContent(): Response {
  return new Response(null, { status: 204 })
}

/**
 * One Discord message object.
 * @param overrides - fields the case changes.
 * @returns a complete message the decoder accepts.
 */
export function message(overrides: Partial<Message> = {}): Message {
  return {
    id: '900',
    channel_id: '200',
    author: {
      id: '10002',
      username: 'alice',
      global_name: 'Alice',
      discriminator: '0',
    },
    content: 'hello',
    timestamp: '2026-11-30T00:00:00.000Z',
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
    ...overrides,
  }
}

/**
 * A `MESSAGE_CREATE` event payload.
 * @param overrides - message fields the case changes.
 * @param seq - sequence number of the dispatch.
 * @returns the gateway frame.
 */
export function messageCreate(
  overrides: Partial<Message> & { guild_id?: string } = {},
  seq = 2,
) {
  return {
    op: 0,
    t: 'MESSAGE_CREATE',
    s: seq,
    d: { guild_id: '300', ...message(overrides) },
  }
}

/** One interaction object of a component click. */
export function interaction(overrides: Partial<Interaction> = {}): Interaction {
  return {
    id: '700',
    application_id: '10001',
    type: 3,
    channel_id: '200',
    guild_id: '300',
    member: {
      user: { id: '10002', username: 'alice', discriminator: '0' },
      roles: [],
      joined_at: '2026-01-01T00:00:00.000Z',
      deaf: false,
      mute: false,
    },
    token: 'interaction-token',
    version: 1,
    message: message(),
    ...overrides,
  }
}

/** An `INTERACTION_CREATE` event of a component click. */
export function componentInteraction(component: Record<string, unknown>) {
  return {
    op: 0,
    t: 'INTERACTION_CREATE',
    s: 5,
    d: {
      ...interaction(),
      data: { custom_id: 'btn-1', component_type: 2, ...component },
    },
  }
}

/** The default REST router: the two handshakes and the routes the adapter calls. */
export function defaultAnswer(call: Call): Response {
  const { method, path } = call
  if (method === 'GET' && path === '/users/@me') return json(SELF)
  if (method === 'GET' && path === '/gateway/bot') {
    return json({
      url: GATEWAY_URL,
      shards: 1,
      session_start_limit: {
        total: 1_000,
        remaining: 999,
        reset_after: 0,
        max_concurrency: 1,
      },
    })
  }
  if (
    /^\/interactions\/[^/]+\/[^/]+\/callback$/.test(path) &&
    method === 'POST'
  )
    return noContent()
  if (/^\/channels\/[^/]+$/.test(path) && method === 'GET') {
    return json({ id: path.split('/')[2], type: 0, guild_id: '300' })
  }
  if (/^\/channels\/[^/]+\/messages$/.test(path)) {
    if (method === 'POST') return json(message({ id: '901', ...call.body }))
    if (method === 'GET') return json([message()])
  }
  const single = /^\/channels\/[^/]+\/messages\/([^/]+)$/.exec(path)
  if (single !== null) {
    if (method === 'GET') return json(message({ id: single[1]! }))
    if (method === 'PATCH')
      return json(message({ id: single[1]!, ...call.body }))
    if (method === 'DELETE') return noContent()
  }
  if (/^\/guilds\/[^/]+\/members$/.test(path) && method === 'GET') {
    return json([
      {
        user: { id: '10002', username: 'alice', discriminator: '0' },
        nick: 'Alice',
        roles: [],
      },
      { user: { id: '10003', username: 'bob', discriminator: '0' }, roles: [] },
    ])
  }
  if (
    /\/reactions\/[^/]+\/@me$/.test(path) &&
    (method === 'PUT' || method === 'DELETE')
  )
    return noContent()
  return new Response(null, { status: 404 })
}

/** Everything a mounted plugin test needs. */
export interface Mounted {
  ctx: Context
  bot: DiscordBot
  config: DiscordConfig
  sockets: Socket[]
  calls: Call[]
}

export interface MountOptions {
  config?: Partial<DiscordConfig>
  /** Applied before the default router; `undefined` falls back to it. */
  answer?: Answer
}

/**
 * Load the adapter as a service on a fresh context, with the gateway socket and every REST call intercepted.
 *
 * @param options - configuration overrides and an answer hook.
 * @returns the context, the bot, the created sockets and the recorded calls.
 */
export async function mountPlugin(
  options: MountOptions = {},
): Promise<Mounted> {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const sockets: Socket[] = []
  const calls: Call[] = []
  ctx.on('http/websocket', ((url: URL) => {
    const socket = new Socket(url.href)
    sockets.push(socket)
    return socket as WebSocket
  }) as never)
  ctx.on('http/fetch', async (url, init) => {
    const form = formOf(init.body)
    const call: Call = {
      method: (init.method ?? 'GET').toUpperCase(),
      path: url.pathname.replace(/^\/api\/v10/, ''),
      url,
      query: url.searchParams,
      headers: new Headers(
        init.headers as ConstructorParameters<typeof Headers>[0],
      ),
      body:
        typeof init.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
      form,
    }
    calls.push(call)
    const answered = await options.answer?.(call)
    return answered ?? defaultAnswer(call)
  })
  const config = Config({
    token: 'bot-token',
    selfId: '10001',
    apiBaseUrl: API,
    ws: { retryTimes: 2, retryInterval: 5, retryLazy: 20 },
    ...options.config,
  } as DiscordConfig)
  await ctx.plugin(DiscordBot, config)
  const bot = ctx.bots.find((candidate) => candidate instanceof DiscordBot)!
  return { ctx, bot, config, sockets, calls }
}

/** What the handshake helper sends after `HELLO`. */
export interface HandshakeOptions {
  /** `heartbeat_interval` of `HELLO`. */
  heartbeatInterval?: number
  /** Send `READY` (the default) or leave the session identifying. */
  ready?: boolean
  /** Account the `READY` names. */
  user?: User
  /** Session id the `READY` names. */
  sessionId?: string
  /** Sequence number of the `READY`. */
  seq?: number
}

/**
 * Open the socket, answer `HELLO` and (by default) `READY`.
 *
 * The adapter attaches its frame listener once the socket reports `open`, so the frames are sent after a macrotask;
 * `IDENTIFY` is awaited before `READY`, exactly as Discord orders them.
 *
 * @param socket - the fake gateway socket.
 * @param options - handshake details the case changes.
 */
export async function handshake(
  socket: Socket,
  options: HandshakeOptions = {},
): Promise<void> {
  socket.open()
  await flush()
  socket.receive({
    op: 10,
    d: { heartbeat_interval: options.heartbeatInterval ?? 60_000 },
  })
  await waitFor(() => socket.sent.length > 0, 'the identify or resume frame')
  if (options.ready === false) return
  socket.receive({
    op: 0,
    t: 'READY',
    s: options.seq ?? 1,
    d: {
      session_id: options.sessionId ?? 'session-1',
      resume_gateway_url: 'wss://resume.test',
      user: options.user ?? SELF,
    },
  })
}

/**
 * Mount the adapter and drive it to ONLINE: open the first socket, answer `HELLO` and `READY`.
 *
 * @param options - configuration overrides and an answer hook.
 * @returns the mounted plugin, now online.
 */
export async function mountOnline(
  options: MountOptions = {},
): Promise<Mounted> {
  const mounted = await mountPlugin(options)
  const socket = await waitForSocket(mounted)
  await handshake(socket)
  await waitFor(
    () => mounted.bot.status === Status.ONLINE,
    'the bot to come online',
  )
  return mounted
}

/**
 * Construct the adapter from a configuration that bypassed the schema, for the checks `connect()` performs itself.
 *
 * @param config - the raw configuration.
 * @param answer - what the fake API answers (only the routes the test reaches).
 * @returns the context and the bot, already started.
 */
export async function mountRaw(
  config: DiscordConfig,
  answer?: Answer,
): Promise<{ ctx: Context; bot: DiscordBot }> {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  ctx.on('http/websocket', (() => new Socket() as WebSocket) as never)
  ctx.on('http/fetch', async (url, init) => {
    const call: Call = {
      method: (init.method ?? 'GET').toUpperCase(),
      path: url.pathname.replace(/^\/api\/v10/, ''),
      url,
      query: url.searchParams,
      headers: new Headers(
        init.headers as ConstructorParameters<typeof Headers>[0],
      ),
      body:
        typeof init.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
      form: formOf(init.body),
    }
    const answered = await answer?.(call)
    return answered ?? defaultAnswer(call)
  })
  const bot = new DiscordBot(ctx, config)
  await bot.start()
  return { ctx, bot }
}

/**
 * Wait until the adapter created its next socket and return it.
 *
 * The adapter attaches its listeners right after the transport hands the socket over; the extra macrotask lets that
 * happen, so a test may open or fail the socket immediately.
 *
 * @param mounted - the mounted plugin.
 * @param after - number of sockets that existed before; the wait is for one more.
 * @returns the newest socket.
 */
export async function waitForSocket(
  mounted: Mounted,
  after = 0,
  timeoutMs = 5_000,
): Promise<Socket> {
  await waitFor(() => mounted.sockets.length > after, 'a websocket', timeoutMs)
  await flush()
  return mounted.sockets[mounted.sockets.length - 1]!
}

/**
 * Poll until `check` holds; throws with `what` after `timeoutMs` (five seconds by default).
 *
 * @param check - the condition to observe.
 * @param what - what is being awaited, for the failure message.
 * @param timeoutMs - deadline of the wait; a case that waits for a documented platform delay passes its own.
 */
export async function waitFor(
  check: () => boolean,
  what: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

/** The frames the adapter sent, parsed. */
export interface Frame {
  op: number
  d: unknown
}

/**
 * A stand-in for the gateway socket: records what the adapter sends, and lets a test open, replay and close it.
 *
 * It is handed out through the `http/websocket` hook, so it only has to be structurally close enough to undici's
 * `WebSocket` for the adapter's `addEventListener` / `close` / `send` calls.
 */
export class Socket extends EventTarget {
  protocol = ''
  /** Address the adapter asked the transport to dial. */
  readonly url: string
  readyState = 0
  binaryType: 'blob' | 'arraybuffer' = 'blob'
  /** Frames the adapter sent. */
  sent: Frame[] = []
  closed = false
  closeCode: number | undefined
  closeReason: string | undefined

  /**
   * @param url - address the adapter dialed.
   */
  constructor(url = `${GATEWAY_URL}/?v=10&encoding=json`) {
    super()
    this.url = url
  }

  send(data: unknown): void {
    if (typeof data === 'string') this.sent.push(JSON.parse(data) as Frame)
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    this.closed = true
    this.readyState = 3
    this.closeCode = code
    this.closeReason = reason
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }))
  }

  /** The transport is open. */
  open(): void {
    if (this.closed) return
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  /** Deliver one frame. */
  receive(frame: unknown): void {
    this.dispatchEvent(
      Object.assign(new Event('message'), { data: JSON.stringify(frame) }),
    )
  }

  /** Deliver a raw frame. */
  receiveRaw(data: unknown): void {
    this.dispatchEvent(Object.assign(new Event('message'), { data }))
  }

  /** The transport failed before it opened (a refused dial, a failed handshake). */
  fail(message = 'dial failed'): void {
    if (this.closed) return
    this.dispatchEvent(Object.assign(new Event('error'), { message }))
  }

  /** The frames of one opcode the adapter sent. */
  framesOf(op: number): unknown[] {
    return this.sent.filter((frame) => frame.op === op).map((frame) => frame.d)
  }
}

/** A context with only the REST transport: no bot, no socket. */
export interface MountedRest {
  ctx: Context
  request: DiscordRequest
  calls: Call[]
}

/**
 * Mount the REST transport alone, for tests that exercise `invoke` and the error classification.
 *
 * @param answer - what the fake API answers; `undefined` falls back to the default router.
 * @param token - bot token the request carries.
 * @returns the context, the request endpoints and the recorded calls.
 */
export async function mountRest(
  answer?: Answer,
  token = 'bot-token',
): Promise<MountedRest> {
  const ctx = new Context()
  await ctx.plugin(Http)
  const calls: Call[] = []
  ctx.on('http/fetch', async (url, init) => {
    const form = formOf(init.body)
    const call: Call = {
      method: (init.method ?? 'GET').toUpperCase(),
      path: url.pathname.replace(/^\/api\/v10/, ''),
      url,
      query: url.searchParams,
      headers: new Headers(
        init.headers as ConstructorParameters<typeof Headers>[0],
      ),
      body:
        typeof init.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
      form,
    }
    calls.push(call)
    const answered = await answer?.(call)
    return answered ?? defaultAnswer(call)
  })
  return { ctx, request: createDiscordRequest(ctx, token, API), calls }
}
