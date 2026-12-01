/**
 * Identity: the bot id comes from the configured `selfId`, and every identity read must agree with it.
 *
 * Discord has no second source of truth like Telegram's token prefix, so `selfId` is the configuration, and the
 * `/users/@me` answer plus the `Ready` event are the checks that the token belongs to that account.
 */

import type { User as UserRef } from '@deepseek-ai/cordis-plugin-im-core'
import { DiscordIdentityError } from './errors.ts'
import type { User } from './types/user.ts'

/**
 * The bot identity one Discord user object describes.
 * @param user - the `User` of a `Ready` event or a `/users/@me` answer.
 * @returns the identity the host stores on the bot.
 */
export function decodeSelf(user: User): UserRef {
  const name = user.global_name ?? user.username
  return { id: user.id, name, isBot: true }
}

/**
 * Verify that a Discord account is the configured bot.
 * @param selfId - `config.selfId`.
 * @param user - the account Discord reported.
 * @returns the same user object, for convenience.
 * @throws DiscordIdentityError when the token belongs to another account.
 */
export function verifyIdentity(selfId: string, user: User): User {
  if (String(user.id) !== selfId) {
    throw new DiscordIdentityError(
      `discord: the token belongs to account ${String(user.id)}, but this adapter is configured for ${selfId}`,
    )
  }
  return user
}
