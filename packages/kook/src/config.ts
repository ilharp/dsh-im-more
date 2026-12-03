import z from '@deepseek-ai/schemastery'

/** How the adapter receives KOOK events: the Gateway WebSocket (outbound) or a Webhook (inbound HTTP). */
export type KookProtocol = 'ws' | 'http'

/** One KOOK bot. */
export interface Config {
  /** Bot token (`Authorization: Bot <token>`). */
  token: string
  /** Bot user id: `bot.id = kook:<selfId>`, checked against `/user/me` on connect. */
  selfId: string
  protocol: KookProtocol
  /** Inbound route of `protocol: 'http'`: absolute, no trailing slash. */
  path: string
  /** Webhook source check (`verify_token`); required by `protocol: 'http'`. */
  verifyToken: string
  /** API root; `/gateway/index`, `/message/create`, `/asset/create` and the rest hang off it. */
  apiBaseUrl: string
  ws: {
    /** Fast-retry budget of the Gateway reconnect loop; it never gives up. */
    retryTimes: number
    /** Delay between dials while the fast-retry budget lasts. */
    retryInterval: number
    /** Delay between dials once the fast-retry budget is spent. */
    retryLazy: number
  }
}

/** Validated KOOK adapter configuration, also exported as `KookConfig`. */
export type KookConfig = Config

/** Validated KOOK adapter configuration. */
export const Config: z<Config> = z.object({
  token: z.string().role('secret').required(),
  selfId: z.string().pattern(/^\d+$/).required(),
  protocol: z.union(['ws', 'http']).required(),
  path: z.string().default('/kook'),
  verifyToken: z.string().role('secret').default(''),
  apiBaseUrl: z.string().role('url').default('https://www.kookapp.cn/api/v3'),
  ws: z
    .object({
      retryTimes: z.natural().default(6),
      retryInterval: z.natural().role('ms').default(5_000),
      retryLazy: z.natural().role('ms').default(60_000),
    })
    .default({}),
})

/**
 * The configuration the selected protocol cannot work from.
 *
 * The schema already refuses a missing token or a non-numeric `selfId`; what it cannot express is which credential a
 * protocol needs, so that check runs when the plugin loads and names the corrective action.
 *
 * @param config - the validated configuration.
 * @returns the configuration error, or undefined when the selection is complete.
 */
export function configError(config: Config): Error | undefined {
  let url: URL
  try {
    url = new URL(config.apiBaseUrl)
  } catch {
    return new Error('kook: apiBaseUrl must be an absolute http(s) URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return new Error('kook: apiBaseUrl must be an absolute http(s) URL')
  }
  if (config.protocol === 'http' && config.verifyToken === '') {
    return new Error(
      'kook: protocol "http" needs verifyToken (the verify_token KOOK issues for the webhook)',
    )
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
