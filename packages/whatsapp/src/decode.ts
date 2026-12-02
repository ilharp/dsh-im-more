/**
 * Inbound decoding: one change of a webhook delivery becomes zero or more intake `Session`s.
 *
 * The Cloud API pushes everything at once — several entries, each with several changes, each with several messages —
 * and there is no API that reads a message back, so this payload is the only copy of the content. Every message is
 * decoded; a chat is always the sender's own `wa_id`, because this adapter supports no group.
 */

import type {
  ChatRef,
  InboundMessage,
  Session,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { h, normalize } from '@deepseek-ai/satori-element'
import type { Child } from '@deepseek-ai/satori-element'
import type { WhatsappBot } from './bot.ts'
import {
  decodeInteractive,
  decodeReaction,
  decodeTemplateButton,
} from './interactive.ts'
import type {
  Change,
  MessageBody,
  MessageBodyBase,
  MessageBodyMedia,
  ReceivedMedia,
  StatusBody,
} from './types.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface WhatsappReferrer {
  /** The peer's `wa_id`: the `chat.id` and the `to` of every send. */
  waId: string
  /** The `wamid` of the inbound message. */
  messageId: string
  /** The business number's Graph id; the `{phoneNumberId}` of every send. */
  phoneNumberId: string
  timestamp: number
}

