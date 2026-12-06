/**
 * Fixtures shared by the adapter tests: protocol message builders, an API router delivered through the `http/fetch`
 * hook, and a stand-in socket delivered through `http/websocket`. Nothing here touches the network.
 */

import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { WebSocket } from '@deepseek-ai/cordis-plugin-im-core'
import { Config, MilkyBot } from '../src/adapter.ts'
import type { MilkyConfig } from '../src/adapter.ts'
import type {
  FriendEntity,
  IncomingFriendMessage,
  IncomingGroupMessage,
  IncomingSegment,
  IncomingTempMessage,
  Event as MilkyEvent,
} from '../src/types/schema.ts'

/** One call the adapter made to the protocol endpoint. */
export interface ApiCall {
  api: string
  url: URL
  body: Record<string, unknown>
  headers: Headers
}

/** What the fake endpoint answers for one API call. */
export type ApiAnswer =
  Response | ((call: ApiCall) => Response | Promise<Response>)

/** A `status: 'ok'` envelope. */
export function ok(data: unknown = {}): Response {
  return Response.json({ status: 'ok', retcode: 0, data, message: '' })
}

/** A `status: 'failed'` envelope with the given retcode. */
export function failed(retcode: number, message = 'failed'): Response {
  return Response.json({ status: 'failed', retcode, data: {}, message })
}

/** The login and version answers the connection handshake needs. */
export function identityAnswer(
  login: { uin: number; nickname: string } = { uin: 10001, nickname: 'Bot' },
): ApiAnswer {
  return (call) => {
    if (call.api === 'get_login_info') return ok(login)
    if (call.api === 'get_impl_info') {
      return ok({
        impl_name: 'LLOneBot',
        impl_version: '0.2.0',
        qq_protocol_version: '8.9.63',
        qq_protocol_type: 'linux',
        milky_version: '1.3',
      })
    }
    return ok()
  }
}

/** The group every builder starts from. */
export function group(): IncomingGroupMessage['group'] {
  return {
    group_id: 123456,
    group_name: 'Test Group',
    member_count: 3,
    max_member_count: 200,
    remark: '',
    created_time: 0,
    description: '',
    question: '',
    announcement: '',
  }
}

/** The member every group message starts from. */
export function member(
  overrides: Partial<IncomingGroupMessage['group_member']> = {},
): IncomingGroupMessage['group_member'] {
  return {
    user_id: 10002,
    nickname: 'Alice',
    sex: 'unknown',
    group_id: 123456,
    card: '',
    title: '',
    level: 1,
    role: 'member',
    join_time: 0,
    last_sent_time: 0,
    ...overrides,
  }
}

/** The friend every direct message starts from. */
export function friend(overrides: Partial<FriendEntity> = {}): FriendEntity {
  return {
    user_id: 20002,
    nickname: 'Bob',
    sex: 'male',
    qid: 'bob',
    remark: '',
    category: { category_id: 0, category_name: 'default' },
    ...overrides,
  }
}

/** One group message with the given segments. */
export function groupMessage(
  segments: IncomingSegment[],
  overrides: Partial<IncomingGroupMessage> = {},
): IncomingGroupMessage {
  return {
    message_scene: 'group',
    peer_id: 123456,
    message_seq: 7788,
    sender_id: 10002,
    time: 1_700_000_000,
    segments,
    group: group(),
    group_member: member(),
    ...overrides,
  }
}

/** One direct message with the given segments. */
export function friendMessage(
  segments: IncomingSegment[],
  overrides: Partial<IncomingFriendMessage> = {},
): IncomingFriendMessage {
  return {
    message_scene: 'friend',
    peer_id: 20002,
    message_seq: 12,
    sender_id: 20002,
    time: 1_700_000_001,
    segments,
    friend: friend(),
    ...overrides,
  }
}

/** One temporary-conversation message with the given segments. */
export function tempMessage(
  segments: IncomingSegment[],
  overrides: Partial<IncomingTempMessage> = {},
): IncomingTempMessage {
  return {
    message_scene: 'temp',
    peer_id: 30003,
    message_seq: 3,
    sender_id: 30003,
    time: 1_700_000_002,
    segments,
    ...overrides,
  }
}

