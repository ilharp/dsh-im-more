/**
 * Identity: the bot's platform user id comes from `GET /users/me`, while the configured id is derived from its email.
 *
 * The email is not compared with the answer: Zulip's `email_address_visibility` setting may return a different address
 * for the same account, so only `user_id` is trusted.
 */

import type { Internal } from './types/internal.ts'

/** The bot id of one configured email (`zulip:<email>`): stable across restarts, and the key the host deduplicates on. */
export function botIdFromEmail(email: string): string {
  return `zulip:${email}`
}

/** The account `GET /users/me` reported. */
export interface ZulipIdentity {
  /** Platform user id of the bot, as a string. */
  userId: string
  /** Display name of the bot. */
  name: string
  isBot: boolean
}

/** `GET /users/me` answered without a user id, so the bot cannot address itself. */
export class ZulipIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZulipIdentityError'
  }
}

/**
 * Read the bot's own identity.
 *
 * @param internal - the platform API client.
 * @returns the user id and display name.
 * @throws ZulipIdentityError when the answer carries no user id.
 */
export async function verifyIdentity(
  internal: Internal,
): Promise<ZulipIdentity> {
  const self = await internal.getOwnUser()
  if (self.user_id === undefined) {
    throw new ZulipIdentityError(
      'zulip: GET /users/me answered without a user_id',
    )
  }
  return {
    userId: String(self.user_id),
    name: self.full_name ?? String(self.user_id),
    isBot: self.is_bot === true,
  }
}
