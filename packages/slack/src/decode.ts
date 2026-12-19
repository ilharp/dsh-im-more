/**
 * Inbound decoding: one Slack event becomes an intake `Session`, and one message object becomes an `InboundMessage`.
 *
 * The event kinds the vocabulary can carry are messages (the plain kind plus `file_share` and `thread_broadcast`),
 * message deletions and reactions; everything else is dropped. Message content is decoded from `blocks` when the
 * message has any, and from the `text` field otherwise, so a plain-text message is not lost.
 */

import {
  createThreadChat,
  h,
  normalize,
  parentChatOf,
} from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  Element,
  InboundMessage,
  Session,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { SlackBot } from './bot.ts'
import { parseMrkdwn, unescape } from './mrkdwn.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface SlackReferrer {
  /** Channel the message appeared in. */
  channel: string
  /** Message timestamp. */
  ts: string
  /** Thread root, when the message is a thread reply. */
  threadTs?: string
  team?: string
}

/** A file attachment of one message. */
export interface SlackFile {
  id: string
  mimetype?: string
  name?: string | null
  title?: string | null
  created?: number
}

/**
 * The message fields decoding reads.
 *
 * Every field is optional: the message arrives as an event (whose subtypes carry different fields), as a
 * `conversations.history` row, or as the `message` of a `chat.postMessage` answer. The fields are read structurally
 * because this is the wire.
 */
export interface SlackMessageLike {
  ts?: string
  event_ts?: string
  text?: string
  blocks?: readonly unknown[]
  files?: readonly SlackFile[]
  user?: string
  bot_id?: string
  username?: string
  channel?: string
  channel_type?: string
  thread_ts?: string
  team?: string
  subtype?: string
  previous_message?: SlackMessageLike
  deleted_ts?: string
  reaction?: string
  item?: { type?: string; channel?: string; ts?: string }
  type?: string
}

/** The envelope of one received event; the Events API body is the same object as the Socket Mode payload. */
export interface SlackEnvelopeLike {
  type?: string
  event?: SlackMessageLike
  event_id?: string
  event_ts?: string
  team_id?: string
}

/** One JSON object from the wire. */
type Dict = Record<string, unknown>

/** One JSON value from the wire, when it is an object. */
function asRecord(value: unknown): Dict | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Dict)
    : undefined
}

/** One JSON value from the wire, when it is a string. */
function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** One JSON value from the wire, when it is an array. */
function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * Chat type of one Slack conversation.
 *
 * The event's `channel_type` is authoritative when it is present; an id prefix is the fallback, because the read
 * endpoints answer without a type.
 *
 * @param id - the conversation id (`C…`, `G…`, `D…`).
 * @param channelType - `channel_type` of the event, when it carried one.
 * @returns the DSH chat type.
 */
export function chatTypeOf(
  id: string,
  channelType: string | undefined,
): ChatRef['type'] {
  if (channelType === 'im') return 'direct'
  if (channelType !== undefined) return 'group'
  return id.startsWith('D') ? 'direct' : 'group'
}

/** The chat one message belongs to; a message event names the conversation it appeared in. */
function chatRefOf(data: SlackMessageLike): ChatRef {
  const id = data.channel ?? ''
  return { id, type: chatTypeOf(id, data.channel_type) }
}

/** A Slack timestamp (seconds with a fraction) as milliseconds. */
function timeOf(ts: string | undefined): number {
  const seconds = Number(ts ?? '')
  return Number.isFinite(seconds) ? Math.floor(seconds * 1000) : Date.now()
}

/** Decode one `emoji` rich-text node's `unicode` (`1f389`, or a `-`-joined sequence) into its characters. */
function unicodeOf(unicode: string): string | undefined {
  const codePoints: number[] = []
  for (const part of unicode.split('-')) {
    const codePoint = Number.parseInt(part, 16)
    if (!Number.isFinite(codePoint) || codePoint <= 0) return undefined
    codePoints.push(codePoint)
  }
  if (codePoints.length === 0) return undefined
  try {
    return String.fromCodePoint(...codePoints)
  } catch (error) {
    // A code point above U+10FFFF is not a character; the emoji's short name stands in.
    void error
    return undefined
  }
}

/**
 * Decode the inline nodes of one `rich_text*` node.
 * @param raw - the node's `elements` array.
 * @returns the content nodes.
 */
