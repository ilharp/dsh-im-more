/**
 * Outbound: one `message/send` per draft, one recall per published part, and the member read of `im_members`.
 *
 * The answer is an HTTP 200 envelope whose `errcode` the transport has already checked, so what is left here is the part
 * the platform reports without failing: a recipient that does not exist (`invaliduser`), one that exists but has no
 * licence (`unlicenseduser`) and an accepted request that returned no `msgid`. Reporting any of those as a success would
 * tell the host a message was delivered when the platform dropped it.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  MembersPage,
  SendContext,
  SentPart,
  Target,
  MessageHandle,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Config } from './config.ts'
import type { Internal } from './internal.ts'
import { refuseThreadChat, type WecomPayload } from './modes/shared.ts'

/** Everything `sendPayload`, `deletePart` and `members` need from the adapter. */
export interface WecomSendDeps {
  readonly internal: Internal
  readonly config: Config
}

/** One `|`-separated recipient list of a send answer, as a set of userids. */
function listOf(value: string | undefined): string[] {
  if (value === undefined) return []
  return value
    .split('|')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/** The media id a payload carries, when the payload is a media message. */
function mediaIdOf(payload: WecomPayload): string | undefined {
  switch (payload.msgtype) {
    case 'markdown':
    case 'template_card':
      return undefined
    case 'image':
      return payload.image.media_id
    case 'voice':
      return payload.voice.media_id
    case 'video':
      return payload.video.media_id
    case 'file':
      return payload.file.media_id
  }
}

/**
 * Send one serialized payload and report the part the platform created.
 *
 * @param deps - the adapter's API surface.
 * @param payload - one `message/send` body.
 * @param target - the chat the payload goes to; its id is the `touser` recipient as well.
 * @param ctx - core send context: `quote` is present on every part, and only part 0 records it.
 * @returns the published part.
 * @throws PlatformError when the one addressee was skipped, or when the answer carried no `msgid`.
 */
export async function sendPayload(
  deps: WecomSendDeps,
  payload: WecomPayload,
  target: Target,
  ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  const answer = await deps.internal.messageSend(payload)
  const recipient = target.chat.id
  if (listOf(answer.invaliduser).includes(recipient)) {
    // `errcode` was 0 and the message went to nobody: the one addressee is not in the application's visible range.
    throw new PlatformError(
      'not-found',
      `wecom: ${recipient} does not exist or is outside the application's visible range`,
      { published: 'no', code: 'invaliduser' },
    )
  }
  if (listOf(answer.unlicenseduser).includes(recipient)) {
    throw new PlatformError(
      'permission',
      `wecom: ${recipient} has no licence for the application`,
      { published: 'no', code: 'unlicenseduser' },
    )
  }
  const msgid = answer.msgid
  if (msgid === undefined || msgid === '') {
    // The platform accepted the request but returned no id: the message may be there, with nothing left to recall it by.
    throw new PlatformError(
      'invalid',
      'wecom: message/send answered without a msgid',
      { published: 'unknown' },
    )
  }
  const mediaId = mediaIdOf(payload)
  return {
    id: msgid,
    kind: 'message',
    time: Date.now(),
    referrer: {
      userId: recipient,
      msgId: msgid,
      ...(ctx.index === 0 && ctx.quote !== undefined
        ? { quotedMessageId: ctx.quote }
        : {}),
    },
    raw: {
      msgtype: payload.msgtype,
      ...(mediaId === undefined ? {} : { mediaId }),
      ...(payload.msgtype === 'template_card'
        ? { taskId: payload.template_card.task_id }
        : {}),
      ...(answer.response_code === undefined
        ? {}
        : { responseCode: answer.response_code }),
    },
  }
}

/**
 * Recall one published message.
 *
 * The core only calls this inside the 24-hour window of `limit.delete.window`, and logs a refusal as a warning rather
 * than failing the caller.
 *
 * @param deps - the adapter's API surface.
 * @param part - the published part, whose id is the platform `msgid`.
 * @param _handle - unused; a recall addresses the message id alone.
 */
export async function deletePart(
  deps: WecomSendDeps,
  part: SentPart,
  _handle: MessageHandle,
): Promise<void> {
  await deps.internal.messageRecall({ msgid: part.id })
}

/**
 * The members of one chat.
 *
 * A direct chat is the application's only conversation kind, and its one other person is the peer the chat id already
 * names; the profile request fills in the display name the callback does not carry. A userid the application may not see
 * answers `40003`, which reaches the caller as `not-found`.
 *
 * @param deps - the adapter's API surface.
 * @param chat - the chat to list.
 * @param _cursor - unused; a direct chat is a single page.
 * @param _limit - unused; a direct chat has one member.
 * @returns one page with the peer.
 */
export async function members(
  deps: WecomSendDeps,
  chat: ChatRef,
  _cursor?: string,
  _limit?: number,
): Promise<MembersPage> {
  const answer = await deps.internal.userGet({ userid: chat.id })
  return {
    data: [
      {
        id:
          answer.userid === undefined || answer.userid === ''
            ? chat.id
            : answer.userid,
        ...(answer.name === undefined ? {} : { name: answer.name }),
        isBot: false,
      },
    ],
  }
}
