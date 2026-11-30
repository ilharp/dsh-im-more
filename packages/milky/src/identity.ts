/** Bot identity: `get_login_info` must name the configured QQ account, and the endpoint version is reported, not trusted. */

import type { User } from '@deepseek-ai/cordis-plugin-im-core'
import { MilkyIdentityError } from './errors.ts'
import type { GetImplInfoOutput, GetLoginInfoOutput } from './types/schema.ts'

/**
 * Verify a `get_login_info` answer against the configured account.
 * @param selfId - configured QQ number.
 * @param login - `get_login_info` result.
 * @returns the bot's own user.
 * @throws MilkyIdentityError when the endpoint is logged into another account.
 */
export function verifyIdentity(
  selfId: string,
  login: GetLoginInfoOutput,
): User {
  const actual = String(login.uin)
  if (actual !== selfId) {
    throw new MilkyIdentityError(
      `milky: the endpoint is logged into account ${actual}, but this adapter is configured for ${selfId}`,
    )
  }
  return { id: actual, name: login.nickname }
}

/**
 * Whether the endpoint implements the Milky major version this adapter targets.
 * @param version - `milky_version` of `get_impl_info`.
 * @returns true for a `1.x` implementation.
 */
export function implementsMilky1(version: string): boolean {
  return /^1\./.test(version)
}

/**
 * Describe one `get_impl_info` answer for a warning about an unexpected version.
 * @param info - `get_impl_info` result.
 * @returns the diagnostic line.
 */
export function versionWarning(info: GetImplInfoOutput): string {
  return `milky: the endpoint implements Milky ${info.milky_version} (${info.impl_name} ${info.impl_version}); this adapter targets 1.x`
}
