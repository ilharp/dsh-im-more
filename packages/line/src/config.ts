import z from '@deepseek-ai/schemastery'

/** One LINE Messaging API channel. */
export interface Config {
  /** Channel access token: the `Authorization: Bearer` value of every `api.line.me` call. */
  token: string
  /** Channel secret: the HMAC key of `X-Line-Signature`; no API call uses it. */
  secret: string
  /** The bot's own user id (`U` + 32 hex), checked against `getBotInfo` on connect. */
  selfId: string
  /** Public base URL LINE reaches this process at; the webhook endpoint and the media URLs are built from it. */
  publicUrl: string
  webhook: {
    /** Inbound webhook path: absolute, no trailing slash. */
    path: string
  }
  media: {
    /** Public media route prefix: absolute, no trailing slash. Must differ from `webhook.path`. */
    path: string
  }
}

/** Validated LINE adapter configuration. */
export const Config: z<Config> = z.object({
  token: z.string().role('secret').required(),
  secret: z.string().role('secret').required(),
  selfId: z.string().required(),
  publicUrl: z.string().role('url').required(),
  webhook: z
    .object({
      path: z.string().default('/line'),
    })
    .default({}),
  media: z
    .object({
      path: z.string().default('/line-media'),
    })
    .default({}),
})

/**
 * Normalize a route path: absolute, no trailing slash.
 *
 * @param path - a configured path.
 * @returns the pathname to register on the web server.
 */
export function routePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
}

/**
 * The public base URL without its trailing slashes.
 *
 * @param publicUrl - the configured `publicUrl`.
 * @returns the base every public URL is prefixed with.
 */
export function publicBase(publicUrl: string): string {
  return publicUrl.replace(/\/+$/, '')
}

/**
 * The configuration the adapter cannot work from, as far as it can tell locally.
 *
 * LINE has only the webhook transport, so a profile without a public HTTPS base can neither receive an event nor let
 * LINE fetch outbound media. The check runs when the bot starts, not on the first callback.
 *
 * @param config - the validated configuration.
 * @returns the configuration error, or undefined when the configuration is usable.
 */
export function configError(config: Config): Error | undefined {
  if (config.token === '') {
    return new Error(
      'line: token is required (the channel access token of the Messaging API channel)',
    )
  }
  if (config.secret === '') {
    return new Error(
      'line: secret is required (the channel secret; it verifies every webhook)',
    )
  }
  if (config.selfId === '') {
    return new Error(
      'line: selfId is required (the bot\'s own user id: "U" + 32 hex, read from the console Basic settings)',
    )
  }
  if (config.publicUrl === '') {
    return new Error(
      'line: publicUrl is required (LINE only delivers webhooks, and it fetches outbound media from this base)',
    )
  }
  let origin: URL
  try {
    origin = new URL(config.publicUrl)
  } catch {
    return new Error(
      `line: publicUrl must be an absolute URL, got "${config.publicUrl}"`,
    )
  }
  if (origin.protocol !== 'https:') {
    return new Error(
      `line: publicUrl must be an https URL, got "${config.publicUrl}" (LINE refuses a plain-HTTP webhook and fetches media over https)`,
    )
  }
  const webhook = routePath(config.webhook.path)
  const media = routePath(config.media.path)
  if (webhook === media) {
    return new Error(
      `line: webhook.path and media.path must differ, both are "${webhook}"`,
    )
  }
  return undefined
}
