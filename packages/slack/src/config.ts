import z from '@deepseek-ai/schemastery'
import type { ThreadScope } from 'dsh-im-more/shared'

/** How the adapter carries Slack events: Socket Mode (outbound) or the Events API (inbound HTTP). */
export type SlackProtocol = 'ws' | 'http'

/** One Slack workspace installation. */
export interface Config {
  /** Bot user id (`U…`), checked against `auth.test` on connect. */
  selfId: string
  /** Thread replies become their own chats (`thread`) or merge into the channel (`chat`). */
  threadScope: ThreadScope
  /** Bot token (`xoxb-…`); every Web API call and the file download present it. */
  botToken: string
  /** App-level token (`xapp-…`); only `apps.connections.open` uses it. Required by `protocol: 'ws'`. */
  token: string
  /** Events API signing secret. Required by `protocol: 'http'`. */
  signing: string
  protocol: SlackProtocol
  /** Inbound route of `protocol: 'http'`: absolute, no trailing slash. */
  path: string
  /** Web API root. */
  apiBaseUrl: string
  /** Post a thread reply to the channel as well (`chat.postMessage`'s `reply_broadcast`). */
  replyBroadcast: boolean
  ws: {
    /** Fast-retry budget of the Socket Mode reconnect loop; it never gives up. */
    retryTimes: number
    /** Delay between dials while the fast-retry budget lasts. */
    retryInterval: number
    /** Delay between dials once the fast-retry budget is spent. */
    retryLazy: number
  }
}

/** Validated Slack adapter configuration. */
export const Config: z<Config> = z.object({
  selfId: z.string().required(),
  threadScope: z.union(['chat', 'thread']).default('thread'),
  botToken: z.string().role('secret').required(),
  token: z.string().role('secret').default(''),
  signing: z.string().role('secret').default(''),
  protocol: z.union(['ws', 'http']).required(),
  path: z.string().default('/slack'),
  apiBaseUrl: z.string().role('url').default('https://slack.com/api'),
  replyBroadcast: z.boolean().default(false),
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
 * The two transports need different credentials: Socket Mode dials with the app-level token, the Events API verifies
 * with the signing secret. A profile that leaves the needed one out is refused when the plugin loads, not when the
 * first dial or the first callback fails.
 *
 * @param config - the validated configuration.
 * @returns the configuration error, or undefined when the selection is complete.
 */
export function configError(config: Config): Error | undefined {
  if (config.selfId === '') {
    return new Error(
      'slack: selfId is required (the bot user id "U…"; read it from auth.test)',
    )
  }
  if (config.botToken === '') {
    return new Error('slack: botToken is required (the "xoxb-…" bot token)')
  }
  if (config.protocol === 'ws' && config.token === '') {
    return new Error(
      'slack: protocol "ws" needs token (the "xapp-…" app-level token for apps.connections.open)',
    )
  }
  if (config.protocol === 'http' && config.signing === '') {
    return new Error(
      'slack: protocol "http" needs signing (the Events API signing secret)',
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
