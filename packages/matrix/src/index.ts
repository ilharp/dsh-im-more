/**
 * `@im-more/dsh-matrix` — registers the `matrix` platform with the
 * official IM connector. Each bot starts one Matrix Application Service
 * adapter instance (`matrix:<appId>`); the WebUI of `dsh-im-more` manages its
 * bots.
 *
 * Contract:
 * - **Options.** The bot record carries the Application Service user ID
 *   (`@<localpart>:<server name>`, the descriptor's primary field), the
 *   Homeserver endpoint, and the inbound route / auto-join switches. The
 *   adapter's `host` and `id` derive from parsing the user ID; the display
 *   name and avatar stay at the adapter's defaults.
 * - **Secret.** The bot's JSON secret holds the registration's `as_token`
 *   and `hs_token`.
 * - **Readiness.** Both tokens only matter once the Homeserver pushes the
 *   first transaction into the profile's web server, so the check cannot
 *   confirm them without a live callback and answers `unknown`; enabling
 *   the bot and watching the connection status is the confirmation.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-im-connector'
import {
  assertPrimaryMatchesAppId,
  defineImMorePlatform,
  readinessUnknown,
  requiredSecretValue,
} from 'dsh-im-more/shared'
import type { ThreadScope } from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { MatrixBot } from './bot.ts'

/** The Application Service user ID a bot record carries: `@<localpart>:<server name>`. */
const USER_ID_PATTERN = /^@([A-Za-z0-9._=+\/-]+):(.+)$/

/** The two parts of a valid Application Service user ID. */
interface UserIdParts {
  /** The adapter's `id`: the virtual user's localpart. */
  readonly localpart: string
  /** The adapter's `host`: the user ID's server name. */
  readonly serverName: string
}

/**
 * Split a valid Application Service user ID into its localpart and server name.
 * @param appId - the bot record's `appId`.
 * @returns the localpart and the server name of the user ID.
 * @throws when the user ID is not `@<localpart>:<server name>`.
 */
function userIdParts(appId: string): UserIdParts {
  const match = USER_ID_PATTERN.exec(appId)
  if (match === null) {
    throw new Error(
      'The application-service user id must be "@<localpart>:<server>".',
    )
  }
  return { localpart: match[1] ?? '', serverName: match[2] ?? '' }
}

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: MatrixBot,
  satoriId: (appId) => `matrix:${appId}`,
  validateAppId({ bot }) {
    userIdParts(bot.appId)
  },
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    const { localpart, serverName } = userIdParts(bot.appId)
    return {
      endpoint: String(options.endpoint),
      host: serverName,
      id: localpart,
      asToken: requiredSecretValue(secret, descriptor, 'asToken'),
      hsToken: requiredSecretValue(secret, descriptor, 'hsToken'),
      path: String(options.path ?? '/matrix'),
      autoJoin: options.autoJoin !== false,
      threadScope: options.threadScope as ThreadScope,
    }
  },
  async check() {
    return readinessUnknown(
      'Application-service credentials can only be confirmed once the homeserver callback is live; check the bot state in the list.',
    )
  },
})

export const name = 'im-more-matrix-connector'
export const inject = ['imConnector']

/**
 * Register the `matrix` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(matrix)',
  )
}
