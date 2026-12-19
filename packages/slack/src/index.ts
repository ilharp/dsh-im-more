/**
 * `@im-more/dsh-slack` — the Slack platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `slack` with the official IM
 * connector, plus this package's browser half (the descriptor the page renders
 * forms from). Each enabled bot of the platform runs one Slack adapter
 * instance (`slack:<appId>`), configured from the bot record.
 *
 * Contract:
 * - **Options.** A bot carries no options beside its `appId` (the bot user id
 *   `U…`); the connector always runs Socket Mode, and the adapter's defaults
 *   cover everything else.
 * - **Secret.** The bot's JSON secret holds the Bot Token (`xoxb-…`) and the
 *   Socket Mode App-Level Token (`xapp-…`).
 * - **Readiness.** `check` calls `auth.test` with the Bot Token; a rejected
 *   token answers `credentials`, an unreachable API an `unknown` report. The
 *   request uses the global fetch — the adapter's own traffic keeps going
 *   through the IM-isolated `http` service.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-im-connector'
import {
  assertPrimaryMatchesAppId,
  defineImMorePlatform,
  fetchJson,
  ISSUE_CREDENTIALS,
  readinessIncomplete,
  readinessIssue,
  readinessReady,
  readinessUnknown,
  requiredSecretValue,
} from 'dsh-im-more/shared'
import type { ThreadScope } from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { SlackBot } from './bot.ts'

/** The Web API origin the readiness check asks; the adapter's `apiBaseUrl` default. */
const API_ORIGIN = 'https://slack.com/api'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: SlackBot,
  satoriId: (appId) => `slack:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      selfId: bot.appId,
      botToken: requiredSecretValue(secret, descriptor, 'botToken'),
      token: requiredSecretValue(secret, descriptor, 'appToken'),
      protocol: 'ws' as const,
      threadScope: options.threadScope as ThreadScope,
    }
  },
  async check({ secret, signal }) {
    const botToken = requiredSecretValue(secret, descriptor, 'botToken')
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(`${API_ORIGIN}/auth.test`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${botToken}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        signal,
      })
    } catch (error) {
      return readinessUnknown(
        `Cannot reach the Slack API: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const result = answer.json as { ok?: unknown; error?: string } | undefined
    if (result?.ok !== true) {
      const error = result?.error
      const message =
        error === undefined
          ? 'Slack rejected the bot token.'
          : `Slack rejected the bot token: ${error}.`
      return readinessIncomplete([readinessIssue(ISSUE_CREDENTIALS, message)])
    }
    return readinessReady()
  },
})

export const name = 'im-more-slack-connector'
export const inject = ['imConnector']

/**
 * Register the `slack` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(slack)',
  )
}
