/**
 * `@im-more/dsh-whatsapp` — registers the `whatsapp` platform with
 * the official IM connector. Each bot starts one WhatsApp Cloud API adapter
 * instance (`whatsapp:<appId>`); the WebUI of `dsh-im-more` manages its bots.
 *
 * Contract:
 * - **Options.** The bot record carries the phone number's Graph id (the
 *   descriptor's primary field) and the webhook path; the Graph root and the
 *   link-preview switch stay at the adapter's defaults.
 * - **Secret.** The bot's JSON secret holds the system user token, the
 *   webhook verify token and the app secret (the adapter's `secret`).
 * - **Readiness.** `check` asks the Graph for the bot's phone-number node
 *   with the system user token — the URL path is the phone number id itself,
 *   so a usable answer confirms the id; a rejected token answers
 *   `credentials`, an unreachable API an `unknown` report. The request uses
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
  readinessIncomplete,
  readinessIssue,
  readinessReady,
  readinessUnknown,
  requiredSecretValue,
} from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { WhatsappBot } from './bot.ts'

/** The Graph API origin the readiness check asks; the adapter's `apiBaseUrl` default. */
const GRAPH_API_ORIGIN = 'https://graph.facebook.com'

/** The Graph API version the readiness check pins; the adapter leaves `apiBaseUrl` unversioned. */
const GRAPH_API_VERSION = 'v21.0'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: WhatsappBot,
  satoriId: (appId) => `whatsapp:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      phoneNumberId: bot.appId,
      systemToken: requiredSecretValue(secret, descriptor, 'systemToken'),
      verifyToken: requiredSecretValue(secret, descriptor, 'verifyToken'),
      secret: requiredSecretValue(secret, descriptor, 'appSecret'),
      webhook: { path: String(options.path ?? '/whatsapp/webhook') },
    }
  },
  async check({ bot, secret, signal }) {
    const systemToken = requiredSecretValue(secret, descriptor, 'systemToken')
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(
        `${GRAPH_API_ORIGIN}/${GRAPH_API_VERSION}/${bot.appId}`,
        {
          headers: { Authorization: `Bearer ${systemToken}` },
          signal,
        },
      )
    } catch (error) {
      return readinessUnknown(
        `Cannot reach the WhatsApp Graph API: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (answer.status === 401 || answer.status === 403) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          `WhatsApp rejected the system user token (HTTP ${answer.status}).`,
        ),
      ])
    }
    if (answer.status !== 200) {
      return readinessUnknown(
        `The WhatsApp Graph API answered HTTP ${answer.status} instead of the phone number.`,
      )
    }
    return readinessReady()
  },
})

export const name = 'im-more-whatsapp-connector'
export const inject = ['imConnector']

/**
 * Register the `whatsapp` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(whatsapp)',
  )
}
