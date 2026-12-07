/**
 * `@im-more/dsh-mail` — the Mail platform of the im-more bots page.
 *
 * The package root is the platform plugin the enabled Loader instance loads: a
 * connector (Host plugin) that registers `mail` with the official IM
 * connector. The adapter modules stay available at `@im-more/dsh-mail/adapter`
 * for direct, unmanaged use. Each bot starts one Mail adapter instance
 * (`mail:<appId>`); the WebUI of `dsh-im-more` manages its bots.
 *
 * Contract:
 * - **Options.** The bot carries the IMAP and SMTP endpoints (`imapHost`,
 *   `imapPort`, `imapTls`, `smtpHost`, `smtpPort`, `smtpTls`) and the watched
 *   mailbox beside its `appId` (the login name); the adapter's retry and
 *   media budgets keep their defaults.
 * - **Secret.** The bot's JSON secret holds the account password (or
 *   application password).
 * - **Readiness.** Probing IMAP or SMTP would perform real logins — costly to
 *   retry and quick to lock the account out — so the check answers `unknown`
 *   on purpose; the page shows the live connection status once the bot runs.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-im-connector'
import {
  assertPrimaryMatchesAppId,
  defineImMorePlatform,
  readinessUnknown,
  requiredSecretValue,
} from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { MailBot } from './bot.ts'

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: MailBot,
  satoriId: (appId) => `mail:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      username: bot.appId,
      selfId: bot.appId,
      password: requiredSecretValue(secret, descriptor, 'password'),
      mailbox: String(options.mailbox ?? 'INBOX'),
      imap: {
        host: String(options.imapHost),
        port: Number(options.imapPort ?? 993),
        tls: options.imapTls !== false,
      },
      smtp: {
        host: String(options.smtpHost),
        port: Number(options.smtpPort ?? 465),
        tls: options.smtpTls !== false,
      },
    }
  },
  async check() {
    return readinessUnknown(
      'Mail credentials can only be confirmed once the bot is running; check its state in the list.',
    )
  },
})

export const name = 'im-more-mail-connector'
export const inject = ['imConnector']

/**
 * Register the `mail` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(mail)',
  )
}
