/**
 * The read surface: members, one message by id (with merged forwards expanded) and group reactions.
 *
 * These are the only platform reads the adapter performs on request; inbound decoding itself does none.
 */

import {
  type ChatRef,
  type Element,
  type InboundMessage,
  type MembersPage,
  type MessageRef,
  PlatformError,
  type UserRef,
  h,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { MilkyBot } from './bot.ts'
import { decodeMessage } from './decode.ts'
import { decodeChatId, decodeMessageId, idNamesChat } from './ids.ts'
import type { Internal } from './internal.ts'
import type { IncomingSegment } from './types/schema.ts'

/**
 * One page of the people a chat lists as its members.
 *
 * Milky's member API has no paging parameters, so the cursor is the adapter's own index into the full list; a private
 * chat lists its single peer.
 *
 * @param internal - platform API client.
 * @param chat - chat to list.
 * @param cursor - `next` of the previous page.
 * @param limit - page-size hint from the host.
 * @returns one page.
 * @throws PlatformError `invalid` for a chat id this adapter did not write or a cursor that is not an index.
 */
export async function members(
  internal: Internal,
  chat: ChatRef,
  cursor?: string,
  limit?: number,
): Promise<MembersPage> {
  const decoded = decodeChatId(chat.id)
  if (decoded === undefined) {
    throw new PlatformError(
      'invalid',
      `milky: "${chat.id}" is not a milky chat id`,
    )
  }
  const offset = cursor === undefined ? 0 : Number(cursor)
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new PlatformError(
      'invalid',
      `milky: "${cursor}" is not a member-list cursor of chat "${chat.id}"`,
    )
  }
  if (decoded.scene !== 'group') {
    // A private (or temporary) conversation has exactly one counterpart.
    if (offset > 0) return { data: [] }
    const profile = await internal.getUserProfile(decoded.peerId)
    const name = profile?.nickname
    return {
      data: [
        {
          id: String(decoded.peerId),
          ...(name === undefined || name === '' ? {} : { name }),
        },
      ],
    }
  }
  const result = await internal.getGroupMemberList(decoded.peerId)
  const list = Array.isArray(result?.members) ? result.members : []
  const size = limit === undefined || limit <= 0 ? list.length : limit
  const data: UserRef[] = list.slice(offset, offset + size).map((member) => ({
    id: String(member.user_id),
    name: member.card || member.nickname,
    role: member.role,
  }))
  const next = offset + size < list.length ? String(offset + size) : undefined
  return { data, ...(next === undefined ? {} : { next }) }
}

/**
 * Read one message by id.
 *
 * @param bot - bot whose platform prefix names internal media routes.
 * @param chat - the chat the caller asked about; the id must belong to it.
 * @param id - platform message id (`g|f|t:<peer>:<seq>`).
 * @returns the message, with merged-forward entries expanded.
 * @throws PlatformError `invalid` for an id of another chat or a file part id (those carry no `message_seq`).
 */
export async function getMessage(
  bot: MilkyBot,
  chat: ChatRef,
  id: string,
): Promise<InboundMessage> {
  const decoded = decodeMessageId(id)
  const target = decodeChatId(chat.id)
  if (
    decoded === undefined ||
    !idNamesChat(decoded.scene, decoded.peerId, target)
  ) {
    throw new PlatformError(
      'invalid',
      `milky: "${id}" is not a message of chat "${chat.id}" and cannot be read there`,
    )
  }
  const result = await bot.internal.getMessage(
    decoded.scene,
    decoded.peerId,
    decoded.messageSeq,
  )
  const input = result?.message
  if (input === undefined || input === null) {
    throw new PlatformError(
      'invalid',
      `milky: get_message answered without a message for "${id}"`,
    )
  }
  const message = decodeMessage(bot, input)
  if (message.chat.id !== chat.id) {
    throw new PlatformError(
      'invalid',
      `milky: "${id}" belongs to chat "${message.chat.id}", not "${chat.id}"`,
    )
  }
  await expandForward(bot, message)
  return message
}

/**
 * Fill the entries of a root merged-forward placeholder.
 *
 * A `<forward>` from decoding carries only its id; only a platform read knows the entries, so the host asks for the
 * expansion when it needs the content (`im_read`). Entries become one text line each; a nested forward stays a
 * `[合并转发 #id]` placeholder so one read cannot fan out without bound.
 *
 * @param bot - platform API client of the reading bot.
 * @param message - the message whose forward placeholder to expand.
 */
