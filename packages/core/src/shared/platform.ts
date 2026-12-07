/**
 * The platform registration factory: turns one shared descriptor plus the
 * adapter-specific mapping into the object `ctx.imConnector.registerPlatform()`
 * accepts. The generated `options` schema, the JSON-secret decoding and the
 * readiness wiring follow the descriptor, so a connector only maps fields and
 * implements its readiness check.
 */
import type { Plugin } from '@deepseek-ai/cordis'
import type {
  ImBot,
  ImBotReadiness,
  ImConnectorPlatform,
} from '@deepseek-ai/dsh-im-connector'
import {
  ISSUE_CREDENTIALS,
  readinessIncomplete,
  readinessIssue,
} from './check.ts'
import type { PlatformDescriptor } from './fields.ts'
import { primaryFieldOf } from './fields.ts'
import type { ResolvedPlatformOptions } from './schema.ts'
import { optionsSchemaOf } from './schema.ts'
import type { SecretValues } from './secret.ts'
import { decodeSecretJson, SecretFormatError } from './secret.ts'

/** Adapter-specific parts a connector fills in. */
export interface ImMorePlatformSpec {
  /**
   * The Satori bot id the adapter registers for one application. Each
   * connector names its own id; the factory does not derive it.
   * @param appId - the platform application id.
   * @returns the id the adapter's bot carries.
   */
  satoriId(appId: string): string
  /** The Satori adapter plugin one bot runs. */
  adapter: Plugin
  /**
   * Map the resolved options and the decoded secret onto the adapter's
   * configuration. Validate here whatever construction can check; a throw
   * fails the bot with the message.
   * @param input - the bot, its resolved options and its decoded secret.
   * @returns the configuration passed to {@link ImMorePlatformSpec.adapter}.
   */
  buildConfig(input: ImMorePlatformInput): unknown
  /**
   * Readiness check against the platform's API; absent, bots of this platform
   * answer `unknown` ("needs a live connection to confirm").
   * @param input - the bot, its resolved options, its decoded secret and the
   *   check's abort signal.
   * @returns the readiness report.
   */
  check?(
    input: ImMorePlatformInput & { readonly signal: AbortSignal },
  ): Promise<ImBotReadiness>
  /**
   * Extra identity check of the `appId` against the credentials, at
   * construction time (e.g. Telegram's token prefix). A throw fails the bot
   * with the message.
   * @param input - the application id, the resolved options and the decoded secret.
   */
  validateAppId?(input: ImMorePlatformInput): void
}

/** What the adapter-specific hooks read for one bot. */
export interface ImMorePlatformInput {
  readonly bot: ImBot
  readonly options: ResolvedPlatformOptions
  readonly secret: SecretValues
}

/**
 * Require the bot record's `appId` to equal its primary option, as the page
 * writes both when it creates the bot. A connector whose options can be edited
 * elsewhere calls this in `buildConfig`; it is not part of the registration
 * factory so each platform decides whether the convention applies.
 * @param descriptor - the platform, for the field label and the message.
 * @param bot - the stored bot.
 * @param options - its options as the schema resolved them.
 * @throws when the primary option differs from the bot record's `appId`.
 */
export function assertPrimaryMatchesAppId(
  descriptor: PlatformDescriptor,
  bot: ImBot,
  options: Readonly<Record<string, unknown>>,
): void {
  const primary = primaryFieldOf(descriptor)
  const value = String(options[primary.key] ?? '')
  if (value !== bot.appId) {
    throw new Error(
      `The ${descriptor.name} "${primary.label}" no longer matches the appId the bot was created with; restore that value on the page, or remove the bot and add it again`,
    )
  }
}

/**
 * Build one platform registration.
 * @param descriptor - the shared platform metadata; its id names the
 *   registration.
 * @param spec - the adapter, its Satori id and its field mapping.
 * @returns the registration `ctx.imConnector.registerPlatform()` accepts.
 */
export function defineImMorePlatform(
  descriptor: PlatformDescriptor,
  spec: ImMorePlatformSpec,
): ImConnectorPlatform<ResolvedPlatformOptions> {
  const { check } = spec
  return {
    id: descriptor.id,
    options: optionsSchemaOf(descriptor),
    adapter: spec.adapter,
    satoriId: (appId) => spec.satoriId(appId),
    adapterConfig(bot, resolved, secret) {
      const values = decodeSecretJson(descriptor, secret)
      spec.validateAppId?.({ bot, options: resolved, secret: values })
      return spec.buildConfig({ bot, options: resolved, secret: values })
    },
    ...(check === undefined
      ? {}
      : {
          async check(bot, resolved, secret, signal): Promise<ImBotReadiness> {
            let values: SecretValues
            try {
              values = decodeSecretJson(descriptor, secret)
            } catch (error) {
              // A secret the decoder refuses is a credentials problem, not a crash of the check.
              if (error instanceof SecretFormatError) {
                return readinessIncomplete([
                  readinessIssue(ISSUE_CREDENTIALS, error.message),
                ])
              }
              throw error
            }
            return await check({
              bot,
              options: resolved,
              secret: values,
              signal,
            })
          },
        }),
  }
}
