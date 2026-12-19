/**
 * Outbound hooks: the send pipeline's payload, deletion, member reads, message reads and reactions.
 *
 * Requests go through the migrated `Internal` surface, so the action names and parameter order are the upstream ones.
 * Images, records and videos travel as the source string itself; a `<file>` becomes `download_file` plus
 * `upload_group_file` / `upload_private_file`, because those actions accept only a path on the implementation's host.
 */

import {
  PlatformError,
  type ChatRef,
  type InboundMessage,
  type MembersPage,
  type MessageRef,
  type SendContext,
  type SentPart,
  type Target,
  type UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { OneBotBot } from './bot.ts'
import type { CQCode } from './cqcode.ts'
import { decodeMessage, expandForward } from './decode.ts'
import {
  GROUP_PREFIX,
  PRIVATE_PREFIX,
  refuseThreadChat,
  type OneBotPayload,
} from './modes/shared.ts'
import type { Internal } from './types.ts'

/** Everything the send hooks need from the adapter. */
export interface OneBotSendDeps {
  readonly internal: Internal
}

/** A chat id split into the action family that addresses it. */
export interface OneBotChat {
  kind: 'group' | 'private'
  id: string
}

/**
 * Split a DSH chat id into the OneBot action family and the platform id.
 * @param chat - the target chat.
 * @returns kind and raw id.
 * @throws PlatformError `invalid` for a chat id this adapter did not produce.
 */
export function chatTarget(chat: ChatRef): OneBotChat {
  if (chat.id.startsWith(GROUP_PREFIX)) {
    return { kind: 'group', id: chat.id.slice(GROUP_PREFIX.length) }
  }
  if (chat.id.startsWith(PRIVATE_PREFIX)) {
    return { kind: 'private', id: chat.id.slice(PRIVATE_PREFIX.length) }
  }
  throw new PlatformError(
    'invalid',
    `onebot: chat id "${chat.id}" must start with "group:" or "private:"`,
  )
}

/** Data URI prefix of an inline image; the implementation wants the `base64://` form instead. */
const DATA_URL = /^data:([\w/.+-]+);base64,/

/**
 * Normalize one media source without fetching it.
 *
 * A `data:` URI becomes the `base64://` form the implementation decodes; every other source (an `http(s)` URL, a
 * `base64://` payload, a path) is passed through unchanged, because the implementation fetches it itself.
 *
 * @param src - the element's source.
 * @returns the string to put in the segment's `file` field.
 */
export function normalizeSource(src: string): string {
  const match = DATA_URL.exec(src)
  return match === null ? src : `base64://${src.slice(match[0].length)}`
}

/**
 * Send one serialized payload.
 * @param deps - the action client.
 * @param payload - the mode's request data.
 * @param target - the target chat.
 * @param ctx - part index, quote and options.
 * @returns the published part.
 */
export async function sendPayload(
  deps: OneBotSendDeps,
  payload: OneBotPayload,
  target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  if (payload.kind === 'file') {
    const chat = chatTarget(payload.chat)
    if (chat.kind === 'group') {
      await deps.internal.uploadGroupFile(chat.id, payload.key, payload.name)
    } else {
      await deps.internal.uploadPrivateFile(chat.id, payload.key, payload.name)
    }
    // Neither action answers with a message id, so the part carries a synthesized one the platform cannot address.
    const id = `onebot-file:${randomUUID()}`
    return {
      id,
      kind: 'file',
      time: Date.now(),
      referrer: { chatId: payload.chat.id, messageId: id },
    }
  }

  const chat = chatTarget(payload.chat)
  const segments = payload.segments as CQCode[]
  const sent: number =
    chat.kind === 'group'
      ? await deps.internal.sendGroupMsg(chat.id, segments)
      : await deps.internal.sendPrivateMsg(chat.id, segments)
  const messageId: number | undefined = sent
  if (messageId === undefined) {
    // The request reached the implementation, so the outcome is unknown rather than unpublished.
    throw new PlatformError(
      'invalid',
      'onebot: the implementation answered a send without message_id',
      { published: 'unknown' },
    )
  }
  const id = String(messageId)
  return {
    id,
    kind: 'message',
    time: Date.now(),
    referrer: { chatId: payload.chat.id, messageId: id },
  }
}

/**
 * Recall one published part.
 *
 * A file part carries a synthesized id that no platform message answers, so it is skipped instead of recalling an
 * unrelated message.
 *
 * @param deps - the action client.
 * @param part - the part to recall.
 */
export async function deletePart(
  deps: OneBotSendDeps,
  part: SentPart,
): Promise<void> {
  if (part.kind === 'file') return
  await deps.internal.deleteMsg(part.id)
}

/**
 * List the members of one group.
 * @param deps - the action client.
 * @param chat - the group chat.
 * @returns the whole member list; the standard offers no paging.
 */
export async function members(
  deps: OneBotSendDeps,
  chat: ChatRef,
): Promise<MembersPage> {
  const target = chatTarget(chat)
  if (target.kind !== 'group') {
    throw new PlatformError(
      'invalid',
      'onebot: members() is only available in a group chat',
    )
  }
  const list = await deps.internal.getGroupMemberList(target.id)
  const data: UserRef[] = list.map((member) => {
    const name = member.card || member.nickname
    return {
      id: String(member.user_id),
      ...(name === '' ? {} : { name }),
      ...(member.role === undefined ? {} : { role: member.role }),
    }
  })
  return { data }
}

/**
 * Read one message, expanding any merged forward it carries.
 * @param deps - the action client.
 * @param bot - the adapter, needed by the forward expansion.
 * @param chat - the chat the caller asked about; the answer carries no chat, so it is reused verbatim.
 * @param id - platform message id.
 * @returns the decoded message, with the same `chat.id` the caller passed.
 */
export async function getMessage(
  deps: OneBotSendDeps,
  bot: OneBotBot,
  chat: ChatRef,
  id: string,
): Promise<InboundMessage> {
  const data = await deps.internal.getMsg(id)
  return expandForward(bot, decodeMessage(bot, data, chat))
}

/**
 * Add one reaction to a published message.
 * @param deps - the action client.
 * @param message - the message to react to.
 * @param emoji - platform emoji id.
 */
export async function createReaction(
  deps: OneBotSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await deps.internal.setMsgEmojiLike(message.id, emoji, true)
}

/**
 * Remove one reaction from a published message.
 * @param deps - the action client.
 * @param message - the message to react to.
 * @param emoji - platform emoji id.
 */
export async function deleteReaction(
  deps: OneBotSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await deps.internal.setMsgEmojiLike(message.id, emoji, false)
}

/**
 * Convert a `file:` source into the local path an upload action accepts.
 * @param src - a `file:` URI.
 * @returns the filesystem path.
 */
export function localPathOf(src: string): string {
  return fileURLToPath(src)
}
