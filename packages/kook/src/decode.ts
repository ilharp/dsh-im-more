/**
 * Inbound decoding: one received KOOK payload becomes an intake `Session`, and one message object becomes an
 * `InboundMessage`.
 *
 * The event kinds the vocabulary can carry are chat messages (types 1/2/3/4/8/9/10), button clicks, deletions and
 * reactions; everything else is dropped with a debug line. A card is decoded module by module because KOOK now sends
 * file messages as cards, so skipping a card would lose the file; an unknown module keeps a text placeholder instead
 * of the whole card.
 */

import { h, normalize } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  Element,
  InboundMessage,
  Session,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { KookBot } from './bot.ts'
import { parseKMarkdown } from './kmarkdown.ts'
import { Type } from './types.ts'
import type {
  Attachment,
  Author,
  Data,
  Message,
  MessageExtra,
  MessageMeta,
  User,
} from './types.ts'

/** Adapter-private context carried through `Target.referrer` and `Session.referrer`. */
export interface KookReferrer {
  /** Channel id (group) or chat code (direct). */
  chatId: string
  /** The platform's `channel_type` of the event. */
  channelType: 'GROUP' | 'PERSON' | 'BROADCAST'
  /** The message the event is about. */
  messageId: string
  guildId?: string
}

/** One JSON object from the wire. */
type Dict = Record<string, unknown>

/** Message metadata plus the guild the event names; a read row carries the guild in its own `extra`. */
type MessageMetaLike = MessageMeta & { guild_id?: string }

function asRecord(value: unknown): Dict | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Dict)
    : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/** A timestamp in milliseconds, from the event or the clock. */
function timeOf(data: Data): number {
  return data.msg_timestamp || Date.now()
}

/**
 * The chat one message event belongs to.
 *
 * A group message names its channel in `target_id`; a private one names the conversation (`chat_code`) in
 * `extra.code`, which is the id `/user-chat/create-msg` addresses. That field is the adapter's riskiest assumption on
 * the wire, so it is decoded exactly as the upstream adapter does.
 */
export function chatOfMessage(
  data: Data,
  extra: MessageExtra,
  bot: KookBot,
): ChatRef {
  // The migrated type narrows `channel_type` to the two documented values; a broadcast is a third one on the wire.
  const channelType: string = data.channel_type
  if (channelType === 'GROUP') {
    return {
      id: data.target_id,
      type: 'group',
      ...(extra.channel_name === undefined || extra.channel_name === ''
        ? {}
        : { name: extra.channel_name }),
    }
  }
  if (channelType === 'BROADCAST') {
    // DSH has no broadcast semantics; a broadcast is a group message to every channel it reached.
    bot.ctx.logger.debug('kook: a BROADCAST message arrives as a group message')
    return { id: data.target_id, type: 'group' }
  }
  return { id: extra.code ?? '', type: 'direct' }
}

/** The first non-empty name: an empty guild nickname falls back to the account name. */
function nameOf(...names: (string | undefined)[]): string | undefined {
  for (const name of names) {
    if (name !== undefined && name !== '') return name
  }
  return undefined
}

/** A user reference: the id a mention addresses, the name people see, and whether the account is a bot. */
export function userRefOf(user: User | Author | undefined): UserRef {
  if (user === undefined) return { id: '' }
  const name = nameOf((user as Author).nickname, user.username)
  return {
    id: String(user.id ?? ''),
    ...(name === undefined ? {} : { name }),
    ...(user.bot === true ? { isBot: true } : {}),
  }
}

/** A user reference from one untyped wire record (`user_info`, `target_info`). */
function userRefFromRecord(record: Dict): UserRef {
  const id = asString(record.id) ?? ''
  const name = nameOf(asString(record.nickname), asString(record.username))
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(record.bot === true ? { isBot: true } : {}),
  }
}

/** The referrer of one message, handed back as `Target.referrer` so a reply can name the message it answers. */
export function referrerOf(
  chat: ChatRef,
  messageId: string,
  guildId?: string,
): KookReferrer {
  return {
    chatId: chat.id,
    channelType: chat.type === 'group' ? 'GROUP' : 'PERSON',
    messageId,
    ...(guildId === undefined || guildId === '' ? {} : { guildId }),
  }
}

