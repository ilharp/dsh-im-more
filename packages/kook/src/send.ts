/**
 * Outbound hooks: the send pipeline's payload, deletion, member reads and message reads.
 *
 * A channel message goes to `/message/create` (or `/message/view`, `/message/delete`); a direct one goes to the
 * upstream adapter's `/user-chat/*` routes. The two are told apart exactly as upstream tells them apart: a channel id
 * is 16–19 digits and a direct chat code is 32 hexadecimal characters, so the longer id is the direct chat.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  InboundMessage,
  MembersPage,
  MessageHandle,
  SendContext,
  SentPart,
  Target,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { KookBot } from './bot.ts'
import { decodeMessage, userRefOf } from './decode.ts'
import type { KookReferrer } from './decode.ts'
import { KOOK_LIMITS } from './modes/shared.ts'
import type { KookPayload } from './modes/shared.ts'
import { invoke } from './request.ts'
import type { KookRequest } from './request.ts'
import type {
  Channel,
  GuildUserList,
  Message as KookMessage,
  MessageReturn,
  PrivateChat,
} from './types.ts'

/** Whether a chat id names a direct chat: a `chat_code` (32 hex characters) is longer than a channel id. */
export function isDirectChannel(chatId: string): boolean {
  return chatId.length > 30
}

/** The platform path of one message operation, by chat kind. */
function pathOf(chatId: string, channel: string, direct: string): string {
  return isDirectChannel(chatId) ? direct : channel
}

/** The published part of one sent message. */
function partOf(
  receipt: MessageReturn | undefined,
  kind: string,
  target: Target,
): SentPart {
  if (receipt?.msg_id === undefined || receipt.msg_id === '') {
    // The request reached the platform, so an answer without a receipt is a published outcome, not a refusal.
    throw new PlatformError(
      'invalid',
      'kook: the platform answered without a msg_id',
      { published: 'unknown' },
    )
  }
  const referrer: KookReferrer = {
    chatId: target.chat.id,
    channelType: target.chat.type === 'group' ? 'GROUP' : 'PERSON',
    messageId: receipt.msg_id,
  }
  return {
    id: receipt.msg_id,
    kind,
    time:
      receipt.msg_timestamp === undefined ? Date.now() : receipt.msg_timestamp,
    referrer,
  }
}

/**
 * Send one serialized payload.
 *
 * @param request - endpoints for this bot.
 * @param payload - the serialized draft (`type: 9` text or `type: 10` card).
 * @param target - the chat the payload goes to.
 * @param _ctx - part index and quote, already applied by `serialize`.
 * @returns the published part.
 */
export async function sendPayload(
  request: KookRequest,
  payload: KookPayload,
  target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  // KOOK chat messages have no threads: `thread: true` has nothing to follow (ignored), an explicit id is refused.
  if (typeof target.thread === 'string') {
    throw new PlatformError('invalid', 'kook has no message threads', {
      published: 'no',
    })
  }
  const direct = isDirectChannel(target.chat.id)
  const body: Record<string, unknown> = {
    type: payload.type,
    content: payload.content,
  }
  if (direct) body.chat_code = target.chat.id
  else body.target_id = target.chat.id
  // `serialize` only puts the quote on the first part of a split message.
  if (payload.quote !== undefined) body.quote = payload.quote
  const receipt = await invoke<MessageReturn>(
    request,
    'POST',
    direct ? '/user-chat/create-msg' : '/message/create',
    body,
  )
  return partOf(receipt, payload.kind, target)
}

/**
 * Recall one published part.
 * @param request - endpoints for this bot.
 * @param part - the part to recall.
 * @param handle - the message the part belongs to, which names the chat.
 */
export async function deletePart(
  request: KookRequest,
  part: SentPart,
  handle: MessageHandle,
): Promise<void> {
  await invoke(
    request,
    'POST',
    pathOf(handle.target.chat.id, '/message/delete', '/user-chat/delete-msg'),
    { msg_id: part.id },
  )
}

/** The page number a cursor names; anything unreadable starts at the first page. */
function pageOf(cursor: string | undefined): number {
  const page = Number(cursor ?? '')
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1
}

/**
 * List the members of a chat.
 *
 * A group chat pages `/guild/user-list`; the guild id comes from `/channel/view` because the chat only knows its
 * channel. A direct chat has exactly one member, which `/user-chat/view` reports.
 *
 * @param request - endpoints for this bot.
 * @param chat - the chat the caller asked about.
 * @param cursor - page number of the previous page's `next`.
 * @param limit - page size the platform should use (at most 50).
 * @returns one page of members.
 */
export async function members(
  request: KookRequest,
  chat: ChatRef,
  cursor?: string,
  limit?: number,
): Promise<MembersPage> {
  if (isDirectChannel(chat.id)) {
    const view = await invoke<PrivateChat>(request, 'GET', '/user-chat/view', {
      chat_code: chat.id,
    })
    const target = view?.target_info
    return { data: target === undefined ? [] : [userRefOf(target)] }
  }
  const page = pageOf(cursor)
  const pageSize = Math.max(
    1,
    Math.min(limit ?? KOOK_LIMITS.membersPageSize, KOOK_LIMITS.membersPageSize),
  )
  const channel = await invoke<Channel>(request, 'GET', '/channel/view', {
    target_id: chat.id,
  })
  if (channel?.guild_id === undefined || channel.guild_id === '') {
    throw new PlatformError(
      'not-found',
      `kook: channel ${chat.id} names no guild`,
      { published: 'no' },
    )
  }
  const list = await invoke<GuildUserList>(request, 'GET', '/guild/user-list', {
    guild_id: channel.guild_id,
    page,
    page_size: pageSize,
  })
  const data: UserRef[] = list.items.map((member) => userRefOf(member))
  const total = list.meta?.page_total ?? page
  return { data, ...(page < total ? { next: String(page + 1) } : {}) }
}

/**
 * Read one message by id.
 *
 * The read answer names the channel but not its type, so the requested chat is what the decoded message reports; the
 * host verifies that its id matches the chat it asked about.
 *
 * @param request - endpoints for this bot.
 * @param bot - the adapter, needed to decode the answer.
 * @param chat - the chat the caller asked about.
 * @param id - platform message id.
 * @returns the decoded message.
 */
export async function getMessage(
  request: KookRequest,
  bot: KookBot,
  chat: ChatRef,
  id: string,
): Promise<InboundMessage> {
  const path = isDirectChannel(chat.id) ? '/user-chat/view' : '/message/view'
  // Both routes take `msg_id` for a message read; `chat_code`/`target_id` are the conversation reads.
  const raw = await invoke<KookMessage>(request, 'GET', path, { msg_id: id })
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    throw new PlatformError(
      'not-found',
      `kook: message ${id} is not in ${chat.id}`,
      { published: 'no' },
    )
  }
  return decodeMessage(bot, raw, chat)
}
