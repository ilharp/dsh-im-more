import type { User } from './types/index.ts'

/** Failure to derive the bot identity from the configured token. */
export class TelegramIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TelegramIdentityError'
  }
}

/**
 * The bot id encoded in a Bot API token.
 * @param token - `<bot id>:<secret>`.
 * @returns the numeric bot id as text.
 */
export function botIdFromToken(token: string): string {
  const [id] = token.split(':')
  if (id === undefined || !/^\d+$/.test(id)) {
    throw new TelegramIdentityError(
      'telegram: token must look like "<bot id>:<secret>"',
    )
  }
  return id
}

/**
 * Verify a `getMe` answer against the token prefix.
 * @param token - the configured Bot API token.
 * @param user - the `getMe` result.
 * @returns the bot's numeric id.
 */
export function verifyIdentity(token: string, user: User): string {
  const expected = botIdFromToken(token)
  const actual = String(user.id)
  if (actual !== expected) {
    throw new TelegramIdentityError(
      `telegram: token belongs to bot ${expected} but getMe returned bot ${actual}`,
    )
  }
  return actual
}
