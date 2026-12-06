import { Context, Service } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Fragment,
  Session,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { RenderedContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Config, LineBot } from '../src/adapter.ts'
import type { LineConfig } from '../src/adapter.ts'
import { signatureOf } from '../src/signature.ts'
import type {
  AudioEventMessage,
  EventMessage,
  EventSource,
  FileEventMessage,
  ImageEventMessage,
  LocationEventMessage,
  MessageEvent,
  PostbackEvent,
  StickerEventMessage,
  TextEventMessage,
  UnsendEvent,
  VideoEventMessage,
  WebhookEvent,
  WebhookRequestBody,
} from '../src/types/index.ts'

/** The bot's own user id of every fixture. */
export const SELF_ID = 'U0123456789abcdef0123456789abcdef'

/** The channel access token of every fixture. */
export const TOKEN = 'channel-token'

/** The channel secret of every fixture. */
export const SECRET = 'channel-secret'

/** The public base URL of every fixture. */
export const PUBLIC_URL = 'https://bot.example.com'

/** A user id used as the sender of every fixture. */
export const USER_ID = 'U1111111111111111111111111111111'

/** A group id used as the conversation of every fixture. */
export const GROUP_ID = 'C2222222222222222222222222222222'

/** A room id used as the conversation of every fixture. */
export const ROOM_ID = 'R3333333333333333333333333333333'

/** The timestamp of every fixture (2025-06). */
export const TIMESTAMP = 1_750_000_000_000

/** The default chat a render targets: a group conversation, as chat ids name it. */
export const TARGET: Target = {
  chat: { id: `group:${GROUP_ID}`, type: 'group' },
}

/** One recorded route of the fake web server. */
export interface FakeRoute {
  kind: 'exact' | 'prefix'
  path: string
  auth: string | undefined
  handler?: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>
  resource?: (request: Request) => Promise<Response>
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

  /** The route registered at `path`, whichever kind it is. */
  at(path: string): FakeRoute | undefined {
    return this.routes.find((route) => route.path === path)
  }
}