/** The mention names KOOK reported alongside a kmarkdown message. */
function mentionNames(meta: MessageMeta | undefined): {
  users?: { id: string; username: string }[]
  roles?: { role_id: number; name: string }[]
} {
  const kmarkdown = meta?.kmarkdown
  if (kmarkdown === undefined) return {}
  return {
    ...(kmarkdown.mention_part === undefined
      ? {}
      : { users: kmarkdown.mention_part }),
    ...(kmarkdown.mention_role_part === undefined
      ? {}
      : { roles: kmarkdown.mention_role_part }),
  }
}

/**
 * Decode the body of one message by its platform type.
 * @param base - the `type`/`content` pair of the message (an event or a read row).
 * @param meta - the metadata carrying attachments, mention names and the quote.
 * @returns the content nodes, in platform order.
 */
export function decodeContent(
  base: { type: Type | number; content: string },
  meta: MessageMeta | undefined,
): Element[] {
  const attachment: Attachment | undefined = meta?.attachments
  const name = attachment?.name
  switch (base.type) {
    case Type.text:
      return parseTextMentions(base.content)
    case Type.image: {
      const width = asNumber(attachment?.width)
      const height = asNumber(attachment?.height)
      return [
        h('img', {
          src: base.content,
          ...(name === undefined ? {} : { alt: name }),
          ...(width === undefined ? {} : { width }),
          ...(height === undefined ? {} : { height }),
        }),
      ]
    }
    case Type.video: {
      const duration = asNumber(attachment?.duration)
      return [
        h('video', {
          src: base.content,
          ...(name === undefined ? {} : { name }),
          ...(duration === undefined ? {} : { duration }),
        }),
      ]
    }
    case Type.file: {
      const size = asNumber(attachment?.size)
      return [
        h('file', {
          src: base.content,
          ...(name === undefined ? {} : { name }),
          ...(size === undefined ? {} : { size }),
        }),
      ]
    }
    case Type.audio: {
      const duration = asNumber(attachment?.duration)
      return [
        h('audio', {
          src: base.content,
          ...(name === undefined ? {} : { name }),
          ...(duration === undefined ? {} : { duration }),
        }),
      ]
    }
    case Type.kmarkdown:
      return parseKMarkdown(base.content, mentionNames(meta))
    case Type.card:
      return decodeCard(base.content)
    default:
      return base.content === '' ? [] : [h.text(base.content)]
  }
}

/**
 * Parse the mentions of a plain-text message: `@name#id`, `@全体成员`, `@在线成员`, `@role:<id>;` and
 * `#channel:<id>;`.
 *
 * The upstream pattern had no `g` flag, so only the first mention of a message was decoded; every occurrence is
 * decoded here so the model sees the whole mention list.
 *
 * @param content - `d.content` of a type-1 message.
 * @returns the decoded content nodes.
 */
export function parseTextMentions(content: string): Element[] {
  const pattern =
    /@role:(\d+);|#channel:(\d+);|@全体成员|@在线成员|@(.+?)#(\d+)/g
  const elements: Element[] = []
  let last = 0
  for (
    let match = pattern.exec(content);
    match !== null;
    match = pattern.exec(content)
  ) {
    if (match.index > last)
      elements.push(h.text(content.slice(last, match.index)))
    const whole = match[0] ?? ''
    const role = match[1]
    const channel = match[2]
    const name = match[3]
    const id = match[4]
    if (whole === '@全体成员') elements.push(h('at', { type: 'all' }))
    else if (whole === '@在线成员') elements.push(h('at', { type: 'here' }))
    else if (role !== undefined)
      elements.push(h('at', { type: 'role', id: role }))
    else if (channel !== undefined) elements.push(h('channel', { id: channel }))
    else
      elements.push(
        h('at', {
          type: 'user',
          id: id ?? '',
          ...(name === undefined ? {} : { name }),
        }),
      )
    last = match.index + whole.length
  }
  if (last < content.length) elements.push(h.text(content.slice(last)))
  return elements
}

