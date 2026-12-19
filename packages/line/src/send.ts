/**
 * Outbound: one push request per draft, and the member pages `im_members` reads.
 *
 * LINE has no reply API the DSH pipeline could use — a reply token lives one minute and is single-use, while a turn may
 * run for minutes — so every send is a push. The reply token is still kept in the inbound referrer for a plugin that
 * calls `bot.internal.replyMessage` itself.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  MembersPage,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { parseChatId } from './decode.ts'
import { refuseThreadChat, type LinePayload } from './modes/shared.ts'
import type { Internal } from './types/internal.ts'

/** Everything `sendPayload` and `members` need from the adapter. */
export interface LineSendDeps {
  readonly internal: Internal
}

/**
 * Send one serialized payload and report the parts the platform created.
 *
 * A refused push is a request-level failure: LINE has no partial send, and it documents that a request answered with an
 * error sent nothing.
 *
 * @param deps - the adapter's API surface.
 * @param payload - one push body.
 * @param _target - the chat the payload goes to; the recipient already rides `payload.to`.
 * @param _ctx - the core send context; this adapter keeps no per-part state.
 * @returns the published part; its `aliases` are the remaining message ids of the same request.
 * @throws PlatformError `invalid` when the answer carries no `sentMessages`, with an unknown outcome.
 */
export async function sendPayload(
  deps: LineSendDeps,
  payload: LinePayload,
  target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  const answer = await deps.internal.pushMessage({
    to: payload.to,
    messages: payload.messages,
  })
  const sent = answer.sentMessages ?? []
  const [head, ...rest] = sent
  if (head === undefined) {
    // The request reached the platform and was accepted, but no message id came back: the outcome is not "unpublished".
    throw new PlatformError(
      'invalid',
      'line: pushMessage answered without sentMessages',
      { published: 'unknown' },
    )
  }
  return {
    id: head.id,
    kind: 'message',
    time: Date.now(),
    ...(rest.length === 0
      ? {}
      : { aliases: rest.map((message) => message.id) }),
    // The quote tokens of this request are how a later reply can quote one of its own messages.
    raw: {
      ids: sent.map((message) => message.id),
      quoteTokens: sent.map((message) => message.quoteToken),
    },
  }
}

/**
 * One page of the members of a chat.
 *
 * A group or a room lists its member ids through the platform; a direct chat's only member is the peer, which the
 * `chat.id` already names. Names are not filled in: the platform wants one profile request per member, and that
 * request is refused for a user who has not agreed to the Official Accounts Terms of Use.
 *
 * @param deps - the adapter's API surface.
 * @param chat - the chat to list.
 * @param cursor - the previous page's `next` token, valid for 24 hours.
 * @param _limit - unused; the platform fixes the page size at 100 and the host truncates the answer.
 * @returns one page of member ids.
 */
export async function members(
  deps: LineSendDeps,
  chat: ChatRef,
  cursor?: string,
  _limit?: number,
): Promise<MembersPage> {
  const address = parseChatId(chat.id)
  if (address.kind === 'user') return { data: [{ id: address.id }] }
  const query = cursor === undefined ? undefined : { start: cursor }
  const answer =
    address.kind === 'group'
      ? await deps.internal.getGroupMembersIds(address.id, query)
      : await deps.internal.getRoomMembersIds(address.id, query)
  return {
    data: answer.memberIds.map((id) => ({ id })),
    ...(answer.next === undefined ? {} : { next: answer.next }),
  }
}
