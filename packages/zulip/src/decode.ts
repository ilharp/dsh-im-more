/**
 * Inbound decoding: one Zulip event becomes an intake `Session`, and one message object becomes an `InboundMessage`.
 *
 * The queue is registered with `apply_markdown: false`, so `content` is the author's markdown; {@link decodeTokens}
 * maps it to elements. The event kinds DSH can carry are messages, message deletions (stream messages only: a direct
 * message's deletion event names no chat) and reactions; everything else only advances the queue cursor.
 */

import { h, normalize } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Bot,
  ChatRef,
  Element,
  InboundMessage,
  Session,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Marked } from 'marked'
import type { TokenizerExtension } from 'marked'
import { decodeTokens, splitQuote } from './markdown.ts'
import type { MarkdownDecodeOptions } from './markdown.ts'
import { dmChatId, streamChatId } from './modes/shared.ts'
import type { MessagesEvent } from './types/api.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface ZulipReferrer {
  /** `stream` or `private`, as the message reported it. */
  type: 'stream' | 'private'
  /** Platform id of the message this referrer belongs to. */
  messageId: string
  /** Stream id, for stream messages. */
  streamId?: number
  /** Topic, for stream messages. */
  topic?: string
}

/** One event of the queue, read structurally because this is the wire. */
export interface ZulipEvent {
  [key: string]: unknown
  id?: number
  type?: string
  /** Message flags of a `message` event. */
  flags?: readonly string[]
  message?: MessagesEvent
  op?: string
  message_id?: number
  message_ids?: readonly number[]
  message_type?: string
  stream_id?: number
  topic?: string
  user_id?: number
  emoji_name?: string
}

/** Inline mention of the bot's own id, as the outbound encoder writes it. */
function contentMentionsSelf(selfId: string, content: string): boolean {
  if (selfId === '') return false
  return new RegExp(`@_?\\*\\*[^|]+\\|${selfId}\\*\\*`).test(content)
}

/** A `@**Name|id**` token: the id is already there, so no users read is needed. */
const atExtension: TokenizerExtension = {
  name: 'zulip.at',
  level: 'inline',
  start(src) {
    return /@_?\*\*/.exec(src)?.index
  },
  tokenizer(src) {
    const withId = /^@_?\*\*(.+?)\|(\d+)\*\*/.exec(src)
    if (withId !== null) {
      return {
        type: 'zulip.at',
        raw: withId[0],
        name: withId[1],
        id: withId[2],
      }
    }
    const bare = /^@\*\*(.+?)\*\*/.exec(src)
    if (bare !== null) return { type: 'zulip.at', raw: bare[0], name: bare[1] }
    return undefined
  },
}

/** A `@*group*` or `@_*group*` role mention. */
const atRoleExtension: TokenizerExtension = {
  name: 'zulip.at.role',
  level: 'inline',
  start(src) {
    return /@_?\*(?!\*)/.exec(src)?.index
  },
  tokenizer(src) {
    const match = /^@_?\*(?!\*)(.+?)\*/.exec(src)
    if (match === null) return undefined
    return { type: 'zulip.at.role', raw: match[0], name: match[1] }
  },
}

/** A `#**stream**` or `#**stream>topic**` channel reference. */
const sharpExtension: TokenizerExtension = {
  name: 'zulip.sharp',
  level: 'inline',
  start(src) {
    return /#\*\*/.exec(src)?.index
  },
  tokenizer(src) {
    const match = /^#\*\*(.+?)\*\*/.exec(src)
    if (match === null) return undefined
    const raw = match[1]!
    const split = raw.indexOf('>')
    const stream = split < 0 ? raw : raw.slice(0, split)
    const topic = split < 0 ? undefined : raw.slice(split + 1)
    return {
      type: 'zulip.sharp',
      raw: match[0],
      stream,
      ...(topic === undefined ? {} : { topic }),
    }
  },
}

/** Zulip's native spoiler syntax. */
const spoilerExtension: TokenizerExtension = {
  name: 'zulip.spoiler',
  level: 'inline',
  start(src) {
    return /\|\|/.exec(src)?.index
  },
  tokenizer(src) {
    const match = /^\|\|(.+?)\|\|/.exec(src)
    if (match === null) return undefined
    return {
      type: 'zulip.spoiler',
      raw: match[0],
      tokens: this.lexer.inlineTokens(match[1]!),
    }
  },
  childTokens: ['tokens'],
}

/** The lexer of this adapter; a private instance, so the extensions do not leak into another package's marked. */
const MARKDOWN = new Marked({
  extensions: [atExtension, atRoleExtension, sharpExtension, spoilerExtension],
})

/**
 * The `path_id` of a `/user_uploads/…` source: everything after that prefix, or undefined for another URL.
 *
 * @param src - a link or image source from a message.
 * @returns the upload path id, when the source names an upload.
 */