async function expandForward(
  bot: MilkyBot,
  message: InboundMessage,
): Promise<void> {
  const forward = message.content.children.find(
    (el): el is Element<'forward'> =>
      el.type === 'forward' && el.children.length === 0,
  )
  if (forward === undefined) return
  const result = await bot.internal.getForwardedMessages(forward.attrs.id)
  const entries = Array.isArray(result?.messages) ? result.messages : []
  const children: Element[] = []
  entries.forEach((entry, index) => {
    if (index > 0) children.push(h('br'))
    const text = forwardedText(entry.segments)
    children.push(h('text', { content: `${entry.sender_name}: ${text}` }))
  })
  forward.children = children
}

/**
 * Inline text of one forwarded entry: blocks flattened into one line, media and nested forwards as placeholders.
 * @param segments - segments of the forwarded message.
 * @returns its text, without line breaks.
 */
function forwardedText(segments: readonly IncomingSegment[]): string {
  const parts: string[] = []
  for (const segment of segments) {
    switch (segment.type) {
      case 'text':
        parts.push(segment.data.text)
        break
      case 'mention':
        parts.push(`@${segment.data.name}`)
        break
      case 'mention_all':
        parts.push('@全体')
        break
      case 'face':
      case 'market_face':
        parts.push('[表情]')
        break
      case 'image':
        parts.push('[图片]')
        break
      case 'record':
        parts.push('[语音]')
        break
      case 'video':
        parts.push('[视频]')
        break
      case 'file':
        parts.push(
          `[文件${segment.data.file_name === '' ? '' : `: ${segment.data.file_name}`}]`,
        )
        break
      case 'forward':
        parts.push(`[合并转发 #${segment.data.forward_id}]`)
        break
      case 'light_app':
        parts.push(
          `[小程序${segment.data.app_name === '' ? '' : `: ${segment.data.app_name}`}]`,
        )
        break
      case 'xml':
        parts.push('[XML 消息]')
        break
      case 'markdown':
        parts.push(segment.data.content)
        break
      case 'reply':
        break
      default: {
        const unknown = segment as { type?: unknown }
        const type = typeof unknown.type === 'string' ? unknown.type : 'unknown'
        parts.push(`[不支持的${type}消息]`)
      }
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/** The group and sequence one reaction targets, refusing anything that is not a group message of this chat. */
function reactionTarget(message: MessageRef): {
  groupId: number
  messageSeq: number
} {
  const decoded = decodeMessageId(message.id)
  const chat = decodeChatId(message.chat.id)
  if (message.chat.type !== 'group' || chat?.scene !== 'group') {
    throw new PlatformError(
      'invalid',
      'milky: reactions are only available in group chats',
      { published: 'no' },
    )
  }
  if (
    decoded === undefined ||
    decoded.scene !== 'group' ||
    !idNamesChat(decoded.scene, decoded.peerId, chat)
  ) {
    throw new PlatformError(
      'invalid',
      `milky: "${message.id}" is not a message of group "${message.chat.id}"`,
      { published: 'no' },
    )
  }
  return { groupId: chat.peerId, messageSeq: decoded.messageSeq }
}

/**
 * Parse the adapter's `<reaction_type>|<reaction_id>` reaction encoding; a bare value is a QQ face id.
 * @param emoji - reaction the host asked for.
 * @returns the protocol reaction type and id.
 * @throws PlatformError `invalid` for an unknown reaction type prefix.
 */
export function parseReaction(emoji: string): {
  type: 'face' | 'emoji'
  id: string
} {
  const index = emoji.indexOf('|')
  if (index < 0) return { type: 'face', id: emoji }
  const type = emoji.slice(0, index)
  if (type !== 'face' && type !== 'emoji') {
    throw new PlatformError(
      'invalid',
      `milky: "${emoji}" does not name a reaction type (expected face|<id> or emoji|<id>)`,
      { published: 'no' },
    )
  }
  return { type, id: emoji.slice(index + 1) }
}

/**
 * Add one group reaction.
 * @param internal - platform API client.
 * @param message - the reacted message.
 * @param emoji - `<reaction_type>|<reaction_id>`, or a bare face id.
 */
export async function createReaction(
  internal: Internal,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  const { groupId, messageSeq } = reactionTarget(message)
  const reaction = parseReaction(emoji)
  await internal.sendGroupMessageReaction(
    groupId,
    messageSeq,
    reaction.id,
    reaction.type,
    true,
  )
}

/**
 * Remove one group reaction.
 * @param internal - platform API client.
 * @param message - the reacted message.
 * @param emoji - `<reaction_type>|<reaction_id>`, or a bare face id.
 */
export async function deleteReaction(
  internal: Internal,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  const { groupId, messageSeq } = reactionTarget(message)
  const reaction = parseReaction(emoji)
  await internal.sendGroupMessageReaction(
    groupId,
    messageSeq,
    reaction.id,
    reaction.type,
    false,
  )
}
