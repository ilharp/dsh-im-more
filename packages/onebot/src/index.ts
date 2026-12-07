/**
 * `@im-more/dsh-onebot` — the OneBot 11 platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `onebot` with the official IM
 * connector. The adapter modules stay available at `@im-more/dsh-onebot/adapter`
 * for direct, unmanaged use. Each bot starts one OneBot 11 adapter instance
 * (`onebot:<appId>`); the WebUI of `dsh-im-more` manages its bots.
 *
 * Contract:
 * - **Options.** `protocol` (`ws-reverse` by default), `endpoint` and `path`
 *   follow the bot record. `ws` and `http` dial the protocol endpoint from
 *   here, so an empty endpoint is refused at construction; `ws-reverse` and
 *   `http` answer on the profile's inbound `webServer` at `path`.
 * - **Secret.** The bot's JSON secret holds the optional access `token` and
 *   the optional `signature` HMAC key; the latter fills the adapter's
 *   `secret` field. Both stay empty for an implementation without either.
 * - **Readiness.** `check` always answers `unknown`: the connection state is
 *   only visible once the adapter's transport reaches the implementation, and
 *   the bots list reports it live.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-im-connector'
import {
  assertPrimaryMatchesAppId,
  defineImMorePlatform,
  readinessUnknown,
  secretValue,
} from 'dsh-im-more/shared'
import { OneBotBot } from './bot.ts'
import { descriptor } from './descriptor.ts'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: OneBotBot,
  satoriId: (appId) => `onebot:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    const protocol = String(options.protocol)
    const endpoint = String(options.endpoint ?? '')
    if (protocol !== 'ws-reverse' && endpoint === '') {
      throw new Error(
        'OneBot 的协议端地址不能为空：ws / http 协议需要协议端地址',
      )
    }
    return {
      selfId: bot.appId,
      token: secretValue(secret, 'token'),
      secret: secretValue(secret, 'signature'),
      protocol,
      endpoint,
      path: String(options.path ?? '/onebot'),
    }
  },
  async check() {
    return readinessUnknown(
      'OneBot 需要与协议端建立连接后才能确认；请连接后在列表里查看连接状态',
    )
  },
})

export const name = 'im-more-onebot-connector'
export const inject = ['imConnector']

/**
 * Register the `onebot` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(onebot)',
  )
}
