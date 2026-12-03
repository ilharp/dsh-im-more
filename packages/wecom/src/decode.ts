/**
 * Inbound decoding: one decrypted callback becomes an intake `Session` (`message`) or a button interaction.
 *
 * An application message arrives from exactly one member in exactly one conversation — the member's direct chat with the
 * application — so `chat.type` is always `direct`, `chat.id` is the sender's userid, and there is no mention, thread or
 * quote to decode. The content of a media message is the bot's own `satori:` route, because the callback carries only a
 * `media_id` and the bytes have to be fetched with the application's credentials.
 */

import type {
  ButtonEvent,
  ChatRef,
  InboundMessage,
  Session,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { h, normalize } from '@deepseek-ai/satori-element'
import type { Child } from '@deepseek-ai/satori-element'
import type { WecomBot } from './bot.ts'
import type { XmlFields } from './xml.ts'

/** Adapter-private context of a decoded message, carried through `Target.referrer`. */
export interface WecomReferrer {
  corpId: string
  agentId: string
  userId: string
  msgId: string
}

/** Adapter-private context of a card click, carried through the button's referrer. */
export interface WecomCardReferrer {
  taskId: string
  cardType?: string
  responseCode?: string
  userId: string
  agentId: string
}

/** The chat of a callback sender: the application has only one-to-one conversations. */
export function chatOf(userId: string): ChatRef {
  return { id: userId, type: 'direct' }
}

/** The sender of a callback: the application never learns a display name without another request. */
export function senderOf(userId: string): UserRef {
  return { id: userId, isBot: false }
}

/**
 * The millisecond time of a callback.
 *
 * `CreateTime` is in seconds; a body without a usable value falls back to the receipt time rather than to `NaN`.
 */
function timeOf(fields: XmlFields): number {
  const seconds = Number(fields.CreateTime)
  return Number.isFinite(seconds) ? seconds * 1000 : Date.now()
}

/**
 * The `satori:` source of one inbound media object.
 *
 * @param bot - the receiving adapter.
 * @param mediaId - the platform `MediaId`.
 * @returns the internal URL the host downloads through.
 */
export function mediaSource(bot: WecomBot, mediaId: string): string {
  return bot.getInternalUrl(`/assets/${encodeURIComponent(mediaId)}`)
}

/**
 * The text of one location message.
 *
 * The element vocabulary has no location tag, so the place arrives as a readable line.
 *
 * @param fields - the decrypted message.
 * @returns `[位置] Label (X,Y)`, without the label when the message carries none.
 */
export function locationText(fields: XmlFields): string {
  const label = fields.Label?.trim() ?? ''
  const x = fields.Location_X ?? ''
  const y = fields.Location_Y ?? ''
  return `[位置]${label === '' ? '' : ` ${label}`} (${x},${y})`
}

/** The elements of one message, or undefined for a `MsgType` this adapter does not decode. */
function contentOf(
  bot: WecomBot,
  fields: XmlFields,
  msgType: string,
): Child[] | undefined {
  switch (msgType) {
    case 'text':
      return [fields.Content ?? '']
    case 'image': {
      const mediaId = fields.MediaId ?? ''
      return mediaId === ''
        ? []
        : [h('img', { src: mediaSource(bot, mediaId) })]
    }
    case 'voice': {
      const mediaId = fields.MediaId ?? ''
      return mediaId === ''
        ? []
        : [h('audio', { src: mediaSource(bot, mediaId) })]
    }
    case 'video': {
      const mediaId = fields.MediaId ?? ''
      return mediaId === ''
        ? []
        : [h('video', { src: mediaSource(bot, mediaId) })]
    }
    case 'location':
      return [h('p', locationText(fields))]
    case 'link': {
      const url = fields.Url ?? ''
      if (url === '') return []
      const title = fields.Title?.trim() ?? ''
      const description = fields.Description?.trim() ?? ''
      return [
        h(
          'p',
          h('a', { href: url }, title === '' ? url : title),
          ...(description === '' ? [] : ['\n', description]),
        ),
      ]
    }
    default:
      return undefined
  }
}

/** Decode one `template_card_event` into the button session the callback registry looks up. */
export function decodeTemplateCardEvent(
  bot: WecomBot,
  fields: XmlFields,
): Session {
  const userId = fields.FromUserName ?? ''
  const chat = chatOf(userId)
  const time = timeOf(fields)
  const referrer: WecomCardReferrer = {
    taskId: fields.TaskId ?? '',
    ...(fields.CardType === undefined ? {} : { cardType: fields.CardType }),
    ...(fields.ResponseCode === undefined
      ? {}
      : { responseCode: fields.ResponseCode }),
    userId,
    agentId: bot.config.agentId,
  }
  const button: ButtonEvent = {
    bot,
    id: fields.EventKey ?? '',
    user: senderOf(userId),
    chat,
    referrer,
    // The click has no platform time of its own beyond the envelope, and the platform answers nothing back here.
    time: Date.now(),
  }
  return bot.session({
    type: 'interaction/button',
    // A click carries no `MsgId`, so the dedupe id is composed of the card, the button and the callback time.
    id: `${fields.TaskId ?? ''}:${fields.EventKey ?? ''}:${fields.CreateTime ?? ''}`,
    timestamp: time,
    button,
    raw: fields,
  })
}

/** Decode one event message, or drop it when the contract has no consumer for it. */
function decodeEvent(bot: WecomBot, fields: XmlFields): Session | undefined {
  switch (fields.Event) {
    case 'template_card_event':
      return decodeTemplateCardEvent(bot, fields)
    default:
      // Lifecycle events (`subscribe`, `unsubscribe`, `enter_agent`), menu events, `taskcard_click` and
      // `template_card_menu_event` all arrive here: the IM contract has no "someone opened the application" or "a menu
      // was used" event, and mapping them onto `interaction/button` would produce ids nothing registered.
      bot.ctx.logger.debug(
        'wecom: ignoring a %s event',
        fields.Event ?? '(none)',
      )
      return undefined
  }
}

/**
 * Decode one decrypted callback.
 *
 * @param bot - the receiving adapter.
 * @param fields - the decrypted message fields.
 * @returns the session to publish, or undefined for a message this adapter drops.
 */
export function decodeMessage(
  bot: WecomBot,
  fields: XmlFields,
): Session | undefined {
  const msgType = fields.MsgType ?? ''
  if (msgType === 'event') return decodeEvent(bot, fields)
  const nodes = contentOf(bot, fields, msgType)
  if (nodes === undefined) {
    bot.ctx.logger.debug(
      'wecom: ignoring a message of type %s',
      msgType === '' ? '(none)' : msgType,
    )
    return undefined
  }
  const userId = fields.FromUserName ?? ''
  const msgId = fields.MsgId ?? ''
  const time = timeOf(fields)
  const content = normalize(
    nodes.length > 0
      ? nodes
      : [h('raw', { platform: 'wecom', type: msgType, data: fields })],
  )
  const referrer: WecomReferrer = {
    corpId: bot.config.corpId,
    agentId: bot.config.agentId,
    userId,
    msgId,
  }
  const message: InboundMessage = {
    id: msgId,
    chat: chatOf(userId),
    sender: senderOf(userId),
    content,
    // An application message has no mention mechanism: there is no group and no `@` in a one-to-one conversation.
    mentions: { self: false, all: false, users: [] },
    time,
    referrer,
    raw: fields,
  }
  return bot.session({
    type: 'message',
    id: msgId,
    timestamp: time,
    message,
    raw: fields,
  })
}
