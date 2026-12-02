/**
 * Inbound interactions and reactions.
 *
 * A WhatsApp reply button, list pick or template quick reply is not a text message: it answers a message this bot sent
 * (through `context.message_id`), and the host routes it to the callback registered under the id the button carried.
 * A reaction is the platform's only other inbound signal; removing one is an empty emoji.
 */

import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import type { WhatsappBot } from './bot.ts'
import type { WhatsappContext } from './decode.ts'
import type {
  MessageBodyButton,
  MessageBodyInteractive,
  MessageBodyReaction,
} from './types.ts'

/**
 * Decode a reaction into `reaction-added` or `reaction-removed`.
 *
 * The reaction names the message it applies to, the reactor and the emoji; the chat is the reactor's own conversation,
 * which is the only chat a reaction payload can come from.
 *
 * @param bot - the receiving adapter.
 * @param message - the reaction message.
 * @param context - the chat, sender and referrer of the payload.
 * @returns the session to publish.
 */
export function decodeReaction(
  bot: WhatsappBot,
  message: MessageBodyReaction,
  context: WhatsappContext,
): Session {
  return bot.session({
    type: message.reaction.emoji === '' ? 'reaction-removed' : 'reaction-added',
    id: message.id,
    timestamp: context.timestamp,
    reaction: {
      message: { id: message.reaction.message_id, chat: context.chat },
      emoji: message.reaction.emoji,
      user: context.user,
    },
    raw: message,
  })
}

/** The message an interaction answers: the one it quotes, or its own when the payload names no context. */
function answeredMessageId(message: MessageBodyInteractive): string {
  return message.context?.id ?? message.id
}

/**
 * Decode a reply button or a list pick.
 *
 * @param bot - the receiving adapter.
 * @param message - the interactive message.
 * @param context - the chat, sender and referrer of the payload.
 * @returns the `interaction/button` or `interaction/select` session.
 */
export function decodeInteractive(
  bot: WhatsappBot,
  message: MessageBodyInteractive,
  context: WhatsappContext,
): Session {
  const chat = context.chat
  const answer = { id: answeredMessageId(message), chat }
  switch (message.interactive.type) {
    case 'button_reply':
      return bot.session({
        type: 'interaction/button',
        id: message.id,
        timestamp: context.timestamp,
        button: {
          bot,
          id: message.interactive.button_reply.id,
          user: context.user,
          chat,
          message: answer,
          referrer: context.referrer,
          time: context.timestamp,
        },
        raw: message,
      })
    case 'list_reply':
      return bot.session({
        type: 'interaction/select',
        id: message.id,
        timestamp: context.timestamp,
        select: {
          bot,
          id: message.interactive.list_reply.id,
          values: [message.interactive.list_reply.title],
          user: context.user,
          chat,
          message: answer,
          referrer: context.referrer,
          time: context.timestamp,
        },
        raw: message,
      })
  }
}

/**
 * Decode a template quick reply.
 *
 * A template's quick reply carries an optional `payload`; a template written without one leaves the button text as the
 * only identity the reply has.
 *
 * @param bot - the receiving adapter.
 * @param message - the `button` message.
 * @param context - the chat, sender and referrer of the payload.
 * @returns the `interaction/button` session.
 */
export function decodeTemplateButton(
  bot: WhatsappBot,
  message: MessageBodyButton,
  context: WhatsappContext,
): Session {
  return bot.session({
    type: 'interaction/button',
    id: message.id,
    timestamp: context.timestamp,
    button: {
      bot,
      id: message.button.payload ?? message.button.text,
      user: context.user,
      chat: context.chat,
      message: { id: message.context?.id ?? message.id, chat: context.chat },
      referrer: context.referrer,
      time: context.timestamp,
    },
    raw: message,
  })
}