/** Segment builders; each returns the literal the protocol would send. */
export const seg = {
  text: (text: string): IncomingSegment => ({ type: 'text', data: { text } }),
  mention: (user_id: number, name = ''): IncomingSegment => ({
    type: 'mention',
    data: { user_id, name },
  }),
  mentionAll: (): IncomingSegment => ({ type: 'mention_all', data: {} }),
  reply: (
    message_seq: number,
    sender_id: number,
    sender_name?: string,
  ): IncomingSegment => ({
    type: 'reply',
    data: {
      message_seq,
      sender_id,
      sender_name,
      time: 1_699_999_999,
      segments: [
        {
          type: 'text',
          data: { text: 'quoted text' },
        },
      ],
    },
  }),
  image: (
    resource_id = 'res-image',
    sub_type: 'normal' | 'sticker' = 'normal',
  ): IncomingSegment => ({
    type: 'image',
    data: {
      resource_id,
      temp_url: `https://cdn.example/${resource_id}`,
      width: 320,
      height: 200,
      summary: '[图片]',
      sub_type,
    },
  }),
  record: (resource_id = 'res-record'): IncomingSegment => ({
    type: 'record',
    data: {
      resource_id,
      temp_url: `https://cdn.example/${resource_id}`,
      duration: 3,
    },
  }),
  video: (resource_id = 'res-video'): IncomingSegment => ({
    type: 'video',
    data: {
      resource_id,
      temp_url: `https://cdn.example/${resource_id}`,
      width: 640,
      height: 360,
      duration: 12,
    },
  }),
  file: (
    file_id = 'file-1',
    file_name = 'report.pdf',
    file_hash?: string,
  ): IncomingSegment => ({
    type: 'file',
    data: { file_id, file_name, file_size: 20480, file_hash },
  }),
  face: (face_id = '14'): IncomingSegment => ({
    type: 'face',
    data: { face_id, is_large: false },
  }),
  marketFace: (url = 'https://cdn.example/face.png'): IncomingSegment => ({
    type: 'market_face',
    data: {
      emoji_package_id: 1,
      emoji_id: 'e1',
      key: 'k',
      summary: '[表情]',
      url,
    },
  }),
  forward: (forward_id = 'forward-1'): IncomingSegment => ({
    type: 'forward',
    data: { forward_id, title: 'Chat history', preview: [], summary: '' },
  }),
  lightApp: (json_payload = '{}'): IncomingSegment => ({
    type: 'light_app',
    data: { app_name: 'Mini', json_payload },
  }),
  xml: (): IncomingSegment => ({
    type: 'xml',
    data: { service_id: 1, xml_payload: '<msg/>' },
  }),
  markdown: (content = '**bold**'): IncomingSegment => ({
    type: 'markdown',
    data: { content },
  }),
}

/** A received payload the union type does not know yet (a newer endpoint's segment). */
export function unknownSegment(type: string): IncomingSegment {
  return { type, data: {} } as unknown as IncomingSegment
}

/** One protocol event envelope. */
export function event(
  event_type: string,
  data: object,
  self_id = 10001,
  time = 1_700_000_000,
): MilkyEvent {
  return { event_type, time, self_id, data } as MilkyEvent
}

/**
 * A stand-in for the platform socket: records what the adapter sends, and lets a test open, replay and close it.
 *
 * It is handed out through the `http/websocket` hook, so it only has to be structurally close enough to undici's
 * `WebSocket` for the adapter's `addEventListener` / `close` calls.
 */
export class Socket extends EventTarget {
  url = 'ws://127.0.0.1:3000/event'
  protocol = ''
  readyState = 0
  binaryType: 'blob' | 'arraybuffer' = 'blob'
  /** Payloads the adapter sent (this adapter only receives, so normally empty). */
  sent: unknown[] = []
  closed = false
  closeCode: number | undefined

  send(data: unknown): void {
    this.sent.push(data)
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    this.closed = true
    this.readyState = 3
    this.closeCode = code
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }))
  }

  /** The transport is open. */
  open(): void {
    if (this.closed) return
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  /** Deliver one protocol event. */
  receive(event: unknown): void {
    this.dispatchEvent(
      Object.assign(new Event('message'), { data: JSON.stringify(event) }),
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
}

/** Everything a mounted plugin test needs. */
export interface MountedPlugin {
  ctx: Context
  bot: MilkyBot
  config: MilkyConfig
  sockets: Socket[]
  calls: ApiCall[]
}

/**
 * Load the adapter as a service on a fresh context, with the event socket and every API call intercepted.
 *
 * @param answer - what the fake endpoint answers; defaults to the login handshake and empty `ok` for the rest.
 * @param overrides - configuration overrides.
 * @returns the context, the bot, the created sockets and the recorded calls.
 */
export async function mountPlugin(
  overrides: Partial<MilkyConfig> = {},
  answer: ApiAnswer = identityAnswer(),
): Promise<MountedPlugin> {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const sockets: Socket[] = []
  const calls: ApiCall[] = []
  ctx.on('http/websocket', (() => {
    const socket = new Socket()
    sockets.push(socket)
    return socket as unknown as WebSocket
  }) as never)
  ctx.on('http/fetch', async (url, init) => {
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {}
    const call: ApiCall = {
      api: url.pathname.replace(/^\/api\//, ''),
      url,
      body,
      headers: new Headers(
        init.headers as ConstructorParameters<typeof Headers>[0],
      ),
    }
    calls.push(call)
    if (typeof answer === 'function') return await answer(call)
    return answer
  })
  const config = Config({
    endpoint: 'http://127.0.0.1:3000',
    selfId: '10001',
    ...overrides,
  } as MilkyConfig)
  await ctx.plugin(MilkyBot, config)
  const bot = ctx.bots.find((candidate) => candidate instanceof MilkyBot)!
  return { ctx, bot, config, sockets, calls }
}

/** Mount the adapter and drive it to ONLINE: open the first socket and wait for the identity read. */
export async function mountOnline(
  overrides: Partial<MilkyConfig> = {},
  answer: ApiAnswer = identityAnswer(),
): Promise<MountedPlugin> {
  const mounted = await mountPlugin(overrides, answer)
  const socket = await waitForSocket(mounted)
  socket.open()
  await waitFor(
    () => mounted.bot.status === Status.ONLINE,
    'the bot to come online',
  )
  return mounted
}

/** Wait until the adapter created its next socket and return it. */
export async function waitForSocket(mounted: MountedPlugin): Promise<Socket> {
  const { sockets } = mounted
  await waitFor(() => sockets.length > 0, 'a websocket')
  return sockets[sockets.length - 1]!
}

/** Poll until `check` holds; throws with `what` after five seconds. */
export async function waitFor(
  check: () => boolean,
  what: string,
): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}