/**
 * Decode a card message body (`type: 10`).
 *
 * @param content - the card JSON array, serialized as a string.
 * @returns the decoded content nodes; the raw text when the body is not JSON.
 */
export function decodeCard(content: string): Element[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (error) {
    // A body that is not JSON is still content the user sent; show its text instead of dropping the message.
    error
    return content === '' ? [] : [h.text(content)]
  }
  const cards = Array.isArray(parsed) ? parsed : [parsed]
  const nodes: Element[] = []
  for (const card of cards) {
    const record = asRecord(card)
    if (record === undefined) continue
    for (const module of asArray(record.modules))
      nodes.push(...decodeModule(module))
  }
  return nodes
}

/** The content nodes of one card module. */
function decodeModule(raw: unknown): Element[] {
  const module = asRecord(raw)
  if (module === undefined) return []
  const type = asString(module.type)
  switch (type) {
    case 'section': {
      const nodes = decodeCardText(module.text)
      const accessory = asRecord(module.accessory)
      if (accessory !== undefined) nodes.push(...decodeAccessory(accessory))
      return nodes
    }
    case 'header': {
      const text = cardPlainText(module.text)
      return text === '' ? [] : [h('p', h('b', text))]
    }
    case 'container':
    case 'image-group':
    case 'context':
    case 'action-group':
      return asArray(module.elements).flatMap((element) =>
        decodeAccessory(element),
      )
    case 'divider':
      return [h('hr')]
    case 'file':
    case 'audio':
    case 'video': {
      const src = asString(module.src) ?? ''
      if (src === '') return []
      const title = asString(module.title) ?? ''
      return [h(type, { src, ...(title === '' ? {} : { name: title }) })]
    }
    case 'countdown':
      return [h.text('[倒计时]')]
    case 'invite':
      return [h.text('[邀请]')]
    default:
      // A module the adapter does not know keeps a placeholder so the card's other content is not lost.
      return type === undefined ? [] : [h.text(`[${type}]`)]
  }
}

/** The content nodes of a card `section.text` (a text object or a `paragraph` of fields). */
function decodeCardText(raw: unknown): Element[] {
  const text = asRecord(raw)
  if (text === undefined) return []
  if (text.type === 'paragraph') {
    const nodes: Element[] = []
    for (const field of asArray(text.fields)) {
      if (nodes.length > 0) nodes.push(h.text('\n'))
      nodes.push(...decodeCardText(field))
    }
    return nodes
  }
  const content = asString(text.content) ?? ''
  if (content === '') return []
  return text.type === 'plain-text'
    ? [h.text(content)]
    : parseKMarkdown(content)
}

/** The plain text of a card text object. */
function cardPlainText(raw: unknown): string {
  const text = asRecord(raw)
  return text === undefined ? '' : (asString(text.content) ?? '')
}

/** The content nodes of one card accessory (image or button). */
function decodeAccessory(raw: unknown): Element[] {
  const accessory = asRecord(raw)
  if (accessory === undefined) return []
  if (accessory.type === 'plain-text' || accessory.type === 'kmarkdown') {
    // A `context` element may be a text object; the same text types a section uses.
    return decodeCardText(accessory)
  }
  if (accessory.type === 'image') {
    const src = asString(accessory.src) ?? ''
    return src === '' ? [] : [h('img', { src })]
  }
  if (accessory.type === 'button') {
    const label = asString(asRecord(accessory.text)?.content) ?? ''
    const value = asString(accessory.value) ?? ''
    return [
      accessory.click === 'link'
        ? h(
            'button',
            { type: 'link', href: value },
            label === '' ? value : label,
          )
        : h(
            'button',
            { type: 'action', id: value },
            label === '' ? value : label,
          ),
    ]
  }
  const type = asString(accessory.type)
  return type === undefined ? [] : [h.text(`[${type}]`)]
}

