/**
 * `@im-more/dsh-milky` — the Milky platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `milky` with the official IM
 * connector. The adapter modules stay available at `@im-more/dsh-milky/adapter`
 * for direct, unmanaged use. Each bot starts one Milky adapter instance
 * (`milky:<appId>`); the WebUI of `dsh-im-more` manages its bots.
 *
 * Contract:
 * - **Options.** The bot carries the protocol endpoint (`endpoint`, required)
 *   beside its `appId` (the QQ number); the adapter's reconnect budget keeps
 *   its defaults.
 * - **Secret.** The bot's JSON secret holds the protocol endpoint's optional
 *   `access_token`; an absent token means none is configured.
 * - **Readiness.** The Milky protocol exposes no endpoint a stored token can
 *   probe before the WebSocket connects, so the check answers `unknown` on
 *   purpose; the page shows the live connection status once the bot runs.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-im-connector'
import {
  assertPrimaryMatchesAppId,
  defineImMorePlatform,
  readinessUnknown,
  secretValue,
} from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { MilkyBot } from './bot.ts'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: MilkyBot,
  satoriId: (appId) => `milky:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      endpoint: String(options.endpoint),
      token: secretValue(secret, 'token'),
      selfId: bot.appId,
    }
  },
  async check() {
    return readinessUnknown(
      'Milky 需要与协议端建立连接后才能确认；请连接后在列表里查看连接状态',
    )
  },
})

export const name = 'im-more-milky-connector'
export const inject = ['imConnector']

/**
 * Register the `milky` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(milky)',
  )
}
