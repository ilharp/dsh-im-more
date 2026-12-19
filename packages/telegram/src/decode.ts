/**
 * Inbound decoding: one Telegram update becomes either an intake `Session`
 * (`message`) or a button interaction session.
 *
 * Text runs through `entities` into the element vocabulary (bold, italic,
 * links, mentions, code, spoilers, quotes), media becomes resource elements
 * whose `src` is the bot's `satori:` file route, and everything the vocabulary
 * cannot express degrades to readable text. Only `message` and `callback_query`
 * updates are decoded; other update families are ignored.
 */

import {
  createThreadChat,
  type ChatRef,
  type InboundMessage,
  type Session,
  type UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { h, normalize, type Child } from '@deepseek-ai/satori-element'
import type { TelegramBot } from './bot.ts'
import type {
  Chat,
  Message,
  MessageEntity,
  Update,
  User,
} from './types/index.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface TelegramReferrer {
  chatId: string
  messageId: string
  date: number
}

/** Callback context carried on a button interaction. */
export interface TelegramCallbackReferrer extends TelegramReferrer {
  callbackQueryId: string
}

/** Display name of a Telegram user. */
function userName(user: User): string {
  const name = [user.first_name, user.last_name]
    .filter((part) => part !== undefined && part !== '')
    .join(' ')
  return name !== '' ? name : (user.username ?? String(user.id!))
}

/** Platform user reference. */
function userRef(user: User): UserRef {
  return {
    id: String(user.id!),
    name: userName(user),
    isBot: user.is_bot!,
  }
}

/** Chat reference; a private chat is `direct` and everything else is `group`. */
function chatRef(chat: Chat): ChatRef {
  const name =
    chat.title ??
    [chat.first_name, chat.last_name]
      .filter((part) => part !== undefined)
      .join(' ')
  if (chat.type === 'private') {
    return {
      id: String(chat.id!),
      type: 'direct',
      ...(name === '' ? {} : { name }),
    }
  }
  return {
    id: String(chat.id!),
    type: 'group',
    ...(name === '' ? {} : { name }),
  }
}

/**
 * Chat reference of one message: a forum topic under a group (always its own
 * thread chat) or a direct-message topic under a private chat (only in
 * `thread` mode).
 * @param bot - the receiving adapter.
 * @param chat - the platform chat.
 * @param message - the message carrying the topic fields.
 * @returns the chat the message belongs to.
 */
function messageChat(bot: TelegramBot, chat: Chat, message: Message): ChatRef {
  const base = chatRef(chat)
  const threadId = message.message_thread_id
  if (message.is_topic_message !== true || threadId === undefined) return base
  if (base.type === 'direct' && bot.config.threadScope !== 'thread') return base
  return createThreadChat(base, String(threadId))
}

interface TextInput {
  text: string
  entities?: MessageEntity[] | undefined
}

/** Whether an entity type is one the vocabulary renders. */
function entityTag(type: MessageEntity['type']): string | undefined {
  switch (type) {
    case 'bold':
      return 'b'
    case 'italic':
      return 'i'
    case 'underline':
      return 'u'
    case 'strikethrough':
      return 's'
    case 'spoiler':
      return 'spoiler'
    case 'blockquote':
    case 'expandable_blockquote':
      return 'blockquote'
    case 'code':
      return 'code'
    case 'pre':
      return 'pre'
    default:
      return undefined
  }
}

/** Render a text range with its nested entities. */
function renderRange(
  input: TextInput,
  entities: readonly MessageEntity[],
  from: number,
  to: number,
): Child[] {
  const nodes: Child[] = []
  let cursor = from
  for (const entity of entities) {
    const start = entity.offset!
    const end = start + entity.length!
    if (start < cursor || end > to) continue
    if (start > cursor) nodes.push(input.text.slice(cursor, start))
    const inner = renderRange(
      input,
      entities.filter((other) => other !== entity),
      start,
      end,
    )
    const tag = entityTag(entity.type)
    if (tag !== undefined) {
      switch (tag) {
        case 'b':
          nodes.push(h('b', {}, ...inner))
          break
        case 'i':
          nodes.push(h('i', {}, ...inner))
          break
        case 'u':
          nodes.push(h('u', {}, ...inner))
          break
        case 's':
          nodes.push(h('s', {}, ...inner))
          break
        case 'spoiler':
          nodes.push(h('spoiler', {}, ...inner))
          break
        case 'blockquote':
          nodes.push(h('blockquote', {}, ...inner))
          break
        case 'code':
          nodes.push(h('code', {}, ...inner))
          break
        case 'pre':
          nodes.push(
            h(
              'pre',
              entity.language === undefined ? {} : { lang: entity.language },
              ...inner,
            ),
          )
          break
      }
    } else if (entity.type === 'text_link' && entity.url !== undefined) {
      nodes.push(h('a', { href: entity.url }, ...inner))
    } else if (entity.type === 'text_mention' && entity.user !== undefined) {
      nodes.push(
        h('at', {
          type: 'user',
          id: String(entity.user.id!),
          name: userName(entity.user),
        }),
      )
    } else {
      nodes.push(...inner)
    }
    cursor = end
  }
  if (cursor < to) nodes.push(input.text.slice(cursor, to))
  return nodes
}