/** Collect what one decoded message mentions, from the decoded content and the platform's own mention lists. */
function collectMentions(
  bot: KookBot,
  content: Element,
  meta: MessageMeta | undefined,
): InboundMessage['mentions'] {
  const users: UserRef[] = []
  const seen = new Set<string>()
  const mentions: InboundMessage['mentions'] = {
    self: false,
    all: meta?.mention_all === true,
    users,
  }
  const add = (user: UserRef): void => {
    if (user.id === '') return
    if (user.id === bot.selfId) mentions.self = true
    if (seen.has(user.id)) return
    seen.add(user.id)
    users.push(user)
  }
  const walk = (element: Element): void => {
    if (element.type === 'at') {
      if (element.attrs.type === 'all') mentions.all = true
      else if (
        element.attrs.type === 'user' &&
        element.attrs.id !== undefined
      ) {
        add({
          id: element.attrs.id,
          ...(element.attrs.name === undefined
            ? {}
            : { name: element.attrs.name }),
        })
      }
    }
    for (const child of element.children) walk(child)
  }
  walk(content)
  // The platform's list also covers mentions its content projection left out (a card carries none of its own).
  const names = mentionNames(meta).users ?? []
  for (const id of meta?.mention ?? []) {
    const name = names.find((user) => user.id === id)?.username
    add({ id, ...(name === undefined ? {} : { name }) })
  }
  if (meta?.mention_here === true)
    bot.ctx.logger.debug(
      'kook: mention_here is not represented in DSH mentions',
    )
  return mentions
}

/** A bounded description of a body that decoded to no content, so `<raw>` stays small. */
function rawPreview(content: string): string {
  return content.length > 500 ? `${content.slice(0, 500)}…` : content
}

/** Decode one message row into an `InboundMessage` for the given chat. */
function messageOf(
  bot: KookBot,
  base: { type: Type | number; content: string },
  meta: MessageMetaLike | undefined,
  chat: ChatRef,
  id: string,
  time: number,
): InboundMessage {
  const nodes = decodeContent(base, meta)
  const content = normalize(
    nodes.length > 0
      ? nodes
      : [
          h(
            'raw',
            {
              platform: 'kook',
              type: String(base.type),
              data: rawPreview(base.content),
            },
            '',
          ),
        ],
  )
  const quote: Message | undefined = meta?.quote
  const quoteNodes = quote === undefined ? [] : decodeContent(quote, quote)
  const quoteAuthor = quote?.author
  return {
    id,
    chat,
    sender: userRefOf(meta?.author),
    content,
    ...(quote === undefined
      ? {}
      : {
          quote: {
            id: quote.id || quote.rong_id || '',
            ...(quoteAuthor === undefined
              ? {}
              : { sender: userRefOf(quoteAuthor) }),
            ...(quoteNodes.length === 0
              ? {}
              : { content: normalize(quoteNodes) }),
          },
        }),
    mentions: collectMentions(bot, content, meta),
    time,
    referrer: referrerOf(chat, id, meta?.guild_id),
    raw: base,
  }
}

/**
 * Decode one event message (`d.type !== 255`).
 * @param bot - the receiving adapter.
 * @param data - the event payload.
 * @returns the decoded inbound message.
 */
export function decodeInboundMessage(bot: KookBot, data: Data): InboundMessage {
  const extra = (data.extra ?? {}) as MessageExtra
  const chat = chatOfMessage(data, extra, bot)
  return messageOf(bot, data, extra, chat, data.msg_id, timeOf(data))
}

/**
 * Decode one message read by id (`/message/view`, `/user-chat/view`).
 *
 * @param bot - the adapter that read the message.
 * @param message - the message row.
 * @param chat - the chat the caller asked about; the read answer does not name its type, so the request stands.
 * @returns the decoded inbound message.
 */
export function decodeMessage(
  bot: KookBot,
  message: Message,
  chat: ChatRef,
): InboundMessage {
  return messageOf(bot, message, message, chat, message.id ?? '', Date.now())
}

/** The chat of a deletion or reaction notice. */
function chatOfNotice(body: Dict): ChatRef {
  const channelId = asString(body.channel_id) ?? ''
  if (channelId !== '') return { id: channelId, type: 'group' }
  return { id: asString(body.chat_code) ?? '', type: 'direct' }
}

