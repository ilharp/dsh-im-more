/**
 * Inbound decoding: one OneBot 11 event becomes an intake `Session`.
 *
 * Message events and the two recall notices are decoded; every other `post_type` is ignored. Segment content keeps
 * its text: a segment the vocabulary cannot express becomes a readable placeholder instead of disappearing, and an
 * event that carries no segment at all becomes an inbound `<raw>` element, because `InboundMessage.content` may not
 * be empty.
 */

import {
  type ChatRef,
  type Element,
  h,
  type InboundMessage,
  normalize,
  PlatformError,
  type Session,
  type UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Dict } from '@deepseek-ai/cosmokit'
import type { OneBotBot } from './bot.ts'
import { type CQCode, parseCqCode } from './cqcode.ts'
import { GROUP_PREFIX, PRIVATE_PREFIX } from './modes/shared.ts'
import type { AnonymousInfo, Payload, SenderInfo } from './types.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface OneBotReferrer {
  chatId: string
  messageId: string
  time: number
}

/**
 * The fields decoding reads: a `message` event, a `get_msg` answer, or the content of one forwarded node.
 * Every field is optional because those three wire shapes differ in which ones they carry.
 */
export interface MessageLike {
  message_id?: number
  real_id?: number
  time?: number
  post_type?: string
  notice_type?: string
  message_type?: 'private' | 'group' | 'guild'
  sub_type?: string
  sender?: Partial<SenderInfo>
  user_id?: number
  target_id?: number
  group_id?: number
  message?: unknown
  raw_message?: string
  anonymous?: AnonymousInfo
}

/** Text of a segment that has no element of its own. */
function placeholderOf(type: string, data: Dict<string>): string | undefined {
  switch (type) {
    case 'poke':
      return '[戳一戳]'
    case 'rps':
      return '[猜拳]'
    case 'dice':
      return '[骰子]'
    case 'shake':
      return '[抖动]'
    case 'anonymous':
      return '[匿名消息]'
    case 'contact':
      return '[名片]'
    case 'music':
      return '[音乐]'
    case 'tts':
      return '[语音]'
    case 'mface':
      return '[表情]'
    case 'markdown':
      return '[Markdown]'
    case 'keyboard':
      return '[按钮]'
    case 'node':
      return '[合并转发节点]'
    case 'location':
      return `[位置 ${data.lat ?? '?'},${data.lon ?? '?'}]`
    default:
      return undefined
  }
}

/** The title of a JSON/XML card, when it carries one; the card body itself is not printed. */
function cardTitle(source: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    // Not JSON: an XML card or a malformed payload, nothing to extract.
    void error
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const meta = (parsed as { meta?: unknown }).meta
  if (typeof meta === 'object' && meta !== null) {
    const detail = (meta as Record<string, unknown>).detail_1
    if (typeof detail === 'object' && detail !== null) {
      const title = (detail as Record<string, unknown>).title
      if (typeof title === 'string' && title !== '') return title
    }
  }
  const prompt = (parsed as { prompt?: unknown }).prompt
  if (typeof prompt === 'string' && prompt !== '') return prompt
  return undefined
}

/**
 * Validate one wire segment list.
 *
 * The array message format is JSON from another process, so every field is checked: a segment without a string `type`
 * is dropped, and parameter values are kept only when they are strings or numbers.
 *
 * @param value - a `message` field or a forwarded node's `content`.
 * @returns the segments that can be decoded.
 */
export function normalizeSegments(value: unknown): CQCode[] {
  if (typeof value === 'string') return parseCqCode(value)
  if (!Array.isArray(value)) return []
  const segments: CQCode[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const type = (item as { type?: unknown }).type
    if (typeof type !== 'string' || type === '') continue
    const source = (item as { data?: unknown }).data
    const data: Dict<string> = {}
    if (typeof source === 'object' && source !== null) {
      for (const [key, entry] of Object.entries(source)) {
        if (typeof entry === 'string') data[key] = entry
        else if (typeof entry === 'number') data[key] = String(entry)
      }
    }
    segments.push({ type, data })
  }
  return segments
}

/** The segments of one message: the `message` field by value, else the CQ string in `raw_message`. */
function segmentsOf(data: MessageLike): CQCode[] {
  if (data.message !== undefined && data.message !== null) {
    const segments = normalizeSegments(data.message)
    if (segments.length > 0) return segments
  }
  return typeof data.raw_message === 'string'
    ? parseCqCode(data.raw_message)
    : []
}

/** What one segment list decodes to. */
interface ContentParts {
  nodes: Element[]
  quote: string | undefined
  mentions: { self: boolean; all: boolean; users: UserRef[] }
}

/**
 * Decode one message's segments into the element vocabulary.
 *
 * @param bot - the receiving adapter (its `selfId` decides `mentions.self`).
 * @param segments - validated segments.
 * @returns the content nodes, the quoted message id and the mentions.
 */
