/**
 * Outbound hooks: the send pipeline's payload, the reference expansion, deletion, member reads, message reads and
 * reactions.
 *
 * Zulip publishes one message with `POST /messages` and one edit does not exist in this adapter, so the core's `edit`
 * degrades to recall-and-resend. A quoted reply is expanded here rather than in `serialize`: the mode is synchronous,
 * and reading the quoted message's `raw_content` needs a request.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  InboundMessage,
  MembersPage,
  MessageHandle,
  MessageRef,
  SendContext,
  SentPart,
  Target,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { ZulipBot } from './bot.ts'
import { decodeMessage } from './decode.ts'
import { byStreamTopicUrl, refuseThreadChat } from './modes/shared.ts'
import type { ZulipPayload } from './modes/shared.ts'
import { ZulipApiError } from './request.ts'
import type { User } from './types/api.ts'

/** Rendered characters of a body, one per code point. */
function renderedLength(text: string): number {
  let length = 0
  for (const _ of text) length += 1
  return length
}

/** The server root as quote links spell it: without a trailing slash. */
function serverUrl(bot: ZulipBot): string {
  return bot.config.baseUrl.replace(/\/+$/, '')
}

/**
 * The `Said` header of a quoted reply, plus the quoted body in a `quote` fence.
 *
 * A failed read falls back to the documented degradation: the header link stays and no fence is emitted, so the reply
 * is still published and still points at the quoted message.
 *
 * @param bot - the adapter (platform API client and logger).
 * @param payload - the message being published.
 * @param quoteId - platform id of the quoted message.
 * @returns the body with the quote in front.
 */
async function expandQuote(
  bot: ZulipBot,
  payload: ZulipPayload,
  quoteId: string,
): Promise<string> {
  const near =
    payload.kind === 'stream'
      ? `${serverUrl(bot)}/${byStreamTopicUrl(
          payload.streamId,
          (await bot.resolveStreamName(payload.streamId)) ?? 'unknown',
          payload.topic,
          quoteId,
        )}`
      : undefined
  const linkLine = near === undefined ? '[Said]:' : `[Said](${near}):`
  try {
    const answer = await bot.internal.getMessage(quoteId, {
      apply_markdown: false,
    })
    const message = answer.message
    const senderName = message?.sender_full_name ?? quoteId
    const senderId =
      message?.sender_id === undefined ? '' : String(message.sender_id)
    const header = `@_**${senderName}|${senderId}** ${linkLine}`
    const raw = answer.raw_content
    if (raw === undefined || raw === '')
      return `${header}\n\n${payload.content}`
    return `${header}\n\`\`\`quote\n${raw}\n\`\`\`\n\n${payload.content}`
  } catch (error) {
    bot.ctx.logger.warn(
      'zulip: the quoted message %s could not be read: %s',
      quoteId,
      error instanceof Error ? error.message : String(error),
    )
    return `${linkLine}\n\n${payload.content}`
  }
}

/**
 * Send one serialized payload.
 *
 * @param bot - the adapter.
 * @param payload - the mode's request data.
 * @param target - the target chat, already carried by the payload.
 * @param _ctx - part index and quote, already resolved by `serialize`.
 * @returns the published part.
 */
export async function sendPayload(
  bot: ZulipBot,
  payload: ZulipPayload,
  target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  const content =
    payload.quoteId === undefined
      ? payload.content
      : await expandQuote(bot, payload, payload.quoteId)
  // The quote is expanded outside `serialize`, so this is the first point holding the exact final length.
  if (
    bot.maxMessageChars !== undefined &&
    renderedLength(content) > bot.maxMessageChars
  ) {
    throw new PlatformError(
      'limit',
      `zulip: the message body is ${renderedLength(content)} characters (max_message_length is ${bot.maxMessageChars})`,
      { published: 'no' },
    )
  }
  const answer =
    payload.kind === 'stream'
      ? await bot.internal.sendMessage({
          type: 'stream',
          to: String(payload.streamId),
          topic: payload.topic,
          content,
        })
      : await bot.internal.sendMessage({
          type: 'private',
          to: JSON.stringify(payload.userIds.map((id) => String(id))),
          content,
        })
  const id = answer.id
  if (id === undefined) {
    // The server accepted the request but answered without the new message id, so a retry could duplicate it.
    throw new PlatformError(
      'invalid',
      'zulip: POST /messages answered without a message id',
      {
        published: 'unknown',
      },
    )
  }
  return {
    id: String(id),
    kind: 'message',
    time: Date.now(),
    referrer:
      payload.kind === 'stream'
        ? {
            type: 'stream',
            messageId: String(id),
            streamId: payload.streamId,
            topic: payload.topic,
          }
        : { type: 'private', messageId: String(id) },
  }
}