/** What an interaction or reaction session needs from the payload it came from. */
export interface WhatsappContext {
  chat: ChatRef
  user: UserRef
  referrer: WhatsappReferrer
  timestamp: number
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The direct chat of one sender; a Cloud API conversation has exactly one peer. */
export function chatRefOf(message: MessageBodyBase): ChatRef {
  return { id: message.from, type: 'direct' }
}

/**
 * The sender of one message.
 *
 * The payload names the sender's display name in `contacts`, keyed by `wa_id` — a batch can carry several senders, so
 * the entry is matched instead of taken from the first position.
 * @param message - the message being decoded.
 * @param contacts - the `contacts` array of the same change.
 * @returns the sender reference, named when the payload names it.
 */
export function senderOf(
  message: MessageBodyBase,
  contacts: Change['value']['contacts'],
): UserRef {
  const name = contacts?.find((contact) => contact.wa_id === message.from)
    ?.profile.name
  return {
    id: message.from,
    ...(name === undefined ? {} : { name }),
    isBot: false,
  }
}

/** The platform timestamp of a message: Meta sends seconds as a string. */
export function timeOf(message: MessageBodyBase): number {
  const seconds = Number.parseInt(message.timestamp, 10)
  return Number.isFinite(seconds) ? seconds * 1_000 : Date.now()
}

/** The adapter context an interaction or reaction session is built from. */
export function contextOf(
  bot: WhatsappBot,
  message: MessageBodyBase,
  contacts: Change['value']['contacts'],
): WhatsappContext {
  return {
    chat: chatRefOf(message),
    user: senderOf(message, contacts),
    referrer: {
      waId: message.from,
      messageId: message.id,
      phoneNumberId: bot.config.phoneNumberId,
      timestamp: timeOf(message),
    },
    timestamp: timeOf(message),
  }
}

/** The `satori:` address of one received media object. */
function mediaSource(bot: WhatsappBot, media: ReceivedMedia): string {
  return bot.getInternalUrl(`/assets/${encodeURIComponent(media.id)}`)
}

/** The caption that precedes a media element, when the sender typed one. */
function captionOf(media: ReceivedMedia): Child[] {
  return media.caption === undefined || media.caption === ''
    ? []
    : [media.caption]
}

/** The elements of one media message: its caption, then the media itself. */
function mediaNodes(bot: WhatsappBot, message: MessageBodyMedia): Child[] {
  const media = message[message.type]
  if (media === undefined) return []
  const src = mediaSource(bot, media)
  const name = media.filename === undefined ? {} : { name: media.filename }
  switch (message.type) {
    case 'image':
      return [...captionOf(media), h('img', { src })]
    case 'audio':
      // A voice note is an audio message recorded in the app; the vocabulary has no separate element for it.
      return [...captionOf(media), h('audio', { src, ...name })]
    case 'video':
      return [...captionOf(media), h('video', { src, ...name })]
    case 'document':
      return [...captionOf(media), h('file', { src, ...name })]
  }
}

/**
 * The elements of one message of a type that carries content.
 *
 * @param bot - the receiving adapter.
 * @param message - the decoded message.
 * @returns its elements, possibly empty for a shape this snapshot does not carry.
 */
function contentNodes(bot: WhatsappBot, message: MessageBody): Child[] {
  switch (message.type) {
    case 'text':
      return message.text.body === '' ? [] : [message.text.body]
    case 'image':
    case 'audio':
    case 'video':
    case 'document':
      return mediaNodes(bot, message)
    case 'sticker':
      return message.sticker === undefined
        ? []
        : [h('img', { src: mediaSource(bot, message.sticker), alt: '[贴纸]' })]
    case 'location':
      // The vocabulary has no location element; the coordinates are what a reader needs from one.
      return [`📍 ${message.location.latitude}, ${message.location.longitude}`]
    case 'contacts': {
      const names = message.contacts.map(
        (contact) => contact.name.formatted_name,
      )
      const summary =
        names.length === 0 ? '联系人' : `联系人：${names.join('、')}`
      return [
        summary,
        h('raw', {
          platform: 'whatsapp',
          type: 'contacts',
          data: message.contacts,
        }),
      ]
    }
    case 'system':
      return message.system.body === '' ? [] : [message.system.body]
    default:
      return []
  }
}

/**
 * The content tree of one message, never empty.
 * @param bot - the receiving adapter.
 * @param message - the decoded message.
 * @returns the normalized `<message>` root.
 */
function contentOf(
  bot: WhatsappBot,
  message: MessageBody,
): InboundMessage['content'] {
  const nodes = contentNodes(bot, message)
  if (nodes.length > 0) return normalize(h('message', nodes))
  // A type this snapshot does not model still reaches the model as its payload rather than disappearing.
  return normalize(
    h(
      'message',
      h('raw', { platform: 'whatsapp', type: message.type, data: message }),
    ),
  )
}

/** The quote an inbound message answers, when the payload names one. */
function quoteOf(message: MessageBodyBase): InboundMessage['quote'] {
  if (message.context === undefined) return undefined
  return { id: message.context.id, sender: { id: message.context.from } }
}

/**
 * Decode one ordinary message into a `message` session.
 *
 * @param bot - the receiving adapter.
 * @param message - the decoded message.
 * @param contacts - the `contacts` array of the same change.
 * @returns the session to publish.
 */
function messageSession(
  bot: WhatsappBot,
  message: MessageBody,
  contacts: Change['value']['contacts'],
): Session {
  const context = contextOf(bot, message, contacts)
  const quote = quoteOf(message)
  const inbound: InboundMessage = {
    id: message.id,
    chat: context.chat,
    sender: context.user,
    content: contentOf(bot, message),
    ...(quote === undefined ? {} : { quote }),
    // A 1:1 WhatsApp conversation has no mention syntax and the platform names no mentioned user.
    mentions: { self: false, all: false, users: [] },
    time: context.timestamp,
    referrer: context.referrer,
    raw: message,
  }
  return bot.session({
    type: 'message',
    id: message.id,
    timestamp: context.timestamp,
    message: inbound,
    raw: message,
  })
}

/** Log one delivery receipt; the platform's own view of an outbound message has no DSH event. */
function logStatus(bot: WhatsappBot, status: StatusBody): void {
  if (status.status !== 'failed') {
    bot.ctx.logger.debug('whatsapp: message %s is %s', status.id, status.status)
    return
  }
  // A failed delivery is where a closed 24-hour window, a rejected template and a refused recipient first appear.
  const errors = status.errors ?? []
  bot.ctx.logger.warn(
    'whatsapp: delivery of %s to %s failed: %s',
    status.id,
    status.recipient_id,
    errors.length === 0
      ? 'no error detail'
      : errors
          .map((error) =>
            [String(error.code), error.title, error.error_data?.details]
              .filter(
                (part): part is string => part !== undefined && part !== '',
              )
              .join(' '),
          )
          .join('; '),
  )
}

/**
 * Decode every message of one change.
 *
 * A non-`messages` change family is dropped with a debug line: the IM host has no consumer for account, template or
 * quality updates. Delivery receipts never reach the message store.
 *
 * @param bot - the receiving adapter.
 * @param change - one change of one entry.
 * @returns the sessions to publish, in payload order.
 */
export function decodeChange(bot: WhatsappBot, change: Change): Session[] {
  if (change.field !== 'messages') {
    bot.ctx.logger.debug('whatsapp: ignoring a %s change', change.field)
    return []
  }
  for (const status of change.value.statuses ?? []) logStatus(bot, status)
  for (const error of change.value.errors ?? []) {
    bot.ctx.logger.warn(
      'whatsapp: the webhook reported an error: %s',
      messageOf(error),
    )
  }
  const sessions: Session[] = []
  for (const message of change.value.messages ?? []) {
    const session = decodeMessage(bot, message, change.value.contacts)
    if (session !== undefined) sessions.push(session)
  }
  return sessions
}

/**
 * Decode one message of the payload.
 *
 * @param bot - the receiving adapter.
 * @param message - one `messages` entry.
 * @param contacts - the `contacts` array of the same change.
 * @returns the session to publish, or undefined for a message this adapter drops.
 */
export function decodeMessage(
  bot: WhatsappBot,
  message: MessageBody,
  contacts: Change['value']['contacts'],
): Session | undefined {
  if (message.group_id !== undefined) {
    // A group message names the member who wrote it, not the conversation; treating it as a direct chat would make
    // the bot answer that member privately. v1 supports no group, so the message is dropped without a trace.
    return undefined
  }
  switch (message.type) {
    case 'reaction':
      return decodeReaction(bot, message, contextOf(bot, message, contacts))
    case 'interactive':
      return decodeInteractive(bot, message, contextOf(bot, message, contacts))
    case 'button':
      return decodeTemplateButton(
        bot,
        message,
        contextOf(bot, message, contacts),
      )
    default:
      return messageSession(bot, message, contacts)
  }
}
