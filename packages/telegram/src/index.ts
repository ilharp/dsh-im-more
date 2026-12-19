/**
 * `@im-more/dsh-telegram` — the Telegram platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `telegram` with the official IM
 * connector, plus this package's browser half (the descriptor the page renders
 * forms from). Each enabled bot of the platform runs one Telegram adapter
 * instance (`telegram:<appId>`), configured from the bot record.
 *
 * Contract:
 * - **Options.** A bot carries no options beside its `appId` (the token's bot
 *   id); the adapter always runs polling, with the adapter's defaults for
 *   everything else.
 * - **Secret.** The bot's JSON secret holds the full Bot Token; its prefix
 *   must match the bot record's `appId`, checked at construction time so a
 *   mismatched bot fails loud with an actionable message.
 * - **Readiness.** `check` calls `getMe` with the token and verifies the
 *   answer's bot id against the record; a rejected token answers
 *   `credentials`, an identity mismatch `mismatch`, an unreachable API an
 *   `unknown` report. The request uses the global fetch — the adapter's own
 *   traffic keeps going through the IM-isolated `http` service.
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
import type { ThreadScope } from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { TelegramBot } from './bot.ts'
import { botIdFromToken } from './identity.ts'

/** The Bot API origin the readiness check asks; the adapter's `apiBaseUrl` default. */
const BOT_API_ORIGIN = 'https://api.telegram.org'

/** The token prefix of one stored bot, as the adapter's identity rules read it. */
function tokenPrefixOf(token: string): string {
  return botIdFromToken(token)
}

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: TelegramBot,
  satoriId: (appId) => `telegram:${appId}`,
  validateAppId({ bot, secret }) {
    const token = requiredSecretValue(secret, descriptor, 'token')
    let prefix: string
    try {
      prefix = tokenPrefixOf(token)
    } catch {
      throw new Error('The Bot Token must be "<bot id>:<secret>".')
    }
    if (prefix !== bot.appId) {
      throw new Error(
        `The Bot Token belongs to bot ${prefix}, but the bot record carries ${bot.appId}.`,
      )
    }
  },
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      token: requiredSecretValue(secret, descriptor, 'token'),
      transport: 'polling' as const,
      threadScope: options.threadScope as ThreadScope,
    }
  },
  async check({ bot, secret, signal }) {
    const token = requiredSecretValue(secret, descriptor, 'token')
    let prefix: string
    try {
      prefix = tokenPrefixOf(token)
    } catch {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          'The Bot Token does not look like "<bot id>:<secret>".',
        ),
      ])
    }
    if (prefix !== bot.appId) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_MISMATCH,
          `The token belongs to bot ${prefix}, but the bot record carries ${bot.appId}.`,
        ),
      ])
    }
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(`${BOT_API_ORIGIN}/bot${token}/getMe`, {
        signal,
      })
    } catch (error) {
      return readinessUnknown(
        `Cannot reach the Telegram API: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (answer.status === 401) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          'Telegram rejected the Bot Token (HTTP 401).',
        ),
      ])
    }
    const result = answer.json as
      { ok?: unknown; result?: { id?: unknown } } | undefined
    if (
      answer.status !== 200 ||
      result?.ok !== true ||
      typeof result.result?.id !== 'number'
    ) {
      return readinessUnknown(
        `The Telegram API answered HTTP ${answer.status} instead of the bot profile.`,
      )
    }
    if (String(result.result.id) !== bot.appId) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_MISMATCH,
          `getMe returned bot ${String(result.result.id)}, but the bot record carries ${bot.appId}.`,
        ),
      ])
    }
    return readinessReady()
  },
})

export const name = 'im-more-telegram-connector'
export const inject = ['imConnector']

/**
 * Register the `telegram` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(telegram)',
  )
}