export function decodeSegments(
  bot: OneBotBot,
  segments: readonly CQCode[],
): ContentParts {
  const nodes: Element[] = []
  const mentions: ContentParts['mentions'] = {
    self: false,
    all: false,
    users: [],
  }
  let quote: string | undefined

  for (const segment of segments) {
    const data = segment.data
    switch (segment.type) {
      case 'text':
        nodes.push(h.text(data.text ?? ''))
        break
      case 'face':
        nodes.push(
          h('emoji', {
            id: data.id ?? '',
            ...(data.name === undefined ? {} : { name: data.name }),
          }),
        )
        break
      case 'image':
        // The implementation's `url` or `file` is the source as-is; a bare file name is left for the host to skip.
        nodes.push(h('img', { src: data.url || data.file || '' }))
        if (data.type === 'flash') nodes.push(h.text('[闪照]'))
        break
      case 'record':
        nodes.push(h('audio', { src: data.url || data.file || '' }))
        break
      case 'video':
        nodes.push(h('video', { src: data.url || data.file || '' }))
        break
      case 'file':
        nodes.push(
          h('file', {
            src: data.url || data.file || '',
            ...(data.name === undefined ? {} : { name: data.name }),
          }),
        )
        break
      case 'at': {
        const qq = data.qq ?? ''
        if (qq === 'all') {
          mentions.all = true
          nodes.push(h('at', { type: 'all' }))
          break
        }
        mentions.users.push({
          id: qq,
          ...(data.name === undefined ? {} : { name: data.name }),
        })
        if (qq === bot.selfId) mentions.self = true
        nodes.push(
          h('at', {
            type: 'user',
            id: qq,
            ...(data.name === undefined ? {} : { name: data.name }),
          }),
        )
        break
      }
      case 'reply':
        // The quoted message is an id only; the host formats the reply from what it stored.
        quote = data.id ?? ''
        break
      case 'forward':
        nodes.push(h('forward', { id: data.id ?? '' }))
        break
      case 'share':
        nodes.push(h('a', { href: data.url ?? '' }, data.title ?? ''))
        break
      case 'json':
      case 'xml': {
        const title = cardTitle(data.data ?? '')
        nodes.push(h.text(title === undefined ? '[卡片]' : `[卡片] ${title}`))
        break
      }
      default: {
        const placeholder = placeholderOf(segment.type, data)
        if (placeholder !== undefined) {
          nodes.push(h.text(placeholder))
          break
        }
        const text = data.text
        nodes.push(
          h.text(
            text !== undefined && text !== '' ? text : `[${segment.type}]`,
          ),
        )
        break
      }
    }
  }

  return { nodes, quote, mentions }
}

/** A bounded description of an event that decoded to no content, so `<raw>` stays small. */
function rawPreview(data: MessageLike): Dict<string> {
  const preview: Dict<string> = {}
  for (const key of [
    'post_type',
    'message_type',
    'notice_type',
    'sub_type',
    'message_id',
    'group_id',
    'user_id',
  ] as const) {
    const value = data[key]
    if (value !== undefined) preview[key] = String(value)
  }
  return preview
}

/** The chat a message was sent in. */
export function chatOfMessage(data: MessageLike): ChatRef {
  if (
    data.message_type === 'group' ||
    (data.message_type === undefined && data.group_id !== undefined)
  ) {
    return { id: `${GROUP_PREFIX}${data.group_id ?? 0}`, type: 'group' }
  }
  const userId = data.sender?.user_id ?? data.user_id ?? data.target_id ?? 0
  return { id: `${PRIVATE_PREFIX}${userId}`, type: 'direct' }
}

/** The sender of one message; an anonymous group message has no usable sender, so its anonymous id stands in. */
function senderOf(data: MessageLike): UserRef {
  if (data.anonymous !== undefined) {
    return { id: String(data.anonymous.id), name: '匿名用户' }
  }
  const sender = data.sender ?? {}
  const name = sender.card || sender.nickname
  return {
    id: String(sender.user_id ?? data.user_id ?? 0),
    ...(name === undefined || name === '' ? {} : { name }),
    ...(sender.role === undefined ? {} : { role: sender.role }),
  }
}

/**
 * Decode one message payload.
 * @param bot - the receiving adapter.
 * @param data - a message event, or a `get_msg` answer.
 * @param chat - the chat to report; a `get_msg` answer carries no group id, so the caller passes its own.
 * @returns the inbound message.
 */
export function decodeMessage(
  bot: OneBotBot,
  data: MessageLike,
  chat: ChatRef = chatOfMessage(data),
): InboundMessage {
  const parts = decodeSegments(bot, segmentsOf(data))
  const id = String(data.message_id ?? 0)
  const time = (data.time ?? Math.floor(Date.now() / 1_000)) * 1_000
  const content = normalize(
    parts.nodes.length > 0
      ? parts.nodes
      : [
          h(
            'raw',
            {
              platform: 'onebot',
              type: data.post_type ?? 'message',
              data: rawPreview(data),
            },
            h.text(''),
          ),
        ],
  )
  const realId = data.real_id
  return {
    id,
    ...(realId === undefined || String(realId) === id
      ? {}
      : { aliases: [String(realId)] }),
    chat,
    sender: senderOf(data),
    content,
    ...(parts.quote === undefined ? {} : { quote: { id: parts.quote } }),
    mentions: parts.mentions,
    time,
    referrer: { chatId: chat.id, messageId: id, time } satisfies OneBotReferrer,
    raw: data,
  }
}