/** Mount one adapter on a fresh context without connecting a transport. */
export async function mountLine(
  overrides: Partial<LineConfig> = {},
  options: { webServer?: boolean; realUpload?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const config = Config({
    token: TOKEN,
    secret: SECRET,
    selfId: SELF_ID,
    publicUrl: PUBLIC_URL,
    ...overrides,
  } as LineConfig)
  const bot = new LineBot(ctx, config)
  // Deterministic keys so conformance and goldens render the same payloads on every run; a media test exercises the
  // real staging route instead.
  if (options.realUpload !== true) {
    bot.upload = async (ref) => ({ key: `line-media:${ref.kind}:${ref.src}` })
  }
  return { ctx, bot, config }
}

/** Render one content tree through the `text` mode, offline, on a throw-away context. */
export async function renderText(
  content: Fragment,
  overrides: Partial<LineConfig> = {},
  target: Target = TARGET,
): Promise<RenderedContent> {
  const { ctx, bot } = await mountLine(overrides)
  try {
    return await renderContent(bot, content, { target, mode: bot.modes.text })
  } finally {
    await ctx.fiber.dispose()
  }
}

/** The message objects of one rendered tree, for assertions. */
export function messagesOf(
  rendered: RenderedContent,
): Record<string, unknown>[] {
  return rendered.payloads.flatMap(
    (payload) => (payload as { messages: Record<string, unknown>[] }).messages,
  )
}

/** One request the fake platform answered. */
export interface ApiCall {
  method: string
  /** Full request URL, so a test can check which host the call went to. */
  href: string
  path: string
  query: URLSearchParams
  /** JSON text or a form body, as the transport encoded it. */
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
 *
 * @param ctx - the context whose `http` service makes the requests.
 * @param answer - the platform stand-in.
 * @returns the recorded calls.
 */
export function hookApi(
  ctx: Context,
  answer: ApiAnswer = (call) => {
    throw new Error(`unexpected LINE call ${call.method} ${call.path}`)
  },
): ApiCall[] {
  const calls: ApiCall[] = []
  ctx.on('http/fetch', async (url, init) => {
    const call: ApiCall = {
      method: init.method ?? 'GET',
      href: url.href,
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

/**
 * Answer by request path.
 * @param table - per-path answers.
 * @returns the answer function.
 */
export function answering(
  table: Record<string, (call: ApiCall) => Response | Promise<Response>>,
): ApiAnswer {
  return (call) => {
    const handler = table[call.path]
    if (handler !== undefined) return handler(call)
    throw new Error(`unexpected LINE call ${call.method} ${call.path}`)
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
  throw new Error('the request carried no string body')
}

/** A response object the fake route handlers can write to. */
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

/** Sessions the bot would publish, when `receive` is replaced. */
export function captureSessions(bot: LineBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
}

/** A private-chat source. */
export function userSource(userId = USER_ID): EventSource {
  return { type: 'user', userId }
}

/** A group source; `null` omits `userId`, as the platform does for a user who has not agreed to the terms of use. */
export function groupSource(
  groupId = GROUP_ID,
  userId: string | null = USER_ID,
): EventSource {
  return { type: 'group', groupId, ...(userId === null ? {} : { userId }) }
}

/** A multi-person chat source; `null` omits `userId`, as the platform does for an unconverted user. */
export function roomSource(
  roomId = ROOM_ID,
  userId: string | null = USER_ID,
): EventSource {
  return { type: 'room', roomId, ...(userId === null ? {} : { userId }) }
}

/** The envelope fields every webhook event of a fixture shares. */
export function eventBase(
  source: EventSource,
  overrides: {
    mode?: 'active' | 'standby'
    timestamp?: number
    webhookEventId?: string
  } = {},
) {
  return {
    mode: overrides.mode ?? ('active' as const),
    timestamp: overrides.timestamp ?? TIMESTAMP,
    source,
    webhookEventId: overrides.webhookEventId ?? 'evt-1',
    deliveryContext: { isRedelivery: false },
  }
}

/** One message event. */
export function messageEvent(
  message: EventMessage,
  source: EventSource = userSource(),
  overrides: { mode?: 'active' | 'standby'; webhookEventId?: string } = {},
): MessageEvent {
  return {
    type: 'message',
    message,
    replyToken: 'reply-token-1',
    ...eventBase(source, overrides),
  }
}

/** One unsend event. */
export function unsendEvent(
  messageId = 'msg-1',
  source: EventSource = groupSource(),
): UnsendEvent {
  return { type: 'unsend', unsend: { messageId }, ...eventBase(source) }
}

/** One postback event. */
export function postbackEvent(
  data = 'btn-stop',
  source: EventSource = userSource(),
): PostbackEvent {
  return {
    type: 'postback',
    postback: { data },
    replyToken: 'reply-token-2',
    ...eventBase(source),
  }
}

/** One webhook body around the given events. */
export function webhookBody(
  events: WebhookEvent[],
  destination = SELF_ID,
): WebhookRequestBody {
  return { destination, events }
}

/** One text message of a fixture. */
export function textMessage(
  text: string,
  overrides: Partial<TextEventMessage> = {},
): TextEventMessage {
  return { type: 'text', id: 'msg-1', text, ...overrides }
}

/** One image message of a fixture, provided by LINE unless `external` is given. */
export function imageMessage(
  id = 'msg-1',
  external?: string,
): ImageEventMessage {
  return {
    type: 'image',
    id,
    contentProvider:
      external === undefined
        ? { type: 'line' }
        : {
            type: 'external',
            originalContentUrl: external,
            previewImageUrl: external,
          },
  }
}

/** One video message of a fixture. */
export function videoMessage(
  id = 'msg-1',
  external?: string,
  duration?: number,
): VideoEventMessage {
  return {
    type: 'video',
    id,
    contentProvider:
      external === undefined
        ? { type: 'line' }
        : {
            type: 'external',
            originalContentUrl: external,
            previewImageUrl: external,
          },
    ...(duration === undefined ? {} : { duration }),
  }
}

/** One audio message of a fixture. */
export function audioMessage(
  id = 'msg-1',
  duration = 3_000,
): AudioEventMessage {
  return {
    type: 'audio',
    id,
    duration,
    contentProvider: { type: 'line' },
  }
}

/** One file message of a fixture. */
export function fileMessage(
  id = 'msg-1',
  fileName = 'report.pdf',
  fileSize = '20480',
): FileEventMessage {
  return { type: 'file', id, fileName, fileSize }
}

/** One location message of a fixture. */
export function locationMessage(id = 'msg-1'): LocationEventMessage {
  return {
    type: 'location',
    id,
    title: 'Head office',
    address: '1-1 Marunouchi, Chiyoda-ku, Tokyo',
    latitude: 35.681_236,
    longitude: 139.767_124,
  }
}

/** One sticker message of a fixture. */
export function stickerMessage(id = 'msg-1'): StickerEventMessage {
  return {
    type: 'sticker',
    id,
    packageId: '446',
    stickerId: '1988',
    stickerResourceType: 'STATIC',
    keywords: ['happy'],
  }
}

/** The signature header of one fixture body. */
export function signatureHeader(body: string, secret = SECRET): string {
  return signatureOf(secret, body)
}
