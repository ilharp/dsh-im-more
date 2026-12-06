import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import { Config, ZulipBot } from '../src/adapter.ts'
import type { ZulipConfig, ZulipEvent } from '../src/adapter.ts'
import type { MessagesEvent } from '../src/types/api.ts'

/** The target every render test publishes into: a stream chat with a topic. */
export const TARGET = {
  chat: { id: 'stream:9/announce', type: 'topic' as const },
}

/** Mount one adapter on a fresh context without starting the queue. */
export async function mountZulip(
  overrides: Partial<ZulipConfig> = {},
  options: { limit?: number | undefined } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const config = Config({
    baseUrl: 'https://org.zulip.test',
    email: 'bot@example.test',
    key: 'test-key',
    ...overrides,
  } as ZulipConfig)
  const bot = new ZulipBot(ctx, config)
  // Deterministic upload keys so conformance, goldens and send assertions never depend on the transport.
  bot.upload = async (ref: ResourceRefLike) => ({
    key: `/user_uploads/1/test/${slugOf(ref.src)}`,
  })
  // A connected bot always has the bound of the queue it registered; tests that need "no bound" pass `limit: undefined`.
  bot.maxMessageChars = 'limit' in options ? options.limit : 10_000
  return { ctx, bot, config }
}

/** What the adapter's upload override reads from a resource reference. */
interface ResourceRefLike {
  kind: string
  src: string
}

/** A file name safe for a test URL. */
function slugOf(src: string): string {
  const segment = src.slice(src.lastIndexOf('/') + 1)
  return segment === '' ? 'file' : segment.replace(/[^a-zA-Z0-9._-]+/g, '-')
}

/** One API request the fake transport answered. */
export interface ApiCall {
  method: string
  path: string
  query: URLSearchParams
  /** `URLSearchParams` for a form body, `FormData` for an upload, undefined for GET/DELETE. */
  body: unknown
  headers: Headers
}

/** What the fake platform answers for one request. */
export type ApiAnswer = (call: ApiCall) => Response | Promise<Response>

/** A JSON answer, as the Zulip API sends it. */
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
    throw new Error(
      `unexpected Zulip call ${call.method} ${call.path} in this test`,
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

/** Answer by request path, failing the test on an unexpected call. */
export function answering(
  table: Record<string, (call: ApiCall) => Response | Promise<Response>>,
): ApiAnswer {
  return (call) => {
    const handler = table[call.path]
    if (handler === undefined) {
      throw new Error(`unexpected Zulip call ${call.method} ${call.path}`)
    }
    return handler(call)
  }
}

/** The form body of one request. */
export function formOf(call: ApiCall): Record<string, string> {
  if (call.body instanceof URLSearchParams) {
    return Object.fromEntries(call.body.entries())
  }
  throw new Error(`the request carried no form body (${String(call.body)})`)
}

/** The sessions the bot would publish, with `receive` replaced. */
export function captureSessions(bot: ZulipBot): Session[] {
  const sessions: Session[] = []
  bot.receive = async (session) => {
    sessions.push(session)
  }
  return sessions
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

/** Wait one macrotask, so a fresh timer or a queued continuation runs. */
export function tick(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** One `message` event of the queue. */
export function messageEvent(
  id: number,
  message: MessagesEvent,
  flags: string[] = [],
): ZulipEvent {
  return { id, type: 'message', message, flags }
}

/** A stream message as the platform reports it. */
export function streamMessage(
  id: number,
  overrides: Partial<MessagesEvent> = {},
): MessagesEvent {
  return {
    id,
    type: 'stream',
    stream_id: 9,
    subject: 'announce',
    display_recipient: 'general',
    sender_id: 31,
    sender_full_name: 'Alice',
    sender_email: 'alice@example.test',
    timestamp: 1_700_000_000,
    content: 'hello',
    ...overrides,
  }
}