export function decodeRichText(raw: unknown): Element[] {
  const nodes: Element[] = []
  for (const item of asArray(raw)) {
    const node = asRecord(item)
    if (node === undefined) continue
    switch (asString(node.type)) {
      case 'text': {
        const text = unescape(asString(node.text) ?? '')
        const style = asRecord(node.style) ?? {}
        let element: Element = h.text(text)
        if (style.bold === true) element = h('b', {}, element)
        if (style.italic === true) element = h('i', {}, element)
        if (style.strike === true) element = h('s', {}, element)
        if (style.code === true) element = h('code', {}, element)
        nodes.push(element)
        break
      }
      case 'link': {
        const href = asString(node.url) ?? ''
        const label = unescape(asString(node.text) ?? '')
        nodes.push(h('a', { href }, label === '' ? href : label))
        break
      }
      case 'emoji': {
        const unicode = asString(node.unicode)
        const text = unicode === undefined ? undefined : unicodeOf(unicode)
        if (text !== undefined) nodes.push(h.text(text))
        else if (asString(node.name) !== undefined) {
          nodes.push(h.text(`:${asString(node.name)!}:`))
        }
        break
      }
      case 'user': {
        const id = asString(node.user_id) ?? ''
        nodes.push(h('at', { type: 'user', id }))
        break
      }
      case 'broadcast': {
        nodes.push(
          h('at', { type: asString(node.range) === 'here' ? 'here' : 'all' }),
        )
        break
      }
      default: {
        // A node Slack added later: keeping its text field loses no content.
        const text = asString(node.text)
        if (text !== undefined && text !== '')
          nodes.push(h.text(unescape(text)))
        break
      }
    }
  }
  return nodes
}

/** One `rich_text*` block (or a `rich_text_*` node inside it) as content nodes. */
function decodeRichBlock(block: Dict): Element[] {
  const nodes: Element[] = []
  for (const item of asArray(block.elements)) {
    const element = asRecord(item)
    if (element === undefined) continue
    switch (asString(element.type)) {
      case 'rich_text_section':
        nodes.push(...decodeRichText(element.elements))
        break
      case 'rich_text_list': {
        const items: Element[] = []
        for (const entry of asArray(element.elements)) {
          const section = asRecord(entry)
          if (section === undefined) continue
          items.push(h('li', {}, ...decodeRichText(section.elements)))
        }
        nodes.push(
          h(asString(element.style) === 'ordered' ? 'ol' : 'ul', {}, ...items),
        )
        break
      }
      case 'rich_text_preformatted':
        nodes.push(h('pre', {}, ...decodeRichText(element.elements)))
        break
      case 'rich_text_quote':
        nodes.push(h('blockquote', {}, ...decodeRichText(element.elements)))
        break
      default: {
        const text = asString(element.text)
        if (text !== undefined && text !== '')
          nodes.push(h.text(unescape(text)))
        break
      }
    }
  }
  return nodes
}

/**
 * Decode the `blocks` of one message.
 *
 * Only the two block kinds that carry content are decoded: `rich_text` (sections, lists, preformatted and quoted runs)
 * and `section` (its mrkdwn text). The rest — `header`, `divider`, `context`, `image`, `actions`, `file` — are left to
 * the message's `text` field, which Slack keeps as the notification fallback of a blocks message.
 *
 * @param raw - the message's `blocks`.
 * @returns the content nodes; empty when the blocks carried nothing decodable.
 */
export function decodeBlocks(raw: readonly unknown[]): Element[] {
  const nodes: Element[] = []
  for (const item of raw) {
    const block = asRecord(item)
    if (block === undefined) continue
    if (asString(block.type) === 'rich_text') {
      nodes.push(...decodeRichBlock(block))
      continue
    }
    if (asString(block.type) === 'section') {
      const text = asRecord(block.text)
      const content = asString(text?.text)
      if (content !== undefined && content !== '') {
        nodes.push(...parseMrkdwn(content))
      }
    }
  }
  return nodes
}

/**
 * Decode one attachment into the element that names it.
 *
 * The element's source is the bot's own `satori:` route rather than `url_private`: that URL needs the bot token, which
 * the host does not have.
 *
 * @param bot - the receiving adapter, whose route serves the bytes.
 * @param file - one `files[]` entry of the message.
 * @returns the media element, typed by the file's MIME type.
 */
export function decodeFile(bot: SlackBot, file: SlackFile): Element {
  const src = bot.getInternalUrl(`/files/${file.id}`)
  const mime = file.mimetype ?? ''
  if (mime.startsWith('image/')) return h('img', { src })
  if (mime.startsWith('audio/')) return h('audio', { src })
  if (mime.startsWith('video/')) return h('video', { src })
  const name = file.name ?? file.title ?? ''
  return h('file', { src, ...(name === '' ? {} : { name }) })
}

/** Collect what one decoded message mentions; the self mention is what makes a group chat answer. */
function collectMentions(
  bot: SlackBot,
  content: Element,
): InboundMessage['mentions'] {
  const users: UserRef[] = []
  const seen = new Set<string>()
  const mentions = { self: false, all: false, users }
  const walk = (element: Element): void => {
    if (element.type === 'at') {
      if (element.attrs.type === 'all') mentions.all = true
      else if (element.attrs.type === 'user') {
        const id = element.attrs.id
        if (id !== undefined && !seen.has(id)) {
          seen.add(id)
          users.push({
            id,
            ...(element.attrs.name === undefined
              ? {}
              : { name: element.attrs.name }),
          })
        }
        if (id !== undefined && id === bot.selfId) mentions.self = true
      }
    }
    for (const child of element.children) walk(child)
  }
  walk(content)
  return mentions
}

