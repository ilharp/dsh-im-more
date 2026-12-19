/**
 * How a platform adapter maps thread replies onto IM chats.
 *
 * - `chat` — replies inside a thread stay in the enclosing chat.
 * - `thread` — every thread becomes its own child `ChatRef` under the chat
 *   that anchors it.
 *
 * Telegram forum topics always stay per-topic regardless of this value; only
 * private-chat topics follow it.
 */
export type ThreadScope = 'chat' | 'thread'
