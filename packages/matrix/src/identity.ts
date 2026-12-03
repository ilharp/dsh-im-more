/**
 * Application Service identity: register the virtual user with `m.login.application_service`, fall back to login when
 * the homeserver reports `M_USER_IN_USE` (the normal case after the first start), check the answered `user_id`, read
 * the profile and write the configured display name / avatar.
 *
 * The AS user has no password and no second login entry, so the returned user access token is the only credential the
 * Client-Server calls carry.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { User } from '@deepseek-ai/cordis-plugin-im-core'
import type { MatrixBot } from './bot.ts'
import type { Config } from './config.ts'
import { MatrixApiError } from './errors.ts'
import { internalMediaSource } from './media.ts'
import type { User as MatrixUser } from './types.ts'

/** The virtual user id of the configured localpart. */
export function matrixUserId(config: Config): string {
  return `@${config.id}:${config.host}`
}

/** The response of a failed convenience request, recovered structurally (`ctx.http.post` throws an `HttpError`). */
function responseOf(error: unknown): Response | undefined {
  if (typeof error !== 'object' || error === null || !('response' in error))
    return undefined
  const response = (error as { response?: unknown }).response
  return response instanceof Response ? response : undefined
}

/** One JSON envelope of a failed answer. */
async function envelopeOf(
  response: Response,
): Promise<{ errcode?: string; error?: string }> {
  try {
    const parsed: unknown = await response.clone().json()
    if (typeof parsed !== 'object' || parsed === null) return {}
    const value = parsed as { errcode?: unknown; error?: unknown }
    return {
      ...(typeof value.errcode === 'string' ? { errcode: value.errcode } : {}),
      ...(typeof value.error === 'string' ? { error: value.error } : {}),
    }
  } catch {
    return {}
  }
}

/** Convert a convenience-request failure into the adapter's own error type. */
async function apiErrorOf(
  error: unknown,
  method: string,
): Promise<MatrixApiError> {
  if (error instanceof MatrixApiError) return error
  const failed = responseOf(error)
  if (failed !== undefined) {
    const body = await envelopeOf(failed)
    return new MatrixApiError(
      `matrix ${method} answered ${failed.status}${body.errcode === undefined ? '' : `: ${body.errcode}`}${body.error === undefined ? '' : ` ${body.error}`}`,
      {
        method,
        status: failed.status,
        ...(body.errcode === undefined ? {} : { errcode: body.errcode }),
        ...(body.error === undefined ? {} : { error: body.error }),
        cause: error,
      },
    )
  }
  return new MatrixApiError(`matrix ${method} request failed`, {
    method,
    cause: error,
  })
}

/**
 * Whether a failed registration means the virtual user already exists, so login is the right next step.
 * @param error - the failure of `POST /register`.
 * @returns true for a 400 `M_USER_IN_USE` (or a 400 without an envelope, which some homeservers send).
 */
async function isUserInUse(error: unknown): Promise<boolean> {
  const failed = responseOf(error)
  if (failed === undefined || failed.status !== 400) return false
  const body = await envelopeOf(failed)
  return body.errcode === undefined || body.errcode === 'M_USER_IN_USE'
}

/** Read the avatar bytes with the platform's own content type. */
async function downloadAvatar(
  ctx: Context,
  url: string,
): Promise<{ data: Uint8Array; mime: string }> {
  // `get` with an identity decoder hands back the DOM response; a refused status rejects as the HTTP service's error.
  const response = await ctx.http.get(url, { responseType: (raw) => raw })
  const type = response.headers.get('content-type')
  const data = new Uint8Array(await response.arrayBuffer())
  return {
    data,
    mime:
      type === null || type === ''
        ? 'application/octet-stream'
        : type.split(';')[0]!.trim(),
  }
}

/**
 * Establish the bot identity and store it on the adapter.
 *
 * @param bot - the adapter being connected.
 * @throws MatrixApiError when the credentials, the namespace or the answered identity are wrong.
 */
export async function establishIdentity(bot: MatrixBot): Promise<void> {
  const config = bot.config
  const selfId = bot.selfId
  let user: MatrixUser
  try {
    user = await bot.internal.register(config.id, config.asToken)
  } catch (error) {
    if (!(await isUserInUse(error)))
      throw await apiErrorOf(error, '/client/v3/register')
    try {
      user = await bot.internal.login(config.id, config.asToken)
    } catch (loginError) {
      throw await apiErrorOf(loginError, '/client/v3/login')
    }
  }
  if (user.user_id !== selfId) {
    throw new MatrixApiError(
      `matrix: the homeserver answered user_id "${user.user_id ?? ''}" instead of "${selfId}"; check the registration's users namespaces`,
      { method: '/client/v3/register' },
    )
  }
  if (user.access_token === undefined || user.access_token === '') {
    throw new MatrixApiError(
      'matrix: the homeserver answered no access_token; check as_token and the registration',
      {
        method: '/client/v3/register',
      },
    )
  }
  bot.request.setToken(user.access_token)

  if (config.name !== undefined && config.name !== null && config.name !== '') {
    await bot.internal.setDisplayName(selfId, config.name)
  }
  if (
    config.avatar !== undefined &&
    config.avatar !== null &&
    config.avatar !== ''
  ) {
    const { data, mime } = await downloadAvatar(bot.ctx, config.avatar)
    await bot.internal.setAvatar(selfId, Buffer.from(data), mime)
  }

  const profile = await bot.internal.getProfile(selfId)
  bot.user = {
    id: selfId,
    name: profile.displayname ?? config.name ?? config.id,
    ...(profile.avatar_url === undefined || profile.avatar_url === ''
      ? {}
      : {
          avatar:
            internalMediaSource(bot, profile.avatar_url) ?? profile.avatar_url,
        }),
    isBot: true,
  } satisfies User
}
