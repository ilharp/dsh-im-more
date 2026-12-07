/**
 * `@im-more/dsh-zulip` — the Zulip platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `zulip` with the official IM
 * connector. The adapter modules stay available at `@im-more/dsh-zulip/adapter`
 * for direct, unmanaged use. Each bot starts one Zulip adapter instance
 * (`zulip:<appId>`); the WebUI of `dsh-im-more` manages its bots.
 *
 * Contract:
 * - **Options.** The bot carries the server root (`baseUrl`, required) and the
 *   public-stream switch (`allPublicStreams`) beside its `appId` (the bot
 *   email); the adapter's event-queue transport and reconnect budget keep
 *   their defaults.
 * - **Secret.** The bot's JSON secret holds the bot account's API key.
 * - **Readiness.** `check` calls `GET /api/v1/users/me` with HTTP basic auth;
 *   a rejected key answers `credentials`, an unreachable server an `unknown`
 *   report. The request uses the global fetch — the adapter's own traffic
 *   keeps going through the IM-isolated `http` service.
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
import { descriptor } from './descriptor.ts'
import { ZulipBot } from './bot.ts'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: ZulipBot,
  satoriId: (appId) => `zulip:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      baseUrl: String(options.baseUrl),
      email: bot.appId,
      key: requiredSecretValue(secret, descriptor, 'apiKey'),
      allPublicStreams: options.allPublicStreams === true,
    }
  },
  async check({ bot, options, secret, signal }) {
    const email = bot.appId
    const apiKey = requiredSecretValue(secret, descriptor, 'apiKey')
    const baseUrl = String(options.baseUrl)
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(
        `${baseUrl.replace(/\/+$/, '')}/api/v1/users/me`,
        {
          headers: { Authorization: `Basic ${btoa(`${email}:${apiKey}`)}` },
          signal,
        },
      )
    } catch (error) {
      return readinessUnknown(
        `Cannot reach the Zulip server: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (answer.status === 401) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          'Zulip rejected the bot email or API key (HTTP 401).',
        ),
      ])
    }
    if (answer.status !== 200) {
      return readinessUnknown(
        `The Zulip server answered HTTP ${answer.status} instead of the bot account.`,
      )
    }
    return readinessReady()
  },
})

export const name = 'im-more-zulip-connector'
export const inject = ['imConnector']

/**
 * Register the `zulip` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(zulip)',
  )
}
