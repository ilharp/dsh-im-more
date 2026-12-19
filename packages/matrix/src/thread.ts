/**
 * Thread-chat addressing of the Matrix adapter.
 *
 * A Matrix thread (`m.thread`) is a child `thread` chat under its room; the
 * outbound event addresses the room and writes the thread relation with the
 * root event id.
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
 * The thread root event id of a thread-chat target, or `undefined` outside a
 * thread chat.
 *
 * @param scope - the adapter's `threadScope`.
 * @param target - the target chat.
 * @returns the thread root event id, or `undefined` for a non-thread chat.
 * @throws PlatformError `invalid` for a malformed, nested or disabled thread target.
 */
export function threadRootOfTarget(
  scope: ThreadScope,
  target: Pick<Target, 'chat'>,
): string | undefined {
  const chat = target.chat
  if (chat.type !== 'thread') return undefined
  if (!isThreadChat(chat)) {
    throw new PlatformError(
      'invalid',
      `matrix: thread chat "${chat.id}" is missing its parent chat or rootMessageId`,
      { published: 'no' },
    )
  }
  const parent = parentChatOf(chat)
  if (parent.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `matrix: nested thread chat "${chat.id}" is not supported`,
      { published: 'no' },
    )
  }
  if (scope !== 'thread') {
    throw new PlatformError(
      'invalid',
      `matrix: thread chat "${chat.id}" is not enabled while threadScope is "chat"`,
      { published: 'no' },
    )
  }
  return chat.rootMessageId
}

/**
 * The Matrix room id of a target chat: the parent room for a thread chat,
 * otherwise the chat itself.
 * @param chat - the target chat.
 * @returns the room id.
 * @throws PlatformError `invalid` for a thread chat without its parent.
 */
export function chatIdOf(chat: ChatRef): string {
  if (chat.type === 'thread' && !isThreadChat(chat)) {
    throw new PlatformError(
      'invalid',
      `matrix: thread chat "${chat.id}" is missing its parent chat or rootMessageId`,
      { published: 'no' },
    )
  }
  return parentChatOf(chat).id
}