/**
 * Recall one published part.
 *
 * @param bot - the adapter.
 * @param part - the part to recall.
 * @param _handle - the message the part belongs to.
 */
export async function deletePart(
  bot: ZulipBot,
  part: SentPart,
  _handle: MessageHandle,
): Promise<void> {
  await bot.internal.deleteMessage(part.id)
}

/** One user reference from a `GET /users` row; the id is what a mention addresses. */
function userRefOf(user: User): UserRef {
  const role =
    user.is_owner === true
      ? 'owner'
      : user.is_admin === true
        ? 'admin'
        : 'member'
  return {
    id: user.user_id === undefined ? '' : String(user.user_id),
    ...(user.full_name === undefined ? {} : { name: user.full_name }),
    ...(user.is_bot === undefined ? {} : { isBot: user.is_bot }),
    role,
  }
}

/**
 * List the organization's members.
 *
 * Zulip's `GET /users` is realm-level and unpaged: it is every active human and bot of the installation, not the
 * subscribers of one stream and not the participants of one direct conversation.
 *
 * @param bot - the adapter.
 * @param _chat - the chat the caller asked about; unused, because the platform list is not per chat.
 * @param _cursor - unused, because the platform list is not paged.
 * @param _limit - unused; the host applies its own member cap.
 * @returns one page of members with no cursor.
 */
export async function members(
  bot: ZulipBot,
  _chat: ChatRef,
  _cursor?: string,
  _limit?: number,
): Promise<MembersPage> {
  const answer = await bot.internal.getUsers({ client_gravatar: true })
  const data = (answer.members ?? [])
    .filter((user) => user.is_active !== false)
    .map(userRefOf)
  return { data }
}

/**
 * Read one message by its platform id.
 *
 * @param bot - the adapter.
 * @param chat - the chat the caller asked about; it is reported verbatim so the host's chat-id check holds.
 * @param id - platform message id.
 * @returns the decoded message.
 * @throws PlatformError `not-found` when the message no longer exists.
 */
export async function getMessage(
  bot: ZulipBot,
  chat: ChatRef,
  id: string,
): Promise<InboundMessage> {
  let answer: Awaited<ReturnType<typeof bot.internal.getMessage>>
  try {
    answer = await bot.internal.getMessage(id, { apply_markdown: false })
  } catch (error) {
    if (
      error instanceof ZulipApiError &&
      (error.status === 400 || error.status === 404)
    ) {
      throw new PlatformError(
        'not-found',
        `zulip: message ${id} no longer exists`,
        {
          published: 'no',
          cause: error,
        },
      )
    }
    throw error
  }
  if (answer.message === undefined) {
    throw new PlatformError(
      'not-found',
      `zulip: message ${id} no longer exists`,
      { published: 'no' },
    )
  }
  return await decodeMessage(bot, answer.message, answer.message.flags, chat)
}

/** The platform's reaction name: the caller's emoji without its surrounding colons. */
function reactionName(emoji: string): string {
  return emoji.replace(/^:+/, '').replace(/:+$/, '')
}

/**
 * Add one reaction to a published message.
 *
 * @param bot - the adapter.
 * @param message - the message to react to.
 * @param emoji - the emoji (`:thumbs_up:` or `thumbs_up`).
 */
export async function createReaction(
  bot: ZulipBot,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await bot.internal.addReaction(message.id, {
    emoji_name: reactionName(emoji),
  })
}

/**
 * Remove one reaction from a published message.
 *
 * @param bot - the adapter.
 * @param message - the message to react to.
 * @param emoji - the emoji (`:thumbs_up:` or `thumbs_up`).
 */
export async function deleteReaction(
  bot: ZulipBot,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await bot.internal.removeReaction(message.id, {
    emoji_name: reactionName(emoji),
  })
}