export function uploadPathId(src: string): string | undefined {
  let pathname: string
  try {
    pathname = new URL(src, 'http://zulip.invalid').pathname
  } catch (error) {
    // Not a URL at all: it cannot name an upload.
    error
    return undefined
  }
  if (!pathname.startsWith('/user_uploads/')) return undefined
  const pathId = pathname.slice('/user_uploads/'.length)
  return pathId === '' ? undefined : pathId
}

/**
 * The `satori:` source that serves one upload through the bot's own route.
 *
 * @param bot - the receiving bot, whose route fetches the bytes with the bot's credentials.
 * @param src - the `/user_uploads/…` source.
 * @returns the internal source, or undefined when the source is not an upload.
 */
export function internalMediaSource(bot: Bot, src: string): string | undefined {
  const pathId = uploadPathId(src)
  return pathId === undefined
    ? undefined
    : bot.getInternalUrl('/media', { path: pathId })
}

/** The stream name of a message, when the server reported it as a plain string. */
function streamNameOf(data: MessagesEvent): string {
  return typeof data.display_recipient === 'string'
    ? data.display_recipient
    : ''
}

/** The recipients of a direct message, in the order the server listed them. */
function recipientIdsOf(data: MessagesEvent): number[] {
  if (!Array.isArray(data.display_recipient)) return []
  const ids: number[] = []
  for (const recipient of data.display_recipient) {
    if (recipient.id !== undefined) ids.push(recipient.id)
  }
  return ids
}

/**
 * The chat one message belongs to.
 *
 * A stream message's chat is `stream:<stream_id>/<topic>`; a direct message's is `dm:<recipient ids>` with the bot's
 * own id removed and the rest sorted, so a group conversation is one conversation for every participant.
 *
 * @param bot - the receiving bot (its own id is dropped from direct recipients).
 * @param data - the message.
 * @returns the chat.
 */
export function chatOf(bot: Bot, data: MessagesEvent): ChatRef {
  if (data.type === 'private') {
    const ids = recipientIdsOf(data).filter((id) => String(id) !== bot.selfId)
    if (
      ids.length === 0 &&
      data.sender_id !== undefined &&
      String(data.sender_id) !== bot.selfId
    ) {
      ids.push(data.sender_id)
    }
    return { id: dmChatId(ids), type: 'direct' }
  }
  const streamId = data.stream_id ?? 0
  const topic = data.subject ?? ''
  const streamName = streamNameOf(data)
  return {
    id: streamChatId(streamId, topic),
    type: 'topic',
    ...(streamName === ''
      ? {}
      : { name: topic === '' ? streamName : `${streamName} > ${topic}` }),
  }
}

/** A bounded description of a message that decoded to no content, so `<raw>` stays small. */
function rawPreview(data: MessagesEvent): Record<string, unknown> {
  const preview: Record<string, unknown> = {}
  for (const key of [
    'id',
    'type',
    'stream_id',
    'subject',
    'sender_id',
  ] as const) {
    const value = data[key]
    if (typeof value === 'string' || typeof value === 'number')
      preview[key] = value
  }
  return preview
}

/** The people the decoded content mentions, plus the flags-derived self/all answers. */
function mentionsOf(
  bot: Bot,
  content: Element<'message'>,
  contentText: string,
  flags: readonly string[] | undefined,
): InboundMessage['mentions'] {
  const users: UserRef[] = []
  const seen = new Set<string>()
  let mentionedInContent = false
  const walk = (element: Element): void => {
    if (element.type === 'at' && element.attrs.type === 'user') {
      const id = element.attrs.id
      if (id !== undefined) {
        if (id === bot.selfId) mentionedInContent = true
        if (!seen.has(id)) {
          seen.add(id)
          users.push({
            id,
            ...(element.attrs.name === undefined
              ? {}
              : { name: element.attrs.name }),
          })
        }
      }
    }
    for (const child of element.children) walk(child)
  }
  walk(content)
  const set = new Set(flags ?? [])
  const all =
    set.has('stream_wildcard_mentioned') || set.has('wildcard_mentioned')
  const flaggedSelf =
    all || set.has('mentioned') || set.has('topic_wildcard_mentioned')
  return {
    self:
      flaggedSelf ||
      mentionedInContent ||
      contentMentionsSelf(bot.selfId, contentText),
    all,
    users,
  }
}

/** A lazily loaded `full_name` → user id table, for bare `@**Name**` mentions. */
function userDirectory(
  bot: Bot,
): (name: string) => Promise<string | undefined> {
  let table: Promise<Map<string, string>> | undefined
  const load = (): Promise<Map<string, string>> => {
    table ??= (async () => {
      const map = new Map<string, string>()
      try {
        const answer = await bot.internal.getUsers({ client_gravatar: true })
        for (const user of answer.members ?? []) {
          if (user.full_name === undefined || user.user_id === undefined)
            continue
          map.set(user.full_name, String(user.user_id))
        }
      } catch (error) {
        // A users read that fails must not lose the message: the mention stays as the literal the author wrote.
        bot.ctx.logger.warn(
          'zulip: could not resolve mention names: %s',
          error instanceof Error ? error.message : String(error),
        )
      }
      return map
    })()
    return table
  }
  return async (name) => (await load()).get(name)
}

