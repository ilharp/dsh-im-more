/**
 * `@im-more/dsh-kook` — the KOOK platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `kook` with the official IM
 * connector, plus this package's browser half (the descriptor the page renders
 * forms from). Each enabled bot of the platform runs one KOOK adapter instance
 * (`kook:<appId>`), configured from the bot record.
 *
 * Contract:
 * - **Options.** A bot carries no options beside its `appId` (the bot user
 *   id); the adapter always runs the Gateway WebSocket (`protocol: 'ws'`, an
 *   outbound connection that needs no public address and no webhook
 *   `verifyToken`), with the adapter's defaults for everything else.
 * - **Secret.** The bot's JSON secret holds the full Bot Token, sent as
 *   `Authorization: Bot <token>`.
 * - **Readiness.** `check` asks `/user/me` with the token; the token is the
 *   bot's own, so the envelope's success code alone decides — a rejection
 *   answers `credentials`, an unreachable API an `unknown` report. The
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
import { descriptor } from './descriptor.ts'
import { KookBot } from './bot.ts'

/** The API origin the readiness check asks; the adapter's `apiBaseUrl` default. */
const API_ORIGIN = 'https://www.kookapp.cn/api/v3'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: KookBot,
  satoriId: (appId) => `kook:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      token: requiredSecretValue(secret, descriptor, 'token'),
      selfId: bot.appId,
      protocol: 'ws' as const,
    }
  },
  async check({ secret, signal }) {
    const token = requiredSecretValue(secret, descriptor, 'token')
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(`${API_ORIGIN}/user/me`, {
        headers: { Authorization: `Bot ${token}` },
        signal,
      })
    } catch (error) {
      return readinessUnknown(
        `无法连接 KOOK API：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const envelope = answer.json as
      { code?: unknown; data?: { id?: unknown } | null } | undefined
    const data = envelope?.data
    const usable =
      envelope?.code === 0 &&
      data !== undefined &&
      data !== null &&
      (typeof data.id === 'string' || typeof data.id === 'number')
    if (!usable) {
      return readinessIncomplete([
        readinessIssue(ISSUE_CREDENTIALS, 'KOOK rejected the Bot Token.'),
      ])
    }
    return readinessReady()
  },
})

export const name = 'im-more-kook-connector'
export const inject = ['imConnector']

/**
 * Register the `kook` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(kook)',
  )
}
