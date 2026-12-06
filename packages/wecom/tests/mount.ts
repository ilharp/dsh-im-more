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
import { createCipheriv } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pinTaskIdSalt } from '../src/modes/shared.ts'
import { Config, signatureOf, WecomBot, WecomWebhook } from '../src/adapter.ts'
import type { WecomConfig, WecomPayload } from '../src/adapter.ts'

// Every payload a test serializes carries a deterministic `task_id` (`dsh-test-<n>`): the production segment is seeded
// from process entropy, which would make a golden and any payload equality depend on that random value.
pinTaskIdSalt('test')

/** The enterprise id of every fixture (the one of the platform's own encryption example). */
export const CORP_ID = 'wx5823bf96d3bd56c7'

/** The application `AgentID` of every fixture. */
export const AGENT_ID = '218'

/** Another application of the same enterprise, which the callback filter must reject. */
export const OTHER_AGENT_ID = '219'

/** The application secret of every fixture. */
export const SECRET = 'corp-secret'

/** The callback token of every fixture (the one of the platform's own encryption example). */
export const TOKEN = 'QDG6eK'

/** The `EncodingAESKey` of every fixture: the published example key. */
export const AES_KEY = 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C'

/** The member userid of every fixture. */
export const USER_ID = 'zhangsan'

/** The callback path of every fixture. */
export const CALLBACK_PATH = '/wecom'

/** The platform timestamp of every fixture, in seconds as the callback carries it. */
export const TIMESTAMP = 1_403_000_000

/** The `nonce` of every fixture. */
export const NONCE = '1372623149'

/** The message id of every fixture. */
export const MSG_ID = '4561255354251345929'

/** The default chat a render targets: the member's direct conversation with the application. */
export const TARGET: Target = { chat: { id: USER_ID, type: 'direct' } }

