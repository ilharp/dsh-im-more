import z from '@deepseek-ai/schemastery'

/**
 * How the adapter receives bot messages: DingTalk Stream Mode (an outbound WebSocket, no public address needed) or the
 * HTTP callback (`ctx.webServer` plus a public HTTPS address configured in the developer console).
 */
export type DingtalkProtocol = 'ws' | 'http'

/** One DingTalk internal-application robot. */
export interface Config {
  /** Client ID (formerly AppKey): `selfId`, `robotCode`, the Stream `clientId`, and one verifier of the callback signature. */
  appkey: string
  /** Client Secret (formerly AppSecret): the Stream `clientSecret`, the `accessToken` request, and the callback HMAC key. */
  secret: string
  protocol: DingtalkProtocol
  /** Inbound route of `protocol: 'http'`: absolute, no trailing slash. */
  path: string
  /** OpenAPI root of the `/v1.0/*` endpoints; the version segment belongs to each request path. */
  apiBaseUrl: string
  /** Root of the legacy `oapi` endpoints, which only the media upload uses. */
  oapiBaseUrl: string
  ws: {
    /** Fast-retry budget of the Stream Mode reconnect loop; it never gives up. */
    retryTimes: number
    /** Delay between dials while the fast-retry budget lasts. */
    retryInterval: number
    /** Delay between dials once the fast-retry budget is spent. */
    retryLazy: number
  }
}

/** Validated DingTalk adapter configuration. */
export const Config: z<Config> = z.object({
  appkey: z.string().required(),
  secret: z.string().role('secret').required(),
  protocol: z.union(['ws', 'http']).required(),
  path: z.string().default('/dingtalk'),
  apiBaseUrl: z.string().role('url').default('https://api.dingtalk.com'),
  oapiBaseUrl: z.string().role('url').default('https://oapi.dingtalk.com'),
  ws: z
    .object({
      retryTimes: z.natural().default(6),
      retryInterval: z.natural().role('ms').default(5_000),
      retryLazy: z.natural().role('ms').default(60_000),
    })
    .default({}),
})

/**
 * The configuration the adapter cannot work from, as far as it can tell locally.
 *
 * A profile that leaves a credential out, or that points the OpenAPI root at a non-HTTPS origin, is refused when the
 * bot starts (`connect()`) rather than at the first dial or the first callback.
 *
 * @param config - the validated configuration.
 * @returns the configuration error, or undefined when the configuration is usable.
 */
export function configError(config: Config): Error | undefined {
  if (config.appkey === '') {
    return new Error(
      'dingtalk: appkey is required (the application Client ID, formerly AppKey)',
    )
  }
  if (config.secret === '') {
    return new Error(
      'dingtalk: secret is required (the application Client Secret, formerly AppSecret)',
    )
  }
  for (const [name, url] of [
    ['apiBaseUrl', config.apiBaseUrl],
    ['oapiBaseUrl', config.oapiBaseUrl],
  ] as const) {
    if (!url.startsWith('https://')) {
      return new Error(`dingtalk: ${name} must be an https URL, got "${url}"`)
    }
  }
  return undefined
}

/**
 * Normalize an inbound route path: absolute, no trailing slash.
 * @param path - the configured `path`.
 * @returns the pathname to register.
 */
export function routePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
}