/** A bounded description of a message that decoded to no content, so `<raw>` stays small. */
function rawPreview(data: SlackMessageLike): Dict {
  const preview: Dict = {}
  for (const key of [
    'type',
    'subtype',
    'ts',
    'channel',
    'user',
    'bot_id',
  ] as const) {
    const value = data[key]
    if (typeof value === 'string') preview[key] = value
  }
  const files = data.files ?? []
  if (files.length > 0) preview.files = files.length
  return preview
}

/** The sender of one message: Slack names the user, or the bot app of a bot message. */
function senderOf(data: SlackMessageLike): UserRef {
  const id = data.user ?? data.bot_id ?? data.username ?? ''
  return { id, ...(data.bot_id === undefined ? {} : { isBot: true }) }
}

/**
 * Decode one message object into an inbound message.
 *
 * @param bot - the receiving adapter.
 * @param data - a message event, a `conversations.history` row, or the `message` of a send answer.
 * @param chat - the chat to report; defaults to the one the message names.
 * @returns the decoded message, whose `content` is never empty.
 */
export function decodeMessage(
  bot: SlackBot,
  data: SlackMessageLike,
  chat?: ChatRef,
): InboundMessage {
  const nodes = decodeBlocks(data.blocks ?? [])
  if (nodes.length === 0 && data.text !== undefined && data.text !== '') {
    nodes.push(...parseMrkdwn(data.text))
  }
  for (const file of data.files ?? []) nodes.push(decodeFile(bot, file))
  const content = normalize(
    nodes.length > 0
      ? nodes
      : [
          h(
            'raw',
            {
              platform: 'slack',
              type: data.subtype ?? data.type ?? 'message',
              data: rawPreview(data),
            },
            h.text(''),
          ),
        ],
  )

  const time = timeOf(data.ts)
  const threadTs = data.thread_ts
  const inThread = threadTs !== undefined && threadTs !== data.ts
  const baseChat = chat ?? chatRefOf(data)
  const resolvedChat =
    chat !== undefined
      ? chat
      : inThread && bot.config.threadScope === 'thread'
        ? createThreadChat(baseChat, threadTs)
        : baseChat
  const referrer: SlackReferrer = {
    channel: parentChatOf(resolvedChat).id,
    ts: data.ts ?? '',
    ...(inThread ? { threadTs } : {}),
    ...(data.team === undefined ? {} : { team: data.team }),
  }
  return {
    id: data.ts ?? '',
    chat: resolvedChat,
    sender: senderOf(data),
    content,
    ...(inThread ? { quote: { id: threadTs } } : {}),
    mentions: collectMentions(bot, content),
    time,
    referrer,
    raw: data,
  }
}

/** The envelope id of one event: global, and the key the host deduplicates on. */
export function eventIdOf(
  envelope: SlackEnvelopeLike,
  event: SlackMessageLike,
): string {
  if (envelope.event_id !== undefined && envelope.event_id !== '') {
    return envelope.event_id
  }
  return `${event.type ?? 'event'}:${event.event_ts ?? event.ts ?? ''}:${event.channel ?? ''}`
}

/**
 * Decode one received event.
 *
 * @param bot - the receiving adapter (its `selfId` marks its own messages, which are dropped because the host stores
 *   them from the `send` event instead).
 * @param envelope - the event envelope of either transport.
 * @returns the session to publish, or undefined for an event this adapter does not carry.
 */
export function decodeEvent(
  bot: SlackBot,
  envelope: SlackEnvelopeLike,
): Session | undefined {
  const event = envelope.event
  if (event?.type === undefined) return undefined
  const id = eventIdOf(envelope, event)

  if (event.type === 'message') {
    // The bot's own message: the host records it from the publication, and a second copy would duplicate the turn.
    if (event.user !== undefined && event.user === bot.selfId) return undefined
    const subtype = event.subtype
    if (
      subtype === undefined ||
      subtype === 'file_share' ||
      subtype === 'thread_broadcast'
    ) {
      const message = decodeMessage(bot, event)
      return bot.session({
        type: 'message',
        id,
        timestamp: message.time,
        message,
        raw: envelope,
      })
    }
    if (subtype === 'message_deleted') {
      const previous = event.previous_message
      const ts = previous?.ts ?? event.deleted_ts ?? ''
      return bot.session({
        type: 'message-deleted',
        id,
        timestamp: timeOf(previous?.ts ?? event.event_ts),
        deleted: { id: ts, chat: chatRefOf(previous ?? event) },
        raw: envelope,
      })
    }
    // `message_changed` has no consumer in this host, and the other subtypes (joins, topic changes, …) carry no chat.
    return undefined
  }

  if (event.type === 'reaction_added' || event.type === 'reaction_removed') {
    const channel = event.item?.channel ?? ''
    const user = event.user
    return bot.session({
      type:
        event.type === 'reaction_added' ? 'reaction-added' : 'reaction-removed',
      id,
      timestamp: timeOf(event.event_ts),
      reaction: {
        message: {
          id: event.item?.ts ?? '',
          chat: { id: channel, type: chatTypeOf(channel, undefined) },
        },
        emoji: event.reaction ?? '',
        ...(user === undefined ? {} : { user: { id: user } }),
      },
      raw: envelope,
    })
  }

  return undefined
}