/** One `notice` that reports a recalled message. */
function deletedSession(bot: OneBotBot, data: Payload): Session {
  const group = data.notice_type === 'group_recall'
  const chat: ChatRef = group
    ? { id: `${GROUP_PREFIX}${data.group_id ?? 0}`, type: 'group' }
    : {
        id: `${PRIVATE_PREFIX}${data.user_id ?? data.target_id ?? 0}`,
        type: 'direct',
      }
  const time = (data.time ?? Math.floor(Date.now() / 1_000)) * 1_000
  return bot.session({
    type: 'message-deleted',
    id: `notice:${data.notice_type}:${data.time}:${data.message_id}`,
    timestamp: time,
    deleted: {
      id: String(data.message_id),
      chat,
      ...(data.operator_id === undefined
        ? {}
        : { operator: { id: String(data.operator_id) } }),
    },
    raw: data,
  })
}

/**
 * Decode one platform event.
 *
 * The event id is synthesized because OneBot events carry none, and the host dedupes on it: `message_id` alone would
 * collide with the ids some implementations restart from zero.
 *
 * @param bot - the receiving adapter.
 * @param data - the event payload.
 * @returns the session to publish, or undefined for an ignored event.
 */
export function decodePayload(
  bot: OneBotBot,
  data: Payload,
): Session | undefined {
  if (data.post_type === 'message') {
    if (data.message_type !== 'private' && data.message_type !== 'group') {
      return undefined
    }
    const message = decodeMessage(bot, data)
    return bot.session({
      type: 'message',
      id: `message:${data.message_id}:${data.time}`,
      timestamp: message.time,
      message,
      raw: data,
    })
  }
  if (data.post_type === 'notice') {
    if (
      data.notice_type === 'group_recall' ||
      data.notice_type === 'friend_recall'
    ) {
      return deletedSession(bot, data)
    }
  }
  return undefined
}

/**
 * Whether a parsed frame is one platform event.
 * @param value - a parsed JSON frame from the implementation.
 * @returns whether it is an event rather than an action answer.
 */
export function isPayload(value: unknown): value is Payload {
  if (typeof value !== 'object' || value === null) return false
  return typeof (value as { post_type?: unknown }).post_type === 'string'
}

/** One node of a `get_forward_msg` answer. */
interface ForwardNode {
  nickname: string
  content: unknown
}

/** Read the node list of a `get_forward_msg` answer; the standard calls it `message`, go-cqhttp `messages`. */
function forwardNodesOf(source: unknown): ForwardNode[] {
  if (typeof source !== 'object' || source === null) return []
  const record = source as { messages?: unknown; message?: unknown }
  const list = Array.isArray(record.messages)
    ? record.messages
    : Array.isArray(record.message)
      ? record.message
      : []
  const nodes: ForwardNode[] = []
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue
    if ((entry as { type?: unknown }).type !== 'node') continue
    const data = (entry as { data?: unknown }).data
    if (typeof data !== 'object' || data === null) continue
    const fields = data as {
      nickname?: unknown
      name?: unknown
      content?: unknown
    }
    const nickname =
      typeof fields.nickname === 'string'
        ? fields.nickname
        : typeof fields.name === 'string'
          ? fields.name
          : ''
    nodes.push({ nickname, content: fields.content })
  }
  return nodes
}

/** Collect the empty `forward` placeholders of a decoded message. */
function collectForwards(content: Element): Element<'forward'>[] {
  const found: Element<'forward'>[] = []
  const walk = (element: Element): void => {
    if (element.type === 'forward') {
      if (element.children.length === 0) found.push(element)
      return
    }
    for (const child of element.children) walk(child)
  }
  walk(content)
  return found
}

/**
 * Expand the merged forwards of one message into phrasing content, as the host's `im_read` expects.
 *
 * One forwarded node renders as its author in bold, a colon, the node content and a line break. The content model of
 * `<forward>` is phrasing, so no block element may be inserted.
 *
 * @param bot - the adapter, used for the `get_forward_msg` call.
 * @param message - the decoded message.
 * @returns the same message with every `forward` element expanded.
 */
export async function expandForward(
  bot: OneBotBot,
  message: InboundMessage,
): Promise<InboundMessage> {
  const forwards = collectForwards(message.content)
  if (forwards.length === 0) return message
  const request = bot.internal._request
  if (request === undefined) {
    throw new PlatformError(
      'retryable',
      'onebot: cannot read the forwarded message while the transport is not connected',
      { published: 'unknown' },
    )
  }
  for (const element of forwards) {
    const response = await request('get_forward_msg', {
      message_id: element.attrs.id,
    })
    if (response.retcode !== 0) continue
    const children: Element[] = []
    for (const node of forwardNodesOf(response.data)) {
      children.push(h('b', {}, h.text(node.nickname)), h.text(': '))
      children.push(
        ...decodeSegments(bot, normalizeSegments(node.content)).nodes,
      )
      children.push(h('br'))
    }
    element.children = children
  }
  return message
}
