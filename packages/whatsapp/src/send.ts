/**
 * Outbound: one request per draft, and the two reaction hooks.
 *
 * The Cloud API answers `POST /{phoneNumberId}/messages` with `{ messages: [{ id }], contacts }`. The id is the
 * `wamid` of the published message; an answer without one means the request was accepted but its outcome cannot be
 * described, so it is reported as a platform error with an unknown outcome instead of a success.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  MessageRef,
  SendContext,
  SentPart,
  Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Internal } from './internal.ts'
import { refuseThreadChat } from './modes/shared.ts'
import type { SendMessage } from './types.ts'

/** Everything `sendPayload` and the reaction hooks need from the adapter. */
export interface WhatsappSendDeps {
  /** The business number's Graph id: the `{phoneNumberId}` of every call. */
  readonly selfId: string
  readonly internal: Internal
}

/** The media id a media request carries, when the payload is a media message. */
function mediaIdOf(payload: SendMessage): string | undefined {
  switch (payload.type) {
    case 'image':
      return payload.image?.id
    case 'audio':
      return payload.audio?.id
    case 'video':
      return payload.video?.id
    case 'document':
      return payload.document?.id
    case 'sticker':
      return payload.sticker?.id
    default:
      return undefined
  }
}

/**
 * Send one serialized payload and report the part the platform created.
 *
 * @param deps - the adapter's API surface.
 * @param payload - one request body.
 * @param _target - the chat the payload goes to; the recipient rides `payload.to`.
 * @param _ctx - the core send context; this adapter keeps no per-part state.
 * @returns the published part.
 * @throws PlatformError `invalid` when the answer carries no message id, with an unknown outcome.
 */
export async function sendPayload(
  deps: WhatsappSendDeps,
  payload: SendMessage,
  target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  refuseThreadChat(target)
  const answer = await deps.internal.sendMessage(deps.selfId, payload)
  const id = answer?.messages?.[0]?.id
  if (id === undefined || id === '') {
    // The request reached the platform and was accepted, but no message id came back: the outcome is not "unpublished".
    throw new PlatformError(
      'invalid',
      'whatsapp: sendMessage answered without a message id',
      { published: 'unknown' },
    )
  }
  const mediaId = mediaIdOf(payload)
  return {
    id,
    kind: 'message',
    time: Date.now(),
    raw: { waId: payload.to, ...(mediaId === undefined ? {} : { mediaId }) },
  }
}

/**
 * Add the reaction of the bot to one published message.
 *
 * @param deps - the adapter's API surface.
 * @param message - the message to react to.
 * @param emoji - the reaction, passed through as the payload spells it.
 */
export async function createReaction(
  deps: WhatsappSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await deps.internal.messageReaction(
    deps.selfId,
    message.chat.id,
    message.id,
    emoji,
  )
}

/**
 * Remove the reaction of the bot from one published message.
 *
 * The platform represents "no reaction" as an empty emoji on the same endpoint, so the emoji to remove is not part of
 * the request: a number holds one reaction per message, and clearing it clears whichever one it is.
 *
 * @param deps - the adapter's API surface.
 * @param message - the message to clear the reaction of.
 * @param _emoji - unused; the platform removes the single reaction a number may hold.
 */
export async function deleteReaction(
  deps: WhatsappSendDeps,
  message: MessageRef,
  _emoji: string,
): Promise<void> {
  await deps.internal.messageReaction(
    deps.selfId,
    message.chat.id,
    message.id,
    '',
  )
}