/** Element tree of one text body. */
function textNodes(input: TextInput): Child[] {
  if (input.text === '') return []
  const entities = [...(input.entities ?? [])]
    .filter(
      (entity) =>
        entity.offset! >= 0 &&
        entity.length! > 0 &&
        entity.offset! + entity.length! <= input.text.length,
    )
    .sort((a, b) => a.offset! - b.offset! || b.length! - a.length!)
  return renderRange(input, entities, 0, input.text.length)
}

/** The best photo size of a message (the last one is the largest). */
function photoSize(message: Message) {
  return message.photo?.[message.photo.length - 1]
}

/** One `satori:` URL for a Telegram file id. */
function fileUrl(bot: TelegramBot, fileId: string): string {
  return bot.getInternalUrl(`/files/${encodeURIComponent(fileId)}`)
}

/** Media elements of one message. */
function mediaNodes(bot: TelegramBot, message: Message): Child[] {
  const nodes: Child[] = []
  const photo = photoSize(message)
  if (photo !== undefined)
    nodes.push(h('img', { src: fileUrl(bot, photo.file_id!) }))
  if (message.sticker !== undefined) {
    if (
      message.sticker.is_animated &&
      message.sticker.thumbnail === undefined
    ) {
      nodes.push('[动画表情]')
    } else {
      const fileId =
        message.sticker.thumbnail?.file_id ?? message.sticker.file_id!
      nodes.push(h('img', { src: fileUrl(bot, fileId) }))
    }
  }
  if (message.animation !== undefined) {
    nodes.push(
      h('video', {
        src: fileUrl(bot, message.animation.file_id!),
        ...(message.animation.file_name === undefined
          ? {}
          : { name: message.animation.file_name }),
        duration: message.animation.duration!,
      }),
    )
  }
  if (message.video !== undefined) {
    nodes.push(
      h('video', {
        src: fileUrl(bot, message.video.file_id!),
        ...(message.video.file_name === undefined
          ? {}
          : { name: message.video.file_name }),
        duration: message.video.duration!,
      }),
    )
  }
  if (message.voice !== undefined) {
    nodes.push(
      h('audio', {
        src: fileUrl(bot, message.voice.file_id!),
        name: 'voice',
        duration: message.voice.duration!,
      }),
    )
  }
  if (message.audio !== undefined) {
    nodes.push(
      h('audio', {
        src: fileUrl(bot, message.audio.file_id!),
        ...(message.audio.file_name === undefined
          ? {}
          : { name: message.audio.file_name }),
        duration: message.audio.duration!,
      }),
    )
  }
  if (message.document !== undefined) {
    nodes.push(
      h('file', {
        src: fileUrl(bot, message.document.file_id!),
        ...(message.document.file_name === undefined
          ? {}
          : { name: message.document.file_name }),
      }),
    )
  }
  if (message.venue !== undefined) {
    nodes.push(`[位置: ${message.venue.title} — ${message.venue.address}]`)
  } else if (message.location !== undefined) {
    nodes.push(
      `[位置: ${message.location.latitude}, ${message.location.longitude}]`,
    )
  }
  if (message.contact !== undefined) {
    const name = [message.contact.first_name, message.contact.last_name]
      .filter((part) => part !== undefined)
      .join(' ')
    nodes.push(`[联系人: ${name} ${message.contact.phone_number}]`)
  }
  return nodes
}

/** Message body: caption/text entities plus media. */
function contentNodes(bot: TelegramBot, message: Message): Child[] {
  const text: TextInput = {
    text: message.text ?? message.caption ?? '',
    entities: message.entities ?? message.caption_entities,
  }
  const nodes = [...textNodes(text), ...mediaNodes(bot, message)]
  return nodes.length > 0
    ? nodes
    : [
        h('raw', {
          platform: 'telegram',
          type: 'message',
          data: message,
        }),
      ]
}