/**
 * Decode one message object into an inbound message.
 *
 * @param bot - the receiving adapter.
 * @param data - a message event or a `GET /messages/{id}` answer.
 * @param flags - the message flags of the event, when it carried any.
 * @param chat - the chat to report, when the caller already knows it (`getMessage` uses the requested one).
 * @returns the decoded message, whose `content` is never empty.
 */
export async function decodeMessage(
  bot: Bot,
  data: MessagesEvent,
  flags?: readonly string[],
  chat?: ChatRef,
): Promise<InboundMessage> {
  const contentText = data.content ?? ''
  const quote = splitQuote(contentText)
  const lookup = userDirectory(bot)
  const options: MarkdownDecodeOptions = {
    mediaSrc: (src) => internalMediaSource(bot, src),
    userIdOf: lookup,
  }
  const nodes = await decodeTokens(MARKDOWN.lexer(quote.body), options)
  const content = normalize(
    nodes.length > 0
      ? nodes
      : [
          h(
            'raw',
            {
              platform: 'zulip',
              type: data.type ?? 'message',
              data: rawPreview(data),
            },
            h.text(''),
          ),
        ],
  )
  const resolvedChat = chat ?? chatOf(bot, data)
  const time = (data.timestamp ?? Math.floor(Date.now() / 1000)) * 1000
  const referrer: ZulipReferrer = {
    type: data.type === 'private' ? 'private' : 'stream',
    messageId: String(data.id ?? ''),
    ...(data.stream_id === undefined ? {} : { streamId: data.stream_id }),
    ...(data.subject === undefined ? {} : { topic: data.subject }),
  }
  return {
    id: String(data.id ?? ''),
    chat: resolvedChat,
    sender: {
      id: String(data.sender_id ?? ''),
      ...(data.sender_full_name === undefined
        ? {}
        : { name: data.sender_full_name }),
      isBot: false,
    },
    content,
    ...(quote.quoteId === undefined ? {} : { quote: { id: quote.quoteId } }),
    mentions: mentionsOf(bot, content, contentText, flags),
    time,
    referrer,
    raw: data,
  }
}

/**
 * Decode one received event.
 *
 * @param bot - the receiving adapter.
 * @param event - one `events[]` entry of `GET /events`.
 * @returns the session to publish, or undefined for an event this adapter does not carry.
 */
export async function decodeEvent(
  bot: Bot,
  event: ZulipEvent,
): Promise<Session | undefined> {
  switch (event.type) {
    case 'message': {
      if (event.message === undefined) return undefined
      const message = await decodeMessage(bot, event.message, event.flags)
      return bot.session({
        type: 'message',
        id: message.id,
        timestamp: message.time,
        message,
        raw: event,
      })
    }
    case 'reaction': {
      const messageId = event.message_id
      if (messageId === undefined) return undefined
      if (event.op !== 'add' && event.op !== 'remove') return undefined
      return bot.session({
        type: event.op === 'add' ? 'reaction-added' : 'reaction-removed',
        id: String(event.id ?? messageId),
        timestamp: Date.now(),
        reaction: {
          // A reaction event names only the message id, so the chat stays unknown.
          message: { id: String(messageId) },
          emoji: event.emoji_name ?? '',
          ...(event.user_id === undefined
            ? {}
            : { user: { id: String(event.user_id) } }),
        },
        raw: event,
      })
    }
    case 'delete_message': {
      if (event.message_type !== 'stream') {
        // A direct message's deletion event carries no stream or topic, so it cannot name a chat.
        bot.ctx.logger.debug('zulip: ignored the deletion of a direct message')
        return undefined
      }
      const messageId = event.message_id ?? event.message_ids?.[0]
      if (messageId === undefined) return undefined
      return bot.session({
        type: 'message-deleted',
        id: String(event.id ?? messageId),
        timestamp: Date.now(),
        deleted: {
          id: String(messageId),
          chat: {
            id: streamChatId(event.stream_id ?? 0, event.topic ?? ''),
            type: 'topic',
          },
        },
        raw: event,
      })
    }
    case 'heartbeat':
      return undefined
    case 'update_message':
      // No DSH consumer exists for an edited message; its topic change only affects later messages.
      bot.ctx.logger.debug('zulip: ignored an update_message event')
      return undefined
    default:
      bot.ctx.logger.debug('zulip: ignored %s event', event.type ?? 'unknown')
      return undefined
  }
}
