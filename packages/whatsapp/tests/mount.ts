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
import {
  Config,
  signatureOf,
  WhatsappBot,
  WhatsappWebhook,
} from '../src/adapter.ts'
import type {
  Change,
  Entry,
  MessageBody,
  MessageBodyBase,
  MessageBodyButton,
  MessageBodyContacts,
  MessageBodyInteractive,
  MessageBodyLocation,
  MessageBodyMedia,
  MessageBodyReaction,
  MessageBodySticker,
  MessageBodySystem,
  MessageBodyText,
  MessageValue,
  ReceivedMedia,
  StatusBody,
  WebhookBody,
  WhatsappConfig,
  WhatsappPayload,
} from '../src/adapter.ts'

/** The Graph id of the bot's own number in every fixture. */
export const PHONE_NUMBER_ID = '123456789012345'

/** The Graph id of another number of the same app, which this row must ignore. */
export const OTHER_PHONE_NUMBER_ID = '987654321098765'

/** The system user token of every fixture. */
export const SYSTEM_TOKEN = 'system-token'

/** The subscription token of every fixture; the App Secret is a different value on purpose. */
export const VERIFY_TOKEN = 'verify-token'

/** The App Secret of every fixture. */
export const APP_SECRET = 'app-secret'

/** The peer's `wa_id` of every fixture: E.164 digits without a plus sign. */
export const WA_ID = '15550001111'

/** The peer's display name of every fixture. */
export const WA_NAME = 'Ada Lovelace'

/** The platform timestamp of every fixture, in seconds as Meta sends it (2025-06). */
export const TIMESTAMP = 1_750_000_000

/** The default chat a render targets: the peer's own direct conversation. */
export const TARGET: Target = { chat: { id: WA_ID, type: 'direct' } }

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

/** One complete configuration of a fixture. */
export function whatsappConfig(
  overrides: Partial<WhatsappConfig> = {},
): WhatsappConfig {
  return Config({
    phoneNumberId: PHONE_NUMBER_ID,
    systemToken: SYSTEM_TOKEN,
    verifyToken: VERIFY_TOKEN,
    secret: APP_SECRET,
    ...overrides,
  } as WhatsappConfig)
}