/** Mention flags and mentioned users of a message. */
function mentionsOf(
  bot: TelegramBot,
  message: Message,
): InboundMessage['mentions'] {
  const users: UserRef[] = []
  let self = false
  const username = bot.username?.toLowerCase()
  for (const entity of [
    ...(message.entities ?? []),
    ...(message.caption_entities ?? []),
  ]) {
    if (entity.type === 'text_mention' && entity.user !== undefined) {
      const ref = userRef(entity.user)
      users.push(ref)
      if (ref.id === bot.selfId) self = true
    } else if (entity.type === 'mention') {
      const text = (message.text ?? message.caption ?? '').slice(
        entity.offset!,
        entity.offset! + entity.length!,
      )
      const name = text.replace(/^@/, '')
      if (name === '') continue
      users.push({ id: name, name: `@${name}` })
      if (username !== undefined && name.toLowerCase() === username) self = true
    }
  }
  if (!self && username !== undefined) {
    const body = message.text ?? message.caption ?? ''
    if (new RegExp(`(^|\\s)@${username}(\\s|$)`, 'i').test(body)) self = true
  }
  return { self, all: false, users }
}

/**
 * Decode one message into `InboundMessage`.
 * @param bot - the receiving adapter.
 * @param messages - one message, or every message of a merged media group (in order).
 * @returns the normalized inbound message.
 */
export function decodeMessage(
  bot: TelegramBot,
  messages: readonly Message[],
): InboundMessage {
  const [primary] = messages
  if (primary === undefined)
    throw new Error('telegram: decodeMessage requires at least one message')
  const senderUser = primary.from ?? primary.sender_chat
  const sender: UserRef =
    senderUser === undefined
      ? { id: 'unknown', name: 'unknown' }
      : 'is_bot' in senderUser
        ? userRef(senderUser)
        : {
            id: String(senderUser.id!),
            name:
              ('title' in senderUser ? senderUser.title : undefined) ??
              String(senderUser.id!),
          }
  const content = normalize(
    messages.flatMap((message) => contentNodes(bot, message)),
  )
  const date = primary.date! * 1000
  const referrer: TelegramReferrer = {
    chatId: String(primary.chat!.id!),
    messageId: String(primary.message_id!),
    date,
  }
  const ids = messages.map((message) => String(message.message_id!))
  return {
    id: String(Math.min(...messages.map((message) => message.message_id!))),
    ...(ids.length < 2 ? {} : { aliases: ids.slice(1) }),
    chat: messageChat(bot, primary.chat!, primary),
    sender,
    content,
    ...(primary.reply_to_message === undefined ||
    'forum_topic_created' in primary.reply_to_message
      ? {}
      : { quote: { id: String(primary.reply_to_message.message_id!) } }),
    mentions: mentionsOf(bot, primary),
    time: date,
    referrer,
    raw: messages.length === 1 ? primary : messages,
  }
}

/**
 * Decode one Telegram update.
 * @param bot - the receiving adapter.
 * @param update - the update envelope.
 * @returns the session to publish, or undefined for an ignored update.
 */
export function decodeUpdate(
  bot: TelegramBot,
  update: Update,
): Session | undefined {
  if (update.message !== undefined) {
    const message = decodeMessage(bot, [update.message])
    return bot.session({
      type: 'message',
      id: message.id,
      timestamp: message.time,
      message,
      raw: update,
    })
  }
  if (update.callback_query !== undefined) {
    return decodeCallback(bot, update.callback_query)
  }
  return undefined
}

/** Decode one button click. */
function decodeCallback(
  bot: TelegramBot,
  query: Update['callback_query'],
): Session | undefined {
  if (query === undefined || query.message === undefined) return undefined
  const message = query.message
  const chat = messageChat(bot, message.chat!, message)
  const referrer: TelegramCallbackReferrer = {
    chatId: String(message.chat!.id!),
    messageId: String(message.message_id!),
    date: message.date! * 1000,
    callbackQueryId: query.id!,
  }
  const button = {
    id: query.data ?? '',
    ...(query.data === undefined ? {} : { data: query.data }),
    referrer,
    time: Date.now(),
    bot,
    user: userRef(query.from!),
    chat,
    message: { id: String(message.message_id!), chat },
    respond: async (answer: { toast?: { content: string } | undefined }) => {
      await bot.internal.answerCallbackQuery({
        callback_query_id: query.id!,
        ...(answer.toast === undefined
          ? {}
          : { text: answer.toast.content, show_alert: false }),
      })
    },
  }
  return bot.session({
    type: 'interaction/button',
    id: query.id!,
    timestamp: Date.now(),
    button,
    raw: query,
  })
}