/** One recorded route of the fake web server. */
export interface FakeRoute {
  kind: 'exact'
  path: string
  auth: string | undefined
  handler?: (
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

  /** The route registered at `path`, whichever kind it is. */
  at(path: string): FakeRoute | undefined {
    return this.routes.find((route) => route.path === path)
  }
}

/** One complete configuration of a fixture. */
export function wecomConfig(overrides: Partial<WecomConfig> = {}): WecomConfig {
  return Config({
    corpId: CORP_ID,
    agentId: AGENT_ID,
    secret: SECRET,
    token: TOKEN,
    aesKey: AES_KEY,
    ...overrides,
  } as WecomConfig)
}

/** Mount one adapter on a fresh context without connecting a transport. */
export async function mountWecom(
  overrides: Partial<WecomConfig> = {},
  options: { webServer?: boolean; realUpload?: boolean } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const config = wecomConfig(overrides)
  const bot = new WecomBot(ctx, config)
  // Deterministic keys so conformance and goldens render the same payloads on every run; a test of the upload path
  // replaces `upload` itself instead.
  if (options.realUpload !== true) {
    bot.upload = async (ref) => ({ key: `wecom-media:${ref.kind}:${ref.src}` })
  }
  return { ctx, bot, config }
}

/** Render one content tree through the `markdown` mode, offline, on a throw-away context. */
export async function renderMarkdown(
  content: Fragment,
  overrides: Partial<WecomConfig> = {},
  target: Target = TARGET,
): Promise<RenderedContent> {
  const { ctx, bot } = await mountWecom(overrides)
  try {
    return await renderContent(bot, content, {
      target,
      mode: bot.modes.markdown,
    })
  } finally {
    await ctx.fiber.dispose()
  }
}

/** The request bodies of one rendered tree. */
export function payloadsOf(rendered: RenderedContent): WecomPayload[] {
  return rendered.payloads as WecomPayload[]
}

/** The markdown bodies of one rendered tree, ignoring media and card messages. */
export function bodiesOf(rendered: RenderedContent): string[] {
  return payloadsOf(rendered).map((payload) =>
    payload.msgtype === 'markdown' ? payload.markdown.content : '',
  )
}

/** One request the fake platform answered. */
export interface ApiCall {
  method: string
  /** Full request URL, so a test can check which host and query the call used. */
  href: string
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
 * Route every API request of a context through `answer`, recording what was asked for.
 *
 * @param ctx - the context whose `http` service makes the requests.
 * @param answer - the platform stand-in.
 * @returns the recorded calls.
 */
export function hookApi(
  ctx: Context,
  answer: ApiAnswer = (call) => {
    throw new Error(`unexpected WeCom call ${call.method} ${call.path}`)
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
    throw new Error(`unexpected WeCom call ${call.method} ${call.path}`)
  }
}

/** The calls to one endpoint path. */
export function callsTo(calls: readonly ApiCall[], path: string): ApiCall[] {
  return calls.filter((call) => call.path === path)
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

/** The multipart body of one request, whichever `FormData` class the HTTP service adopted. */
export function formOf(call: ApiCall): FormData {
  const body = call.body
  if (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as FormData).get === 'function'
  ) {
    return body as FormData
  }
  throw new Error('the request carried no multipart body')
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

/** A request whose body is `body`, whose method is `method` and whose target is `url`. */
export function fakeRequest(
  body: string,
  headers: Record<string, string> = {},
  method = 'POST',
  url = CALLBACK_PATH,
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
export function captureSessions(bot: WecomBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
}

/** One route handler, as the fake web server records it. */
export type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>

/** Mount an adapter with a fake web server and start its callback route. */
export async function startWebhook(overrides: Partial<WecomConfig> = {}) {
  const mounted = await mountWecom(overrides, { webServer: true })
  const webServer = mounted.ctx.get('webServer') as FakeWebServer
  const webhook = new WecomWebhook(mounted.bot, webServer)
  webhook.start()
  const handler = webServer.at(CALLBACK_PATH)?.handler
  if (handler === undefined)
    throw new Error('the callback route is not registered')
  return { ...mounted, webServer, webhook, handler }
}

/** Deliver one callback to a started route. */
export async function deliver(
  handler: Handler,
  body: string,
  url = CALLBACK_PATH,
  method = 'POST',
) {
  const { response, state } = fakeResponse()
  await handler(fakeRequest(body, {}, method, url), response)
  return state
}

/** One `<xml>` document with CDATA-wrapped fields. */
export function xmlOf(fields: Record<string, string>): string {
  const body = Object.entries(fields)
    .map(([name, value]) => `<${name}><![CDATA[${value}]]></${name}>`)
    .join('')
  return `<xml>${body}</xml>`
}

/**
 * Encrypt one plaintext exactly as the platform does, for the callback fixtures.
 *
 * The random 16-byte prefix is fixed rather than drawn from `randomBytes`, so a fixture ciphertext — and therefore every
 * request built from it — is identical on every run; only the documented vector's own ciphertext is random.
 */
export function encryptFor(
  aesKey: string,
  receiveId: string,
  message: string,
): string {
  const key = Buffer.from(`${aesKey}=`, 'base64')
  const plaintext = Buffer.from(message, 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32BE(plaintext.length)
  const body = Buffer.concat([
    Buffer.alloc(16, 0x2a),
    header,
    plaintext,
    Buffer.from(receiveId, 'utf8'),
  ])
  const padding = 32 - (body.length % 32)
  const padded = Buffer.concat([body, Buffer.alloc(padding, padding)])
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString(
    'base64',
  )
}

/** The fields of one inbound text message. */
export function messageFields(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    ToUserName: CORP_ID,
    FromUserName: USER_ID,
    CreateTime: String(TIMESTAMP),
    MsgId: MSG_ID,
    MsgType: 'text',
    Content: 'hello',
    AgentID: AGENT_ID,
    ...overrides,
  }
}

/** One encrypted callback: the outer XML and the signed query string that carries it. */
export function encryptedCallback(
  fields: Record<string, string>,
  options: {
    receiveId?: string
    token?: string
    timestamp?: string
    nonce?: string
    agentId?: string
  } = {},
): { body: string; url: string } {
  const encrypt = encryptFor(
    AES_KEY,
    options.receiveId ?? CORP_ID,
    xmlOf(fields),
  )
  const timestamp = options.timestamp ?? String(TIMESTAMP)
  const nonce = options.nonce ?? NONCE
  const msgSignature = signatureOf(
    options.token ?? TOKEN,
    timestamp,
    nonce,
    encrypt,
  )
  return {
    body: xmlOf({
      ToUserName: CORP_ID,
      AgentID: options.agentId ?? AGENT_ID,
      Encrypt: encrypt,
    }),
    url: `${CALLBACK_PATH}?${new URLSearchParams({ msg_signature: msgSignature, timestamp, nonce })}`,
  }
}

/** One plaintext callback (a profile that switched the platform to plaintext mode). */
export function plainCallback(fields: Record<string, string>): {
  body: string
  url: string
} {
  return { body: xmlOf(fields), url: CALLBACK_PATH }
}

/** One signed query string for a verification request. */
export function verifyQuery(
  echostr: string,
  options: { token?: string; timestamp?: string; nonce?: string } = {},
): string {
  const timestamp = options.timestamp ?? String(TIMESTAMP)
  const nonce = options.nonce ?? NONCE
  const msgSignature = signatureOf(
    options.token ?? TOKEN,
    timestamp,
    nonce,
    echostr,
  )
  return `${CALLBACK_PATH}?${new URLSearchParams({ msg_signature: msgSignature, timestamp, nonce, echostr })}`
}
