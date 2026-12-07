/**
 * `@im-more/dsh-dingtalk` — the DingTalk platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `dingtalk` with the official IM
 * connector, plus this package's browser half (the descriptor the page renders
 * forms from). Each enabled bot of the platform runs one DingTalk adapter
 * instance (`dingtalk:<appId>`), configured from the bot record.
 *
 * Contract:
 * - **Options.** A bot carries no options beside its `appId` (the AppKey);
 *   the adapter always runs Stream Mode (`protocol: 'ws'`, an outbound
 *   WebSocket that needs no public address), with the adapter's defaults for
 *   everything else.
 * - **Secret.** The bot's JSON secret holds the App Secret (Client Secret).
 * - **Readiness.** `check` mints an `accessToken` with the app's credentials;
 *   a refusal answers `credentials`, an unreachable API an `unknown` report.
 *   The request uses the global fetch — the adapter's own traffic keeps going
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
  secretValue,
} from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { DingtalkBot } from './bot.ts'

/** The OpenAPI origin the readiness check asks; the adapter's `apiBaseUrl` default. */
const OPENAPI_ORIGIN = 'https://api.dingtalk.com'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: DingtalkBot,
  satoriId: (appId) => `dingtalk:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      appkey: bot.appId,
      secret: secretValue(secret, 'secret'),
      protocol: 'ws' as const,
    }
  },
  async check({ bot, secret, signal }) {
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(`${OPENAPI_ORIGIN}/v1.0/oauth2/accessToken`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appKey: bot.appId,
          appSecret: secretValue(secret, 'secret'),
        }),
        signal,
      })
    } catch (error) {
      return readinessUnknown(
        `Cannot reach the DingTalk API: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const token = (answer.json as { accessToken?: unknown } | undefined)
      ?.accessToken
    if (answer.status !== 200 || typeof token !== 'string' || token === '') {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          'DingTalk rejected the app credentials.',
        ),
      ])
    }
    return readinessReady()
  },
})

export const name = 'im-more-dingtalk-connector'
export const inject = ['imConnector']

/**
 * Register the `dingtalk` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(dingtalk)',
  )
}
