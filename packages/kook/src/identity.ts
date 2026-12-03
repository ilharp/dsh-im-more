import { KookIdentityError } from './errors.ts'
import { invoke } from './request.ts'
import type { KookRequest } from './request.ts'
import type { Self } from './types.ts'

/**
 * Verify that the bot token belongs to the configured bot.
 *
 * The token is an opaque platform-issued string, so the bot id cannot be derived from it; `selfId` is configured and
 * checked here. The host keys `ctx.bots`, `sources.bot` and the intake dedupe key on `bot.id`, so a mismatch is a
 * configuration error that reconnecting cannot fix.
 *
 * @param request - endpoints for this bot.
 * @param selfId - the configured bot user id.
 * @param signal - cancellation of the transport that asked.
 * @returns the bot's own user record.
 * @throws KookIdentityError when `/user/me` reports another account.
 */
export async function verifyIdentity(
  request: KookRequest,
  selfId: string,
  signal?: AbortSignal,
): Promise<Self> {
  const user = await invoke<Self>(request, 'GET', '/user/me', undefined, signal)
  const actual = user === undefined || user === null ? '' : String(user.id)
  if (actual !== selfId) {
    throw new KookIdentityError(
      `kook: selfId is configured as ${selfId} but the bot token belongs to ${actual === '' ? 'an unknown account' : actual}; fix selfId and restart`,
    )
  }
  return user
}
