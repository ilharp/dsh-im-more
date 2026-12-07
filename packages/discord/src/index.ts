/**
 * `@im-more/dsh-discord` — the Discord platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `discord` with the official IM
 * connector, plus this package's browser half (the descriptor the page renders
 * forms from). Each enabled bot of the platform runs one Discord adapter
 * instance (`discord:<appId>`), configured from the bot record.
 *
 * Contract:
 * - **Options.** A bot carries no options beside its `appId` (the bot user
 *   id); the adapter runs with its defaults for the gateway intents, the REST
 *   base URL and the tuning budgets.
 * - **Secret.** The bot's JSON secret holds the full Bot Token, sent as
 *   `Authorization: Bot <token>`.
 * - **Readiness.** `check` asks `/users/@me` with the token and compares the
 *   answer's account id with the record; a rejected token answers
 *   `credentials`, an identity mismatch `mismatch`, an unreachable or
 *   unusable API an `unknown` report. The request uses the global fetch —
 *   the adapter's own traffic keeps going through the IM-isolated `http`
 *   service.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-im-connector'
import {
  assertPrimaryMatchesAppId,
  defineImMorePlatform,
  fetchJson,
  ISSUE_CREDENTIALS,
  ISSUE_MISMATCH,
  readinessIncomplete,
  readinessIssue,
  readinessReady,
  readinessUnknown,
  requiredSecretValue,
} from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { DiscordBot } from './bot.ts'

/** The REST origin the readiness check asks; the adapter's `apiBaseUrl` default. */
const REST_ORIGIN = 'https://discord.com/api/v10'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: DiscordBot,
  satoriId: (appId) => `discord:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      token: requiredSecretValue(secret, descriptor, 'token'),
      selfId: bot.appId,
    }
  },
  async check({ bot, secret, signal }) {
    const token = requiredSecretValue(secret, descriptor, 'token')
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(`${REST_ORIGIN}/users/@me`, {
        headers: { Authorization: `Bot ${token}` },
        signal,
      })
    } catch (error) {
      return readinessUnknown(
        `Cannot reach the Discord API: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (answer.status === 401) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          'Discord rejected the Bot Token (HTTP 401).',
        ),
      ])
    }
    const user = answer.json as { id?: unknown } | undefined
    const rawId = user?.id
    const id =
      typeof rawId === 'string' || typeof rawId === 'number'
        ? String(rawId)
        : undefined
    if (answer.status !== 200 || id === undefined) {
      return readinessUnknown(
        `The Discord API answered HTTP ${answer.status} instead of the bot account.`,
      )
    }
    if (id !== bot.appId) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_MISMATCH,
          `/users/@me returned account ${id}, but the bot record carries ${bot.appId}.`,
        ),
      ])
    }
    return readinessReady()
  },
})

export const name = 'im-more-discord-connector'
export const inject = ['imConnector']

/**
 * Register the `discord` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(discord)',
  )
}
