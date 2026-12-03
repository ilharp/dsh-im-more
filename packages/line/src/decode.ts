/**
 * Inbound decoding: one LINE webhook event becomes an intake `Session` (`message`), a button interaction, or an
 * unsent-message notification.
 *
 * LINE gives the content away exactly once — there is no API that reads a message back — so the webhook payload, its
 * UTF-16 indices included, is the only source of text, mentions, quotes and media.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ButtonEvent,
  ChatRef,
  InboundMessage,
  Session,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { h, normalize } from '@deepseek-ai/satori-element'
import type { Child } from '@deepseek-ai/satori-element'
import type { LineBot } from './bot.ts'
import type {
  ContentProvider,
  EventMessage,
  EventSource,
  MessageEvent,
  PostbackEvent,
  TextEventMessage,
  WebhookEvent,
} from './types/index.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface LineReferrer {
  /** Platform id of the message this context belongs to; absent on a postback. */
  messageId?: string
  /** Token that quotes this inbound message, when the platform offers one (text, sticker, image, video). */
  quoteToken?: string
  /** One-use, one-minute reply token of the event; the adapter itself always pushes. */
  replyToken?: string
  timestamp: number
  mode: 'active' | 'standby'
}

/** How a chat id names its platform session: the `chat.id` prefix. */
export type LineChatKind = 'user' | 'group' | 'room'

/** A parsed `chat.id`: the platform conversation kind and its id. */
export interface LineChatAddress {
  kind: LineChatKind
  id: string
}

/** The `chat.id` of a source: `user:`, `group:` or `room:` plus the platform id. */
export function chatIdOf(source: EventSource): string {
  switch (source.type) {
    case 'user':
      return `user:${source.userId}`
    case 'group':
      return `group:${source.groupId}`
    case 'room':
      return `room:${source.roomId}`
  }
}

/** The `ChatRef` of a source; a room is a group in the DSH vocabulary. */
export function chatRefOf(source: EventSource): ChatRef {
  const id = chatIdOf(source)
  return { id, type: source.type === 'user' ? 'direct' : 'group' }
}

/**
 * Split a `chat.id` back into the platform conversation.
 *
 * @param chatId - a `chat.id` this adapter wrote, or one a profile configured by hand.
 * @returns the conversation kind and its platform id.
 * @throws PlatformError `invalid` when the id carries no known prefix.
 */
export function parseChatId(chatId: string): LineChatAddress {
  const index = chatId.indexOf(':')
  const kind = index === -1 ? '' : chatId.slice(0, index)
  if (kind !== 'user' && kind !== 'group' && kind !== 'room') {
    throw new PlatformError(
      'invalid',
      `line: chat id "${chatId}" carries no user:/group:/room: prefix`,
      { published: 'no' },
    )
  }
  return { kind, id: chatId.slice(index + 1) }
}

/**
 * The `pushMessage` recipient of a `chat.id`.
 *
 * @param chatId - a `chat.id` this adapter wrote.
 * @returns the `to` value of a push request.
 * @throws PlatformError `invalid` when the id carries no known prefix.
 */
export function chatTargetOf(chatId: string): string {
  return parseChatId(chatId).id
}

/** The sender of a source; LINE omits the user id of an unconverted user, which collapses to `anonymous`. */
function senderOf(source: EventSource): UserRef {
  const id =
    source.type === 'user' ? source.userId : (source.userId ?? 'anonymous')
  return { id }
}

/** A mention's visible name, without the leading `@` the payload carries. */
function mentionName(slice: string): string {
  return slice.startsWith('@') ? slice.slice(1) : slice
}

/** One UTF-16 slice of a text message; LINE indices count UTF-16 code units. */
function sliceOf(text: string, index: number, length: number): string {
  return text.slice(index, index + length)
}

/** One span of a text message the payload names separately from the plain text. */
type TextSpan =
  | {
      kind: 'emoji'
      index: number
      length: number
      emoji: NonNullable<TextEventMessage['emojis']>[number]
    }
  | {
      kind: 'mention'
      index: number
      length: number
      mention: NonNullable<TextEventMessage['mention']>['mentionees'][number]
    }

