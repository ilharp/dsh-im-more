/**
 * Thread-chat addressing of the Slack adapter.
 *
 * A Slack thread is a child `thread` chat under the channel or direct message
 * that anchors it; outbound requests address the parent conversation and pass
 * the thread root timestamp as `thread_ts`.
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
 * The thread root timestamp of a thread-chat target, or `undefined` outside a
 * thread chat.
 *
 * @param scope - the adapter's `threadScope`.
 * @param target - the target chat.
 * @returns the thread root timestamp, or `undefined` for a non-thread chat.
 * @throws PlatformError `invalid` for a malformed, nested or disabled thread target.
 */
export function threadTsOfTarget(
  scope: ThreadScope,
  target: Pick<Target, 'chat'>,
): string | undefined {
  const chat = target.chat
  if (chat.type !== 'thread') return undefined
  if (!isThreadChat(chat)) {
    throw new PlatformError(
      'invalid',
      `slack: thread chat "${chat.id}" is missing its parent chat or rootMessageId`,
      { published: 'no' },
    )
  }
  const parent = parentChatOf(chat)
  if (parent.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `slack: nested thread chat "${chat.id}" is not supported`,
      { published: 'no' },
    )
  }
  if (scope !== 'thread') {
    throw new PlatformError(
      'invalid',
      `slack: thread chat "${chat.id}" is not enabled while threadScope is "chat"`,
      { published: 'no' },
    )
  }
  return chat.rootMessageId
}

/**
 * The Slack conversation id of a target chat: the parent channel for a thread
 * chat, otherwise the chat itself.
 * @param chat - the target chat.
 * @returns the platform channel id.
 * @throws PlatformError `invalid` for a thread chat without its parent.
 */
export function chatIdOf(chat: ChatRef): string {
  if (chat.type === 'thread' && !isThreadChat(chat)) {
    throw new PlatformError(
      'invalid',
      `slack: thread chat "${chat.id}" is missing its parent chat or rootMessageId`,
      { published: 'no' },
    )
  }
  return parentChatOf(chat).id
}
