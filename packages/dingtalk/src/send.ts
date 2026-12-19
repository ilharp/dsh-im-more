/**
 * Outbound calls: one serialized payload becomes one platform message, and one published part becomes one recall.
 *
 * A group message posts to `groupMessages/send` with the open conversation id; a single chat posts to
 * `oToMessages/batchSend` with the recipient's staff id. The response's `processQueryKey` is the only handle a recall
 * accepts, so a send answer without one is reported as an unknown outcome rather than an unpublished one.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  MessageHandle,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Config } from './config.ts'
import { refuseThreadChat, type DingtalkPayload } from './modes/shared.ts'
import type { Internal } from './internal.ts'

/** Everything `sendPayload` / `deletePart` need from the adapter. */
export interface DingtalkSendDeps {
  readonly internal: Internal
  readonly config: Config
}

/** The platform message id of one payload, for the diagnostic record kept in `SentPart.raw`. */
function mediaIdOf(payload: DingtalkPayload): string | undefined {
  switch (payload.kind) {
    case 'text':
      return undefined
    case 'image':
      return payload.msgParam.photoURL
    case 'audio':
    case 'file':
      return payload.msgParam.mediaId
    case 'video':
      return payload.msgParam.videoMediaId
  }
}

/** The published part of one platform message. */
function partOf(
  payload: DingtalkPayload,
  processQueryKey: string | undefined,
  referrer: Record<string, string>,
): SentPart {
  // The request already reached the platform, so an answer without a processQueryKey is a published outcome, not a
  // refusal: the message may be on the platform with no handle left to recall it by.
  if (processQueryKey === undefined || processQueryKey === '') {
    throw new PlatformError(
      'invalid',
      'dingtalk: the send answer carried no processQueryKey',
      { published: 'unknown' },
    )
  }
  const mediaId = mediaIdOf(payload)
  return {
    id: processQueryKey,
    kind: 'message',
    time: Date.now(),
    referrer,
    raw: {
      msgKey: payload.msgKey,
      ...(mediaId === undefined ? {} : { mediaId }),
    },
  }
}

/**
 * The adapter context one published part reports.
 *
 * The platform has no quoted reply, so the id of the quoted message is recorded for diagnostics only (never rendered).
 *
 * @param conversation - the conversation fields of the send answer.
 * @param ctx - core send context: `quote` is present on every part, and only part 0 records it.
 * @returns the referrer of the published part.
 */
function referrerOf(
  conversation: Record<string, string>,
  ctx: SendContext,
): Record<string, string> {
  return {
    ...conversation,
    ...(ctx.index === 0 && ctx.quote !== undefined
      ? { quotedMessageId: ctx.quote }
      : {}),
  }
}

/**
 * Send one serialized payload.
 *
 * @param deps - adapter services.
 * @param payload - the serialized draft.
 * @param target - the chat the payload goes to.
 * @param ctx - core send context (part index, cancellation, quote).
 * @returns the published part.
 */
export async function sendPayload(
  deps: DingtalkSendDeps,
  payload: DingtalkPayload,
  target: Target,
  ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  const msgParam = JSON.stringify(payload.msgParam)
  const robotCode = deps.config.appkey
  if (target.chat.type === 'direct') {
    const answer = await deps.internal.batchSendOTO({
      robotCode,
      userIds: [target.chat.id],
      msgKey: payload.msgKey,
      msgParam,
    })
    const invalid = answer.invalidStaffIdList ?? []
    if (invalid.length > 0) {
      throw new PlatformError(
        'invalid',
        `dingtalk: the recipient cannot receive a robot message (${invalid.join(', ')})`,
        { published: 'no', code: 'invalidStaffIdList' },
      )
    }
    const flowControlled = answer.flowControlledStaffIdList ?? []
    if (flowControlled.length > 0) {
      throw new PlatformError(
        'rate-limit',
        `dingtalk: the recipient is flow-controlled (${flowControlled.join(', ')})`,
        { published: 'no', code: 'flowControlledStaffIdList' },
      )
    }
    return partOf(
      payload,
      answer.processQueryKey,
      referrerOf({ conversationType: '1', userId: target.chat.id }, ctx),
    )
  }
  // The platform has no topic concept; a `topic` chat is a group chat with a thread id nothing here produces.
  const answer = await deps.internal.orgGroupSend({
    robotCode,
    openConversationId: target.chat.id,
    msgKey: payload.msgKey,
    msgParam,
  })
  return partOf(
    payload,
    answer.processQueryKey,
    referrerOf(
      { conversationType: '2', openConversationId: target.chat.id },
      ctx,
    ),
  )
}

/**
 * Recall one published message.
 *
 * The recall answers with the ids it accepted; an answer that does not list this part means the message was already
 * recalled, expired past the window, or is not the robot's.
 *
 * @param deps - adapter services.
 * @param part - the published part.
 * @param handle - the message handle (carries the target chat).
 */
export async function deletePart(
  deps: DingtalkSendDeps,
  part: SentPart,
  handle: MessageHandle,
): Promise<void> {
  const robotCode = deps.config.appkey
  if (handle.target.chat.type === 'direct') {
    const answer = await deps.internal.batchRecallOTO({
      robotCode,
      processQueryKeys: [part.id],
    })
    if (!(answer.successResult ?? []).includes(part.id)) {
      throw new PlatformError(
        'not-found',
        `dingtalk: the recall did not accept ${part.id}`,
        { published: 'no' },
      )
    }
    return
  }
  const answer = await deps.internal.orgGroupRecall({
    robotCode,
    openConversationId: handle.target.chat.id,
    processQueryKeys: [part.id],
  })
  if (!(answer.successResult ?? []).includes(part.id)) {
    throw new PlatformError(
      'not-found',
      `dingtalk: the recall did not accept ${part.id}`,
      { published: 'no' },
    )
  }
}