/** Mount one adapter on a fresh context without connecting a transport. */
export async function mountWhatsapp(
  overrides: Partial<WhatsappConfig> = {},
  options: { webServer?: boolean; realUpload?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const config = whatsappConfig(overrides)
  const bot = new WhatsappBot(ctx, config)
  // Deterministic keys so conformance and goldens render the same payloads on every run; a test of the upload path
  // replaces `upload` itself instead.
  if (options.realUpload !== true) {
    bot.upload = async (ref) => ({
      key: `whatsapp-media:${ref.kind}:${ref.src}`,
    })
  }
  return { ctx, bot, config }
}

/** Render one content tree through the `text` mode, offline, on a throw-away context. */
export async function renderText(
  content: Fragment,
  overrides: Partial<WhatsappConfig> = {},
  target: Target = TARGET,
): Promise<RenderedContent> {
  const { ctx, bot } = await mountWhatsapp(overrides)
  try {
    return await renderContent(bot, content, { target, mode: bot.modes.text })
  } finally {
    await ctx.fiber.dispose()
  }
}

/** The request bodies of one rendered tree. */
export function payloadsOf(rendered: RenderedContent): WhatsappPayload[] {
  return rendered.payloads as WhatsappPayload[]
}

/** The text bodies of one rendered tree, ignoring media and interactive messages. */
export function bodiesOf(rendered: RenderedContent): string[] {
  return payloadsOf(rendered).map((payload) =>
    payload.type === 'text'
      ? payload.text.body
      : payload.type === 'button'
        ? payload.body.text
        : '',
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
    throw new Error(`unexpected WhatsApp call ${call.method} ${call.path}`)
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
    throw new Error(`unexpected WhatsApp call ${call.method} ${call.path}`)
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

/** A request whose body is `body`, whose headers are `headers` and whose URL is `url`. */
export function fakeRequest(
  body: string,
  headers: Record<string, string> = {},
  method = 'POST',
  url = '/whatsapp',
): IncomingMessage {
  const request = Readable.from([
    Buffer.from(body),
  ]) as unknown as IncomingMessage
  request.method = method
  request.headers = headers
  request.url = url
  return request
}

/** Sessions the bot would publish, when `receive` is replaced. */
export function captureSessions(bot: WhatsappBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
}

/** The signature header of one fixture body. */
export function signatureHeader(body: string, secret = APP_SECRET): string {
  return signatureOf(secret, body)
}

/** One route handler, as the fake web server records it. */
export type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>

/** Mount an adapter with a fake web server and start its webhook route. */
export async function startWebhook(overrides: Partial<WhatsappConfig> = {}) {
  const mounted = await mountWhatsapp(overrides, { webServer: true })
  const webServer = mounted.ctx.get('webServer') as FakeWebServer
  const webhook = new WhatsappWebhook(mounted.bot, webServer)
  webhook.start()
  const handler = webServer.at('/whatsapp')?.handler
  if (handler === undefined)
    throw new Error('the webhook route is not registered')
  return { ...mounted, webServer, webhook, handler }
}

/** Deliver one webhook body to a started route. */
export async function deliver(
  handler: Handler,
  body: string,
  headers: Record<string, string> = {},
  method = 'POST',
) {
  const { response, state } = fakeResponse()
  await handler(fakeRequest(body, headers, method), response)
  return state
}

/** Deliver one signed webhook body to a started route. */
export async function deliverSigned(
  handler: Handler,
  body: string,
  secret = APP_SECRET,
) {
  return await deliver(handler, body, {
    'x-hub-signature-256': signatureHeader(body, secret),
  })
}

/** The base fields every inbound message of a fixture shares. */
export function messageBase(
  overrides: Partial<MessageBodyBase> = {},
): MessageBodyBase {
  return {
    from: WA_ID,
    id: 'wamid.1',
    timestamp: String(TIMESTAMP),
    ...overrides,
  }
}

/** One text message of a fixture. */
export function textMessage(
  body: string,
  overrides: Partial<MessageBodyText> = {},
): MessageBodyText {
  return { ...messageBase(), type: 'text', text: { body }, ...overrides }
}

/** One media object of a fixture. */
export function receivedMedia(
  id = 'media-1',
  overrides: Partial<ReceivedMedia> = {},
): ReceivedMedia {
  return { id, mime_type: 'image/jpeg', sha256: 'sha', ...overrides }
}

/** One image, audio, video or document message of a fixture. */
export function mediaMessage(
  type: 'image' | 'audio' | 'video' | 'document',
  media: ReceivedMedia = receivedMedia(),
  overrides: Partial<MessageBodyBase> = {},
): MessageBodyMedia {
  return { ...messageBase(overrides), type, [type]: media }
}

/** One sticker message of a fixture. */
export function stickerMessage(
  media = receivedMedia('sticker-1', { mime_type: 'image/webp' }),
): MessageBodySticker {
  return { ...messageBase(), type: 'sticker', sticker: media }
}

/** One location message of a fixture. */
export function locationMessage(
  latitude = 51.5,
  longitude = -0.12,
): MessageBodyLocation {
  return {
    ...messageBase(),
    type: 'location',
    location: { latitude, longitude },
  }
}

/** One shared-contact message of a fixture. */
export function contactsMessage(): MessageBodyContacts {
  return {
    ...messageBase(),
    type: 'contacts',
    contacts: [
      {
        name: { formatted_name: 'Grace Hopper' },
        phones: [{ phone: '+15550002222' }],
      },
    ],
  }
}

/** One reaction message of a fixture. */
export function reactionMessage(
  messageId = 'wamid.2',
  emoji = '👍',
  overrides: Partial<MessageBodyBase> = {},
): MessageBodyReaction {
  return {
    ...messageBase({ id: 'wamid.reaction', ...overrides }),
    type: 'reaction',
    reaction: { message_id: messageId, emoji },
  }
}

/** One reply-button interaction of a fixture. */
export function buttonReply(
  id = 'btn-1',
  title = 'Yes',
  context: MessageBodyBase['context'] = undefined,
): MessageBodyInteractive {
  return {
    ...messageBase({
      id: 'wamid.button',
      ...(context === undefined ? {} : { context }),
    }),
    type: 'interactive',
    interactive: { type: 'button_reply', button_reply: { id, title } },
  }
}

/** One list-pick interaction of a fixture. */
export function listReply(
  id = 'row-1',
  title = 'Third',
  context: MessageBodyBase['context'] = undefined,
): MessageBodyInteractive {
  return {
    ...messageBase({
      id: 'wamid.list',
      ...(context === undefined ? {} : { context }),
    }),
    type: 'interactive',
    interactive: { type: 'list_reply', list_reply: { id, title } },
  }
}

/** One template quick reply of a fixture. */
export function templateButton(
  payload?: string,
  text = 'Stop',
  context: MessageBodyBase['context'] = undefined,
): MessageBodyButton {
  return {
    ...messageBase({
      id: 'wamid.template',
      ...(context === undefined ? {} : { context }),
    }),
    type: 'button',
    button: { text, ...(payload === undefined ? {} : { payload }) },
  }
}

/** One system notice of a fixture. */
export function systemMessage(
  body = 'Ada changed their phone number',
): MessageBodySystem {
  return { ...messageBase(), type: 'system', system: { body } }
}

/** A message of a type the migrated declaration does not model, which the platform may still send. */
export function untypedMessage(
  type: string,
  overrides: Partial<MessageBodyBase> = {},
): MessageBody {
  return { ...messageBase(overrides), type } as unknown as MessageBody
}

/** One `messages` value of a fixture. */
export function valueOf(
  messages: MessageBody[] | undefined,
  overrides: Partial<MessageValue> = {},
): MessageValue {
  return {
    messaging_product: 'whatsapp',
    metadata: {
      display_phone_number: '+1 555 0100',
      phone_number_id: PHONE_NUMBER_ID,
    },
    contacts: [{ profile: { name: WA_NAME }, wa_id: WA_ID }],
    ...(messages === undefined ? {} : { messages }),
    ...overrides,
  }
}

/** One delivery receipt of a fixture. */
export function statusOf(
  status: StatusBody['status'] = 'delivered',
  overrides: Partial<StatusBody> = {},
): StatusBody {
  return {
    id: 'wamid.1',
    status,
    timestamp: String(TIMESTAMP),
    recipient_id: WA_ID,
    ...overrides,
  }
}

/** One change of a fixture. */
export function changeOf(value: MessageValue, field = 'messages'): Change {
  return { field, value }
}

/** One entry of a fixture. */
export function entryOf(
  changes: Change[],
  overrides: Partial<Entry> = {},
): Entry {
  return { id: 'waba-1', time: TIMESTAMP, uid: 'uid', changes, ...overrides }
}

/** One delivery body around the given entries. */
export function deliveryOf(
  entries: Entry[],
  object = 'whatsapp_business_account',
): WebhookBody {
  return { object, entry: entries }
}

/** One delivery body around a single change. */
export function deliveryWith(
  change: Change,
  overrides: Partial<Entry> = {},
): WebhookBody {
  return deliveryOf([entryOf([change], overrides)])
}

/** One delivery body around the given messages. */
export function deliveryOfMessages(
  messages: MessageBody[],
  overrides: Partial<MessageValue> = {},
): WebhookBody {
  return deliveryWith(changeOf(valueOf(messages, overrides)))
}
