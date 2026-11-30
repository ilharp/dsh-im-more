import type { AccountInfo, Internal } from './types.ts'

/** The configured `selfId` and the account the implementation reports disagree. */
export class OneBotIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OneBotIdentityError'
  }
}

/**
 * Compare `get_login_info.user_id` with the configured account.
 *
 * A mismatch is a configuration error: reconnecting cannot change it, so the caller stops the reconnect loop instead
 * of retrying.
 *
 * @param internal - the account's action client.
 * @param selfId - the configured account.
 * @returns the login info of the matching account.
 * @throws OneBotIdentityError when the implementation reports another account.
 */
export async function verifyIdentity(
  internal: Internal,
  selfId: string,
): Promise<AccountInfo> {
  const info = await internal.getLoginInfo()
  const actual = String(info.user_id)
  if (actual !== selfId) {
    throw new OneBotIdentityError(
      `onebot: selfId is configured as ${selfId} but the implementation reports account ${actual}; fix selfId and restart`,
    )
  }
  return info
}