/** The element nodes of one text message, slicing the body at its emoji and mention spans. */
function textNodes(message: TextEventMessage): Child[] {
  const text = message.text
  const spans: TextSpan[] = [
    ...(message.emojis ?? []).map((emoji): TextSpan => ({
      kind: 'emoji',
      index: emoji.index,
      length: emoji.length,
      emoji,
    })),
    ...(message.mention?.mentionees ?? []).map((mention): TextSpan => ({
      kind: 'mention',
      index: mention.index,
      length: mention.length,
      mention,
    })),
  ]
    .filter(
      (span) =>
        span.index >= 0 &&
        span.length > 0 &&
        span.index + span.length <= text.length,
    )
    .sort((a, b) => a.index - b.index)

  const nodes: Child[] = []
  let cursor = 0
  for (const span of spans) {
    // A span the payload reports inside another one cannot be rendered without repeating text.
    if (span.index < cursor) continue
    if (span.index > cursor) nodes.push(text.slice(cursor, span.index))
    if (span.kind === 'emoji') {
      nodes.push(
        h('emoji', { id: `e:${span.emoji.productId}:${span.emoji.emojiId}` }),
      )
    } else if (span.mention.type === 'all') {
      nodes.push(h('at', { type: 'all' }))
    } else if (span.mention.userId === undefined) {
      // An `at[type=user]` needs the id it addresses; a mention of a user who did not agree to the terms of use names
      // only the visible text, which stays readable as plain text.
      nodes.push(sliceOf(text, span.index, span.length))
    } else {
      nodes.push(
        h('at', {
          type: 'user',
          id: span.mention.userId,
          name: mentionName(sliceOf(text, span.index, span.length)),
        }),
      )
    }
    cursor = span.index + span.length
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

/** The source of an inbound media element: LINE's own content API, or the URL a third party provided. */
function contentSource(
  bot: LineBot,
  messageId: string,
  provider: ContentProvider | ContentProvider<false> | undefined,
): string {
  if (provider?.type === 'external') return provider.originalContentUrl
  return bot.getInternalUrl(`/assets/${encodeURIComponent(messageId)}`)
}

/** The elements of one message of the seven platform types. */
function messageNodes(bot: LineBot, message: EventMessage): Child[] {
  switch (message.type) {
    case 'text':
      return textNodes(message)
    case 'image':
      return [
        h('img', {
          src: contentSource(bot, message.id, message.contentProvider),
        }),
      ]
    case 'video':
      return [
        h('video', {
          src: contentSource(bot, message.id, message.contentProvider),
          ...(message.duration === undefined
            ? {}
            : { duration: message.duration }),
        }),
      ]
    case 'audio':
      return [
        h('audio', {
          src: contentSource(bot, message.id, message.contentProvider),
          duration: message.duration,
        }),
      ]
    case 'file': {
      const size = Number(message.fileSize)
      return [
        h('file', {
          src: bot.getInternalUrl(`/assets/${encodeURIComponent(message.id)}`),
          name: message.fileName,
          ...(Number.isFinite(size) ? { size } : {}),
        }),
      ]
    }
    case 'location': {
      const lines = [
        message.title,
        message.address,
        `${message.latitude}, ${message.longitude}`,
      ].filter((line) => line !== '')
      return [h('p', lines.join('\n'))]
    }
    case 'sticker':
      return [
        h('emoji', {
          id: `s:${message.packageId}:${message.stickerId}`,
        }),
      ]
    default:
      // A message type this snapshot does not know: the caller keeps the payload in a `<raw>` element.
      return []
  }
}

/** Mention flags and mentioned users of one message. */
function mentionsOf(
  bot: LineBot,
  message: EventMessage,
): InboundMessage['mentions'] {
  if (message.type !== 'text') return { self: false, all: false, users: [] }
  const text = message.text
  const mentionees = message.mention?.mentionees ?? []
  const users: UserRef[] = []
  for (const mention of mentionees) {
    if (mention.type !== 'user' || mention.userId === undefined) continue
    users.push({
      id: mention.userId,
      name: mentionName(sliceOf(text, mention.index, mention.length)),
    })
  }
  const all = mentionees.some((mention) => mention.type === 'all')
  // `isSelf` is the platform's own answer to "was the bot mentioned"; an older payload without it falls back to the id.
  const declaresSelf = mentionees.some(
    (mention) => mention.isSelf !== undefined,
  )
  const self =
    mentionees.some((mention) => mention.isSelf === true) ||
    (!declaresSelf &&
      mentionees.some(
        (mention) => mention.type === 'user' && mention.userId === bot.selfId,
      ))
  return { self, all, users }
}

/** The quote token of a message, which only the four quotable types carry. */
function quoteTokenOf(message: EventMessage): string | undefined {
  switch (message.type) {
    case 'text':
    case 'image':
    case 'video':
    case 'sticker':
      return message.quoteToken
    default:
      return undefined
  }
}

/** The quote an inbound message answers, when the platform names it. */
function quoteOf(message: EventMessage): { id: string } | undefined {
  return message.type === 'text' && message.quotedMessageId !== undefined
    ? { id: message.quotedMessageId }
    : undefined
}

/** Decode one message event into the normalized inbound message. */
function decodeMessage(bot: LineBot, event: MessageEvent): InboundMessage {
  const source = event.source
  const message = event.message
  const referrer: LineReferrer = {
    messageId: message.id,
    timestamp: event.timestamp,
    mode: event.mode,
    ...(quoteTokenOf(message) === undefined
      ? {}
      : { quoteToken: quoteTokenOf(message)! }),
    ...(event.replyToken === undefined ? {} : { replyToken: event.replyToken }),
  }
  const nodes = messageNodes(bot, message)
  const content = normalize(
    nodes.length > 0
      ? nodes
      : [h('raw', { platform: 'line', type: 'message', data: message })],
  )
  const quote = quoteOf(message)
  return {
    id: message.id,
    chat: chatRefOf(source),
    sender: senderOf(source),
    content,
    ...(quote === undefined ? {} : { quote }),
    mentions: mentionsOf(bot, message),
    time: event.timestamp,
    referrer,
    raw: event,
  }
}

/** Decode the button context of a postback, which names no platform message of its own. */
function decodePostback(bot: LineBot, event: PostbackEvent): Session {
  const chat = chatRefOf(event.source)
  const referrer: LineReferrer = {
    timestamp: event.timestamp,
    mode: event.mode,
    replyToken: event.replyToken,
  }
  const button: ButtonEvent = {
    id: event.postback.data,
    data: event.postback.data,
    referrer,
    time: event.timestamp,
    bot,
    user: senderOf(event.source),
    chat,
  }
  return bot.session({
    type: 'interaction/button',
    id: event.webhookEventId,
    timestamp: event.timestamp,
    button,
    raw: event,
  })
}

/**
 * Decode one webhook event.
 *
 * Events the DSH contract has no consumer for (follows, joins, member changes, beacons, edits, deliveries …) are
 * dropped with a debug line: the model has no `friend-*`/`guild-*` event to receive them.
 *
 * @param bot - the receiving adapter.
 * @param event - one event of the webhook body.
 * @returns the session to publish, or undefined for an ignored event.
 */
export function decodeEvent(
  bot: LineBot,
  event: WebhookEvent,
): Session | undefined {
  if (event.mode === 'standby') {
    // The channel is handled by a human agent; the platform explicitly says not to send from a standby event.
    bot.ctx.logger.debug(
      'line: skipping standby event %s',
      event.webhookEventId,
    )
    return undefined
  }
  if (event.deliveryContext?.isRedelivery === true) {
    // A redelivery is handled like any other event: skipping it would lose the event whose first delivery failed.
    bot.ctx.logger.debug(
      'line: handling redelivered event %s',
      event.webhookEventId,
    )
  }
  switch (event.type) {
    case 'message': {
      const message = decodeMessage(bot, event)
      return bot.session({
        type: 'message',
        id: message.id,
        timestamp: message.time,
        message,
        raw: event,
      })
    }
    case 'unsend':
      return bot.session({
        type: 'message-deleted',
        id: event.webhookEventId,
        timestamp: event.timestamp,
        deleted: { id: event.unsend.messageId, chat: chatRefOf(event.source) },
        raw: event,
      })
    case 'postback':
      return decodePostback(bot, event)
    default:
      bot.ctx.logger.debug('line: ignoring a %s event', event.type)
      return undefined
  }
}
