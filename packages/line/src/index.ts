/**
 * `@im-more/dsh-line` — registers the `line` platform with the
 * official IM connector. Each bot starts one LINE Messaging API adapter
 * instance (`line:<appId>`); the WebUI of `dsh-im-more` manages its bots.
 *
 * Contract:
 * - **Options.** The bot record carries the bot's own user ID (`U…`, the
 *   descriptor's primary field), the public https base LINE reaches, and the
 *   webhook path; the media route stays at the adapter's default.
 * - **Secret.** The bot's JSON secret holds the channel access token and the
 *   channel secret.
 * - **Readiness.** `check` asks `GET /v2/bot/info` with the channel access
 *   token: a rejected token answers `credentials`, an answer naming another
 *   bot `mismatch`, an unreachable API an `unknown` report. The request uses
 *   the global fetch — the adapter's own traffic keeps going through the
 *   IM-isolated `http` service.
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
import { LineBot } from './bot.ts'

/** The Messaging API origin the readiness check asks; the adapter's own API origin. */
const MESSAGING_API_ORIGIN = 'https://api.line.me'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: LineBot,
  satoriId: (appId) => `line:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      token: requiredSecretValue(secret, descriptor, 'channelAccessToken'),
      secret: requiredSecretValue(secret, descriptor, 'channelSecret'),
      selfId: bot.appId,
      publicUrl: String(options.publicUrl),
      webhook: { path: String(options.path ?? '/line/webhook') },
    }
  },
  async check({ bot, secret, signal }) {
    const token = requiredSecretValue(secret, descriptor, 'channelAccessToken')
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(`${MESSAGING_API_ORIGIN}/v2/bot/info`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      })
    } catch (error) {
      return readinessUnknown(
        `Cannot reach the LINE API: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (answer.status === 401) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          'LINE rejected the channel access token (HTTP 401).',
        ),
      ])
    }
    const result = answer.json as { userId?: unknown } | undefined
    if (answer.status !== 200 || typeof result?.userId !== 'string') {
      return readinessUnknown(
        `The LINE API answered HTTP ${answer.status} instead of the bot profile.`,
      )
    }
    if (result.userId !== bot.appId) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_MISMATCH,
          `The channel access token belongs to bot ${result.userId}, but the bot record carries ${bot.appId}.`,
        ),
      ])
    }
    return readinessReady()
  },
})

export const name = 'im-more-line-connector'
export const inject = ['imConnector']

/**
 * Register the `line` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(line)',
  )
}
