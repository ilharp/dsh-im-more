import type { BotInfoResponse } from './types/index.ts'

/** Failure to confirm the configured bot identity. */
export class LineIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LineIdentityError'
  }
}

/**
 * Verify a `getBotInfo` answer against the configured `selfId`.
 *
 * `bot.id` is fixed at construction, so the channel must be identified from configuration; this call proves the
 * token belongs to that channel instead of discovering the id from it.
 *
 * @param selfId - the configured bot user id.
 * @param info - the `GET /v2/bot/info` answer.
 * @returns the platform user id, which is `selfId`.
 */
export function verifyIdentity(selfId: string, info: BotInfoResponse): string {
  if (info.userId !== selfId) {
    throw new LineIdentityError(
      `line: selfId is ${selfId} but getBotInfo returned ${info.userId}`,
    )
  }
  return info.userId
}
