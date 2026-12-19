/**
 * Outbound calls: one segment message (`send_group_message` / `send_private_message`), one file upload to the QQ file
 * area (`upload_group_file` / `upload_private_file`), and the two deletion paths (`recall_*_message`,
 * `delete_group_file`).
 *
 * Milky's `OutgoingSegment` has no file type, so a `<file>` is not a chat message at all: it is a real upload that
 * returns a `file_id`, and the sent part carries `<scene>:<peer>:file:<file_id>` with `kind: 'file'`.
 */

import {
  PlatformError,
  type MessageHandle,
  type SendContext,
  type SentPart,
  type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import {
  decodeChatId,
  decodeFilePartId,
  decodeMessageId,
  filePartIdOf,
  idNamesChat,
  messageIdOf,
} from './ids.ts'
import type { Internal } from './internal.ts'
import type { MilkyPayload } from './modes/text.ts'

/** Everything `sendPayload` / `deletePart` need from the adapter. */
export interface MilkySendDeps {
  readonly internal: Internal
}

/**
 * Refuse a thread-chat target; Milky has no thread chats.
 * @param target - the outbound target.
 * @throws PlatformError `invalid` with `published: 'no'`.
 */
export function refuseThreadChat(target: Pick<Target, 'chat'>): void {
  if (target.chat.type === 'thread') {
    throw new PlatformError(
      'invalid',
      `milky: thread chats are not enabled (chat "${target.chat.id}")`,
      { published: 'no' },
    )
  }
}

/** The chat a payload names, refusing an id this adapter did not write. */
function chatOf(chatId: string) {
  const chat = decodeChatId(chatId)
  if (chat === undefined) {
    throw new PlatformError(
      'invalid',
      `milky: "${chatId}" is not a milky chat id (expected group:, private: or temporary:)`,
      { published: 'no' },
    )
  }
  return chat
}

/**
 * Send one serialized payload.
 *
 * @param deps - adapter services.
 * @param payload - the serialized draft.
 * @param target - the chat the payload goes to.
 * @param ctx - core send context (cancellation, part index).
 * @returns the published part.
 */
export async function sendPayload(
  deps: MilkySendDeps,
  payload: MilkyPayload,
  target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  const chat = chatOf(payload.chatId)
  if (payload.kind === 'file') {
    const response =
      chat.scene === 'group'
        ? await deps.internal.uploadGroupFile(
            chat.peerId,
            undefined,
            payload.uri,
            payload.name,
          )
        : await deps.internal.uploadPrivateFile(
            chat.peerId,
            payload.uri,
            payload.name,
          )
    const fileId = response?.file_id
    if (typeof fileId !== 'string' || fileId === '') {
      // The upload may well have happened; only its receipt is unusable.
      throw new PlatformError(
        'invalid',
        'milky: the file upload answered without a file_id',
        { published: 'unknown' },
      )
    }
    return {
      id: filePartIdOf(chat.scene, chat.peerId, fileId),
      kind: 'file',
      time: Date.now(),
    }
  }
  const response =
    chat.scene === 'group'
      ? await deps.internal.sendGroupMessage(chat.peerId, payload.segments)
      : await deps.internal.sendPrivateMessage(chat.peerId, payload.segments)
  const messageSeq = response?.message_seq
  if (typeof messageSeq !== 'number' || !Number.isSafeInteger(messageSeq)) {
    throw new PlatformError(
      'invalid',
      'milky: the send answered without a message_seq',
      { published: 'unknown' },
    )
  }
  return {
    id: messageIdOf(chat.scene, chat.peerId, messageSeq),
    kind: 'message',
    time:
      typeof response?.time === 'number' ? response.time * 1000 : Date.now(),
  }
}

/**
 * Delete one published part: recall a message, or remove a group file from the file area.
 *
 * @param deps - adapter services.
 * @param part - the published part.
 * @param handle - the message handle (carries the target chat).
 */
export async function deletePart(
  deps: MilkySendDeps,
  part: SentPart,
  handle: MessageHandle,
): Promise<void> {
  const chat = chatOf(handle.target.chat.id)
  if (part.kind === 'file') {
    const decoded = decodeFilePartId(part.id)
    if (
      decoded === undefined ||
      !idNamesChat(decoded.scene, decoded.peerId, chat)
    ) {
      throw new PlatformError(
        'invalid',
        `milky: file part "${part.id}" does not belong to chat "${handle.target.chat.id}"`,
        { published: 'no' },
      )
    }
    if (chat.scene !== 'group') {
      // 1.3 has no endpoint that deletes a file sent to a private chat.
      throw new PlatformError(
        'invalid',
        'milky: a file uploaded to a private chat cannot be deleted',
        {
          published: 'no',
        },
      )
    }
    await deps.internal.deleteGroupFile(chat.peerId, decoded.fileId)
    return
  }
  const decoded = decodeMessageId(part.id)
  if (
    decoded === undefined ||
    !idNamesChat(decoded.scene, decoded.peerId, chat)
  ) {
    throw new PlatformError(
      'invalid',
      `milky: message part "${part.id}" does not belong to chat "${handle.target.chat.id}"`,
      { published: 'no' },
    )
  }
  if (chat.scene === 'group')
    await deps.internal.recallGroupMessage(chat.peerId, decoded.messageSeq)
  else await deps.internal.recallPrivateMessage(chat.peerId, decoded.messageSeq)
}
