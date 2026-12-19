/**
 * Thread-chat addressing of the Telegram adapter.
 *
 * A Telegram forum topic (and a private-chat topic in `thread` mode) is a
 * child `thread` chat under its enclosing peer. Outbound requests always
 * address the parent peer and pass the topic id as `message_thread_id`.
 */
import {
  isThreadChat,
  parentChatOf,
  PlatformError,
  type ChatRef,
  type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { ThreadScope } from 'dsh-im-more/shared'

/**
 * Parse a Telegram marked peer id into a safe non-zero integer.
 * @param raw - raw chat id string.
 * @returns the marked peer id, or `undefined` when it is not a Telegram chat id.
 */
export function parsePeerId(raw: string): number | undefined {
  if (!/^-?[1-9]\d*$/.test(raw)) return undefined
  const id = Number(raw)
  return Number.isSafeInteger(id) && id !== 0 ? id : undefined
}

/**
 * Parse a Telegram forum topic id into a positive safe integer.
 * @param raw - raw topic id string.
 * @returns the topic id, or `undefined` when it is not a canonical positive integer.
 */
export function parseTopicId(raw: string): number | undefined {
  if (!/^[1-9]\d*$/.test(raw)) return undefined
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/**
 * The topic id of a target, or `undefined` outside a thread chat.
 *
 * `thread` chats under a group parent are always addressable (forum topics
 * keep their own chat in both `threadScope` modes). A direct-parent thread
 * chat is only addressable while `threadScope` is `thread`.
 *
 * @param scope - the adapter's `threadScope`.
 * @param target - the target chat.
 * @returns the Telegram topic id, or `undefined` for a non-thread chat.
 * @throws PlatformError `invalid` for a malformed, nested or disabled thread target.
 */
export function threadIdOf(
  scope: ThreadScope,
  target: Pick<Target, 'chat'>,
): number | undefined {
  const chat = target.chat
  if (chat.type !== 'thread') return undefined
  if (!isThreadChat(chat)) {
    throw new PlatformError(
      'invalid',
      `telegram: thread chat "${chat.id}" is missing its parent chat or rootMessageId`,
      { published: 'no' },
    )
  }
  const parent = parentChatOf(chat)
  if (parent.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `telegram: nested thread chat "${chat.id}" is not supported`,
      { published: 'no' },
    )
  }
  if (parent.type !== 'group' && parent.type !== 'direct') {
    throw new PlatformError(
      'invalid',
      `telegram: thread chat "${chat.id}" has an unsupported parent type "${parent.type}"`,
      { published: 'no' },
    )
  }
  if (parent.type === 'direct' && scope !== 'thread') {
    throw new PlatformError(
      'invalid',
      `telegram: direct-message thread chat "${chat.id}" is not enabled while threadScope is "chat"`,
      { published: 'no' },
    )
  }
  if (parsePeerId(parent.id) === undefined) {
    throw new PlatformError(
      'invalid',
      `telegram: "${parent.id}" is not a Telegram chat id`,
      { published: 'no' },
    )
  }
  const id = parseTopicId(chat.rootMessageId)
  if (id === undefined) {
    throw new PlatformError(
      'invalid',
      `telegram: "${chat.rootMessageId}" is not a Telegram forum topic id`,
      { published: 'no' },
    )
  }
  return id
}

/**
 * The Telegram chat id of a target chat: the enclosing parent peer for a
 * thread chat, otherwise the chat itself.
 * @param chat - the target chat.
 * @returns the platform chat id.
 * @throws PlatformError `invalid` for a thread chat without its parent.
 */
export function chatIdOf(chat: ChatRef): string {
  if (chat.type === 'thread' && !isThreadChat(chat)) {
    throw new PlatformError(
      'invalid',
      `telegram: thread chat "${chat.id}" is missing its parent chat or rootMessageId`,
      { published: 'no' },
    )
  }
  return parentChatOf(chat).id
}