/**
 * The chat of a button click.
 *
 * `data.channel_type` is always `PERSON` on a click, even in a guild, so the notice body decides: an explicit
 * `GROUP`, or a missing type with a `target_id`, is a group; otherwise the click came from a direct chat, whose id is
 * the chat code.
 */
function chatOfButton(body: Dict): ChatRef {
  const channelType = asString(body.channel_type)
  const targetId = asString(body.target_id) ?? ''
  if (
    channelType === 'GROUP' ||
    (channelType === undefined && targetId !== '')
  ) {
    const channelId = asString(body.channel_id) ?? ''
    return { id: channelId !== '' ? channelId : targetId, type: 'group' }
  }
  return { id: asString(body.chat_code) ?? '', type: 'direct' }
}

/** Decode one system event: a button click, a deletion or a reaction. */
function decodeNotice(bot: KookBot, data: Data): Session | undefined {
  const notice = asRecord(data.extra)
  const type = asString(notice?.type)
  const body = asRecord(notice?.body)
  if (notice === undefined || type === undefined || body === undefined)
    return undefined
  const time = data.msg_timestamp || asNumber(body.event_time) || Date.now()
  switch (type) {
    case 'message_btn_click': {
      const value = asString(body.value) ?? ''
      const messageId = asString(body.msg_id) ?? ''
      const userId = asString(body.user_id) ?? asString(body.author_id) ?? ''
      const chat = chatOfButton(body)
      const info = asRecord(body.user_info)
      const user = info === undefined ? { id: userId } : userRefFromRecord(info)
      return bot.session({
        type: 'interaction/button',
        id: `button:${messageId}:${userId}:${value}`,
        timestamp: time,
        button: {
          bot,
          id: value,
          user,
          chat,
          message: { id: messageId, chat },
          referrer: referrerOf(chat, messageId, asString(body.guild_id)),
          time,
        },
        raw: data,
      })
    }
    case 'deleted_message':
    case 'deleted_private_message': {
      const messageId = asString(body.msg_id) ?? ''
      const chat = chatOfNotice(body)
      return bot.session({
        type: 'message-deleted',
        id: `delete:${messageId}`,
        timestamp: time,
        deleted: { id: messageId, chat },
        raw: data,
      })
    }
    case 'added_reaction':
    case 'private_added_reaction':
    case 'deleted_reaction':
    case 'private_deleted_reaction': {
      const messageId = asString(body.msg_id) ?? ''
      const userId = asString(body.user_id) ?? ''
      const emoji = asString(asRecord(body.emoji)?.id) ?? ''
      const chat = chatOfNotice(body)
      const added = type.includes('added')
      return bot.session({
        type: added ? 'reaction-added' : 'reaction-removed',
        id: `reaction:${added ? 'add' : 'remove'}:${messageId}:${userId}:${emoji}`,
        timestamp: time,
        reaction: {
          message: { id: messageId, chat },
          emoji,
          ...(userId === '' ? {} : { user: { id: userId } }),
        },
        raw: data,
      })
    }
    case 'updated_message':
    case 'updated_private_message':
      // DSH has no consumer for an edited message; saying so beats misreporting it as a new one.
      bot.ctx.logger.debug('kook: ignored an edited-message event')
      return undefined
    default:
      bot.ctx.logger.debug('kook: ignored the %s system event', type)
      return undefined
  }
}

/**
 * Decode one received payload.
 *
 * @param bot - the receiving adapter, whose `selfId` marks the bot's own mentions.
 * @param data - the payload's `d` field.
 * @returns the session to publish, or undefined for an event this adapter does not carry.
 */
export function decodeEvent(bot: KookBot, data: Data): Session | undefined {
  if (data.type === Type.system) return decodeNotice(bot, data)
  const message = decodeInboundMessage(bot, data)
  return bot.session({
    type: 'message',
    id: message.id,
    timestamp: message.time,
    message,
    raw: data,
  })
}
