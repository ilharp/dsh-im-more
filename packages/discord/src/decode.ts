/**
 * Inbound decoding: one Gateway dispatch becomes a DSH session without any platform read.
 *
 * Message content carries Discord's own markup (`<@id>`, `<:name:id>`, …), attachments are signed CDN URLs that expire,
 * and an interaction must be acknowledged within three seconds of arriving. So the decoder turns media into `satori:`
 * routes of this bot, and acknowledges a component interaction here — before `bot.receive`, which the gateway awaits.
 */

import {
  type ChatRef,
  type Element,
  type Fragment,
  h,
  type InboundMessage,
  normalize,
  type Session,
  type UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { DiscordBot } from './bot.ts'
import * as Discord from './types/index.ts'

/** Adapter-private reply context stored on `InboundMessage.referrer` and handed back as `Target.referrer`. */
export interface DiscordReferrer {
  /** Channel (or thread channel) of the message. */
  channelId: string
  /** Message id. */
  messageId: string
  /** Guild of the message, absent in a direct message. */
  guildId?: string
}

/**
 * The chat one channel id names.
 * @param channelId - `channel_id` of the event (`channel.id` of every REST route).
 * @param guildId - `guild_id` of the event, when it has one.
 * @returns a `group` chat inside a guild and a `direct` chat otherwise.
 */
export function chatOf(
  channelId: string,
  guildId: string | undefined,
): ChatRef {
  return guildId === undefined
    ? { id: channelId, type: 'direct' }
    : { id: channelId, type: 'group' }
}

/**
 * One Discord user as the host stores it.
 * @param user - the platform user object.
 * @returns the user reference (`global_name` is what Discord shows).
 */
export function decodeUser(user: Discord.User): UserRef {
  return {
    id: user.id,
    name: user.global_name ?? user.username,
    isBot: user.bot ?? false,
  }
}

/** What one inbound message needs from the event besides the message object itself. */
export interface DecodeMessageOptions {
  /** Chat of the message; a thread is its own channel, so this is `chatOf(channel_id, guild_id)`. */
  chat: ChatRef
  /** Guild id of the event, recorded in the referrer. */
  guildId?: string
}

/**
 * Decode one Discord message object.
 *
 * @param bot - receiving bot (`selfId` decides `mentions.self`, the platform prefix names internal media routes).
 * @param data - the message object of `MESSAGE_CREATE` or of `GET /channels/{id}/messages/{id}`.
 * @param options - chat and guild of the message.
 * @returns the inbound message; its content is never empty.
 */
export function decodeMessage(
  bot: DiscordBot,
  data: Discord.Message,
  options: DecodeMessageOptions,
): InboundMessage {
  const { chat, guildId } = options
  const nodes: Fragment[] = contentNodes(data)
  for (const attachment of data.attachments)
    nodes.push(attachmentNode(bot, data, attachment))
  for (const embed of data.embeds) nodes.push(...embedNodes(embed))
  for (const sticker of data.sticker_items ?? [])
    nodes.push(stickerNode(sticker))
  const content = normalize(nodes)
  const referrer: DiscordReferrer = {
    channelId: chat.id,
    messageId: data.id,
    ...(guildId === undefined ? {} : { guildId }),
  }
  return {
    id: data.id,
    chat,
    sender: {
      id: data.author.id,
      name:
        data.member?.nick ?? data.author.global_name ?? data.author.username,
      isBot: data.author.bot ?? false,
    },
    // `InboundMessage.content` is never empty: a message whose body the intent does not grant (or whose every part was
    // filtered) keeps its raw payload so the host can still show that something arrived.
    content:
      content.children.length === 0
        ? normalize([h('raw', { platform: 'discord', type: 'message', data })])
        : content,
    mentions: {
      self: data.mentions.some((user) => user.id === bot.selfId),
      all: data.mention_everyone,
      users: data.mentions.map(decodeUser),
    },
    time: Date.parse(data.timestamp),
    referrer,
    raw: data,
  }
}

/** One markup of the message body: a user/role mention, a channel reference or a custom emoji. */
const MARKER = /<(@[!&]?\d+|#\d+|a?:[A-Za-z0-9_~]+:\d+)>/g

/**
 * Decode the body of a message: markups become elements, everything else stays text.
 *
 * An unrecognised `<…>` form (`<t:1618953630>`, `</cmd:id>`, `<@$game>`) is left in the text: it is Discord's own
 * rendering markup, and rewriting it would misstate the message.
 *
 * @param data - the message object.
 * @returns the elements of the body, in order.
 */
function contentNodes(data: Discord.Message): Fragment[] {
  const nodes: Fragment[] = []
  let last = 0
  for (const match of data.content.matchAll(MARKER)) {
    const index = match.index
    if (index > last) nodes.push(...plainNodes(data.content.slice(last, index)))
    nodes.push(...markerNode(data, match[1]!))
    last = index + match[0].length
  }
  if (last < data.content.length)
    nodes.push(...plainNodes(data.content.slice(last)))
  return nodes
}

/** Plain body text, with `@everyone`/`@here` split out as their own elements. */
function plainNodes(text: string): Fragment[] {
  const nodes: Fragment[] = []
  let last = 0
  for (const match of text.matchAll(/@everyone|@here/g)) {
    const index = match.index
    if (index > last)
      nodes.push(h('text', { content: text.slice(last, index) }))
    nodes.push(
      match[0] === '@everyone'
        ? h('at', { type: 'all' })
        : h('at', { type: 'here' }),
    )
    last = index + match[0].length
  }
  if (last < text.length) nodes.push(h('text', { content: text.slice(last) }))
  return nodes
}

/** One markup → its element. */
function markerNode(data: Discord.Message, markup: string): Fragment[] {
  if (markup.startsWith('#')) {
    const id = markup.slice(1)
    const mentioned = data.mention_channels?.find(
      (channel) => channel.id === id,
    )
    return [
      h('channel', {
        id,
        ...(mentioned === undefined ? {} : { name: mentioned.name }),
      }),
    ]
  }
  if (markup.startsWith('@')) {
    const role = markup.startsWith('@&')
    const id = markup.slice(role ? 2 : markup.startsWith('@!') ? 2 : 1)
    if (role) return [h('at', { type: 'role', id })]
    const user = data.mentions.find((mentioned) => mentioned.id === id)
    return [
      h('at', {
        type: 'user',
        id,
        ...(user === undefined ? {} : { name: user.username }),
      }),
    ]
  }
  // `<:name:id>` / `<a:name:id>`, both with the emoji's id and name; the animated flag has no element attribute.
  const emoji = /^a?:([^:]+):(\d+)$/.exec(markup)
  if (emoji !== null) return [h('emoji', { id: emoji[2]!, name: emoji[1]! })]
  return [h('text', { content: `<${markup}>` })]
}

/** The `satori:` route of one attachment: the signed URL is re-read when the host wants the bytes. */
function attachmentRoute(
  bot: DiscordBot,
  data: Discord.Message,
  attachment: Discord.Attachment,
): string {
  return bot.getInternalUrl(
    `/attachments/${encodeURIComponent(data.channel_id)}/${encodeURIComponent(data.id)}/${encodeURIComponent(attachment.id)}`,
  )
}

/**
 * One attachment → its element. Discord marks an image or video with its dimensions; a file without them is not
 * rendered inline.
 * @param bot - receiving bot, which owns the attachment route.
 * @param data - the message the attachment belongs to.
 * @param attachment - the attachment object.
 * @returns the media element.
 */
function attachmentNode(
  bot: DiscordBot,
  data: Discord.Message,
  attachment: Discord.Attachment,
): Element {
  const src = attachmentRoute(bot, data, attachment)
  const type = attachment.content_type ?? ''
  const sized =
    attachment.width !== undefined && attachment.height !== undefined
  if (sized && type.startsWith('image/')) {
    return h('img', {
      src,
      alt: attachment.filename,
      width: attachment.width!,
      height: attachment.height!,
    })
  }
  if (sized && type.startsWith('video/'))
    return h('video', { src, name: attachment.filename })
  if (type.startsWith('audio/'))
    return h('audio', { src, name: attachment.filename })
  return h('file', { src, name: attachment.filename, size: attachment.size })
}

/**
 * One embed → its text and media.
 *
 * The text of an embed is part of what the model has to read; an embed that only rendered its pictures would arrive
 * as an empty card.
 *
 * @param embed - the embed object.
 * @returns the elements of the embed, in reading order.
 */
function embedNodes(embed: Discord.Embed): Fragment[] {
  const nodes: Fragment[] = []
  if (embed.title !== undefined && embed.title !== '')
    nodes.push(h('text', { content: `${embed.title}\n` }))
  if (embed.description !== undefined && embed.description !== '')
    nodes.push(h('text', { content: embed.description }))
  for (const field of embed.fields ?? []) {
    nodes.push(h('text', { content: `\n${field.name}: ${field.value}` }))
  }
  if (embed.image !== undefined) nodes.push(h('img', { src: embed.image.url }))
  if (embed.thumbnail !== undefined)
    nodes.push(h('img', { src: embed.thumbnail.url }))
  if (embed.video?.url !== undefined)
    nodes.push(h('video', { src: embed.video.url }))
  return nodes
}

/**
 * One sticker → an image, or a text placeholder for a Lottie sticker (which has no static image).
 * @param sticker - the sticker item of the message.
 * @returns the element.
 */
function stickerNode(sticker: Discord.Sticker.Item): Element {
  if (sticker.format_type === Discord.Sticker.FormatType.LOTTIE) {
    return h('text', { content: `[贴纸 ${sticker.name}]` })
  }
  return h('img', {
    src: `https://media.discordapp.net/stickers/${sticker.id}.webp?size=160`,
    alt: sticker.name,
  })
}

/**
 * The reaction encoding `createReaction` parses back: `name:id` for a custom emoji, `name` for a standard one.
 * @param emoji - the reaction's emoji object (a partial one in an event).
 * @returns the encoding.
 */
export function encodeEmoji(emoji: Partial<Discord.Emoji>): string {
  const name = emoji.name ?? ''
  return emoji.id === undefined || emoji.id === null
    ? name
    : `${name}:${emoji.id}`
}

/** The component types Discord reports as a select interaction. */
const SELECT_COMPONENTS: ReadonlySet<Discord.ComponentType> = new Set([
  Discord.ComponentType.SELECT_MENU,
  Discord.ComponentType.USER_SELECT,
  Discord.ComponentType.ROLE_SELECT,
  Discord.ComponentType.MENTIONABLE_SELECT,
  Discord.ComponentType.CHANNEL_SELECT,
])

/**
 * Decode one Gateway dispatch.
 *
 * Only `MESSAGE_CREATE`, `MESSAGE_DELETE`, the two reaction events and a `MESSAGE_COMPONENT` interaction have DSH
 * consumers; every other dispatch is logged at debug level and dropped.
 *
 * @param bot - receiving bot.
 * @param payload - one `op: 0` Gateway payload.
 * @returns the session, or `undefined` for a dispatch this adapter does not surface.
 */
export async function decodeDispatch(
  bot: DiscordBot,
  payload: Discord.Gateway.Payload,
): Promise<Session | undefined> {
  if (payload.op !== Discord.Gateway.Opcode.DISPATCH) return undefined
  const event = payload as { t?: string; d?: unknown }
  switch (event.t) {
    case 'MESSAGE_CREATE': {
      const data = event.d as Discord.Message.Event.Create
      const chat = chatOf(data.channel_id, data.guild_id)
      const message = decodeMessage(bot, data, {
        chat,
        ...(data.guild_id === undefined ? {} : { guildId: data.guild_id }),
      })
      return bot.session({
        type: 'message',
        id: message.id,
        timestamp: message.time,
        message,
      })
    }
    case 'MESSAGE_DELETE': {
      const data = event.d as Discord.Message.Event.Delete
      return bot.session({
        type: 'message-deleted',
        id: `delete:${data.channel_id}:${data.id}`,
        timestamp: Date.now(),
        deleted: { id: data.id, chat: chatOf(data.channel_id, data.guild_id) },
      })
    }
    case 'MESSAGE_REACTION_ADD':
    case 'MESSAGE_REACTION_REMOVE': {
      const data = event.d as Discord.Reaction.Event.Add
      const chat = chatOf(data.channel_id, data.guild_id)
      const emoji = encodeEmoji(data.emoji)
      const added = event.t === 'MESSAGE_REACTION_ADD'
      return bot.session({
        type: added ? 'reaction-added' : 'reaction-removed',
        id: `reaction:${added ? 'add' : 'remove'}:${data.channel_id}:${data.message_id}:${data.user_id}:${emoji}`,
        timestamp: Date.now(),
        reaction: {
          message: { id: data.message_id, chat },
          emoji,
          user: { id: data.user_id },
        },
      })
    }
    case 'INTERACTION_CREATE':
      return await decodeInteraction(bot, event.d as Discord.Interaction)
    default:
      bot.ctx.logger.debug(
        'discord: ignored gateway event %s',
        event.t ?? '(none)',
      )
      return undefined
  }
}

/**
 * Decode one interaction.
 *
 * The acknowledgement happens here because Discord invalidates the interaction token three seconds after the event,
 * and `bot.receive` may wait for intake; a failed acknowledgement is logged and the event is still delivered.
 *
 * @param bot - receiving bot.
 * @param data - the interaction object.
 * @returns the interaction session, or `undefined` for an interaction this adapter does not surface.
 */
async function decodeInteraction(
  bot: DiscordBot,
  data: Discord.Interaction,
): Promise<Session | undefined> {
  if (data.type !== Discord.Interaction.Type.MESSAGE_COMPONENT) {
    // No slash commands and no modals: nothing registers them, so only the debug trail remains.
    bot.ctx.logger.debug('discord: ignored interaction type %d', data.type)
    return undefined
  }
  const component = data.data as
    | Discord.InteractionData.MessageComponent
    | undefined
  if (component === undefined) return undefined
  try {
    await bot.internal.createInteractionResponse(data.id, data.token, {
      type: Discord.Interaction.CallbackType.DEFERRED_UPDATE_MESSAGE,
    })
  } catch (error) {
    bot.ctx.logger.warn(
      'discord: acknowledging interaction %s failed: %s',
      data.id,
      messageOf(error),
    )
  }
  const user = data.member?.user ?? data.user
  if (user === undefined) {
    bot.ctx.logger.warn('discord: interaction %s names no user', data.id)
    return undefined
  }
  const channelId = data.channel_id ?? data.message?.channel_id ?? ''
  const chat = chatOf(channelId, data.guild_id)
  const referrer: DiscordReferrer = {
    channelId,
    messageId: data.message?.id ?? data.id,
    ...(data.guild_id === undefined ? {} : { guildId: data.guild_id }),
  }
  const time = Date.now()
  // What the interaction tells a callback about itself; the message it was attached to is the one the click belongs to.
  const context = {
    bot,
    user: decodeUser(user),
    chat,
    time,
    referrer,
    ...(data.message === undefined
      ? {}
      : { message: { id: data.message.id, chat } }),
  }
  if (component.component_type === Discord.ComponentType.BUTTON) {
    return bot.session({
      type: 'interaction/button',
      id: `interaction:${data.id}`,
      timestamp: time,
      referrer,
      button: { id: component.custom_id, ...context },
    })
  }
  if (SELECT_COMPONENTS.has(component.component_type)) {
    return bot.session({
      type: 'interaction/select',
      id: `interaction:${data.id}`,
      timestamp: time,
      referrer,
      select: {
        id: component.custom_id,
        values: component.values ?? [],
        ...context,
      },
    })
  }
  bot.ctx.logger.debug(
    'discord: ignored component type %d',
    component.component_type,
  )
  return undefined
}

/** Describe a caught value for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
