/**
 * Inbound decoding: one bot-message callback body becomes an intake `Session`.
 *
 * DingTalk pushes six `msgtype`s to a robot (`text`, `richText`, `picture`, `file`, `audio`, `video`); all become one
 * message event. Media elements name the bot's own `satori:` route rather than the platform's signed download URL, so a
 * message read after the URL expired still resolves (the route exchanges the `downloadCode` per read).
 */

import { h, normalize } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  Element,
  InboundMessage,
  Session,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { DingtalkBot } from './bot.ts'
import { mediaSource } from './media.ts'
import type { Message } from './types/index.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface DingtalkReferrer {
  /** `conversationId` (`openConversationId` of the group send endpoint). */
  conversationId: string
  /** `1` single chat, `2` group chat. */
  conversationType: string
  /** Id of the message that carried this context. */
  msgId: string
  /** Encrypted id of the robot in this conversation. */
  chatbotUserId: string
  /** Temporary reply address of the conversation; kept for a future passive-reply path. */
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
}

/** The `errorCode` of a delivery failure body, which carries no message content. */
function errorCodeOf(body: object): unknown {
  return 'errorCode' in body ? body.errorCode : undefined
}

/** The `errorMessage` of a delivery failure body. */
function errorMessageOf(body: object): unknown {
  return 'errorMessage' in body ? body.errorMessage : undefined
}

/**
 * Chat of one callback.
 *
 * A group message names its open conversation; a single chat has no conversation id on the send side, so the chat is
 * the staff id the single-chat send endpoint addresses.
 *
 * @param body - the callback body.
 * @param senderId - resolved sender id.
 * @returns the chat reference.
 */
function chatOf(body: Message, senderId: string): ChatRef {
  if (body.conversationType === '1') return { id: senderId, type: 'direct' }
  return {
    id: body.conversationId,
    type: 'group',
    ...(body.conversationTitle === undefined
      ? {}
      : { name: body.conversationTitle }),
  }
}

/** The sender of one callback: `senderStaffId` exists only for an internal chat of a published robot. */
function senderOf(body: Message): UserRef {
  return {
    id: body.senderStaffId || body.senderId,
    ...(body.senderNick ? { name: body.senderNick } : {}),
    isBot: false,
    role: body.isAdmin === true ? 'admin' : 'member',
  }
}

/** Mentions of one callback: a group message reaches a robot only when it mentions it. */
function mentionsOf(body: Message, chat: ChatRef): InboundMessage['mentions'] {
  const users: UserRef[] = []
  for (const at of body.atUsers ?? []) {
    const id = at.staffId || at.dingtalkId
    if (id) users.push({ id })
  }
  // The platform pushes a group message only when the robot is mentioned, and a single chat never needs a mention.
  return { self: chat.type === 'group', all: false, users }
}

/** The `createAt` timestamp, which the platform sends as a string in the documented sample and as a number in practice. */
function timeOf(body: Message): number {
  const time = Number(body.createAt)
  return Number.isFinite(time) ? time : Date.now()
}

/**
 * One media element of a message, with the source the host reads it through.
 *
 * @param bot - the receiving adapter.
 * @param body - the callback body the element comes from.
 * @param code - the platform `downloadCode` of this media item.
 * @param index - position of the media element in the message content.
 * @returns the element; its `src` carries the code, so the host can resolve it without adapter state.
 */
function mediaElement(
  bot: DingtalkBot,
  body: Message,
  code: string,
  index: number,
): Element {
  const src = mediaSource(bot, body.msgId, index, code)
  switch (body.msgtype) {
    case 'picture':
      return h('img', { src })
    case 'file':
      return h('file', {
        src,
        ...(body.content.fileName ? { name: body.content.fileName } : {}),
      })
    case 'audio':
      return h('audio', {
        src,
        ...(body.content.duration === undefined
          ? {}
          : { duration: body.content.duration }),
      })
    case 'video':
      return h('video', {
        src,
        ...(body.content.duration === undefined
          ? {}
          : { duration: body.content.duration }),
      })
    default:
      return h('img', { src })
  }
}

/** The content tree of one callback, never empty. */
function decodeContent(bot: DingtalkBot, body: Message): Element<'message'> {
  const nodes: Element[] = []
  let index = 0
  switch (body.msgtype) {
    case 'text':
      nodes.push(h.text(body.text.content))
      break
    case 'richText': {
      for (const item of body.content.richText) {
        // A rich-text item is either a text run or a picture; the picture may arrive under either field name.
        if (item.text) {
          nodes.push(h.text(item.text))
          continue
        }
        const code = item.downloadCode || item.pictureDownloadCode
        if (!code) continue
        nodes.push(mediaElement(bot, body, code, index))
        index += 1
      }
      break
    }
    case 'picture':
    case 'file':
    case 'audio':
    case 'video': {
      if (body.content.downloadCode) {
        nodes.push(mediaElement(bot, body, body.content.downloadCode, 0))
      }
      // A voice message carries the platform's own transcription; dropping it would lose the message's content.
      if (body.msgtype === 'audio' && body.content.recognition) {
        nodes.push(h.text(body.content.recognition))
      }
      break
    }
    default:
      // An `msgtype` beyond the six is not decoded; `<raw>` keeps the body for diagnostics.
      break
  }
  if (nodes.length === 0) {
    nodes.push(
      h(
        'raw',
        { platform: 'dingtalk', type: body.msgtype, data: body },
        h.text(''),
      ),
    )
  }
  return normalize(nodes)
}

/**
 * Decode one delivered callback body.
 *
 * A quota or delivery failure carries no message content (`errorCode: 20001` after the monthly allowance is spent), so
 * it is logged instead of being decoded into an empty message.
 *
 * @param bot - the receiving adapter (its routes and identity are used by the decoded elements).
 * @param body - the callback body of either transport.
 * @returns the session to publish, or undefined for a body this adapter does not turn into a message.
 */
export function decodeMessage(
  bot: DingtalkBot,
  body: Message,
): Session | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const errorCode = errorCodeOf(body)
  if (errorCode !== undefined) {
    bot.ctx.logger.error(
      'dingtalk quota or delivery error: %s %s',
      String(errorCode),
      String(errorMessageOf(body) ?? ''),
    )
    return undefined
  }
  const sender = senderOf(body)
  const chat = chatOf(body, sender.id)
  const content = decodeContent(bot, body)
  if (body.robotCode && body.robotCode !== bot.config.appkey) {
    // An authorized third-party application has a robot code of its own; v1 supports internal applications only.
    bot.ctx.logger.warn(
      'dingtalk: the callback names robotCode %s, which differs from the configured appkey',
      body.robotCode,
    )
  }
  const referrer: DingtalkReferrer = {
    conversationId: body.conversationId,
    conversationType: body.conversationType,
    msgId: body.msgId,
    chatbotUserId: body.chatbotUserId,
    ...(body.sessionWebhook ? { sessionWebhook: body.sessionWebhook } : {}),
    ...(body.sessionWebhookExpiredTime
      ? { sessionWebhookExpiredTime: body.sessionWebhookExpiredTime }
      : {}),
  }
  const message: InboundMessage = {
    id: body.msgId,
    chat,
    sender,
    content,
    mentions: mentionsOf(body, chat),
    time: timeOf(body),
    referrer,
    raw: body,
  }
  return bot.session({
    type: 'message',
    id: body.msgId,
    timestamp: message.time,
    message,
    referrer,
    raw: body,
  })
}
