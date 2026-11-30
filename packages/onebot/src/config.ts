import z from '@deepseek-ai/schemastery'

/** How the adapter carries OneBot 11: which side opens the connection. */
export type OneBotProtocol = 'http' | 'ws' | 'ws-reverse'

/** One OneBot 11 account. */
export interface Config {
  /** The account the implementation reports as `get_login_info.user_id`. */
  selfId: string
  /** Access token: `Authorization: Bearer` outbound, checked on inbound transports. */
  token: string
  /** HMAC-SHA1 key of the `X-Signature` header of `protocol: 'http'` event reports. */
  secret: string
  protocol: OneBotProtocol
  /** Implementation endpoint of the `ws` / `http` transports. */
  endpoint: string
  /** Inbound route of the `ws-reverse` / `http` transports. */
  path: string
  ws: {
    /** Fast-retry budget of the forward WebSocket reconnect loop; it never gives up. */
    retryTimes: number
    /** Delay between dials while the fast-retry budget lasts. */
    retryInterval: number
    /** Delay between dials once the fast-retry budget is spent. */
    retryLazy: number
    /** How long one action waits for its answer. */
    responseTimeout: number
  }
  advanced: {
    /** Pad a space around mixed text and images, as the upstream adapter does. */
    splitMixedContent: boolean
  }
}

/** Validated OneBot 11 adapter configuration. */
export const Config: z<Config> = z.object({
  selfId: z.string().required(),
  token: z.string().role('secret').default(''),
  secret: z.string().role('secret').default(''),
  protocol: z.union(['http', 'ws', 'ws-reverse']).default('ws-reverse'),
  endpoint: z.string().role('url').default(''),
  path: z.string().default('/onebot'),
  ws: z
    .object({
      retryTimes: z.natural().default(6),
      retryInterval: z.natural().role('ms').default(5_000),
      retryLazy: z.natural().role('ms').default(60_000),
      responseTimeout: z.natural().role('ms').default(60_000),
    })
    .default({}),
  advanced: z
    .object({
      splitMixedContent: z.boolean().default(true),
    })
    .default({}),
})

/**
 * Normalize an inbound route path: absolute, no trailing slash.
 * @param path - the configured `path`.
 * @returns the pathname to register.
 */
export function routePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
}
