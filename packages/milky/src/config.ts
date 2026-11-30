/** Milky adapter configuration: the protocol endpoint, its optional access token, the bot account and the WS budget. */

import z from '@deepseek-ai/schemastery'

/** Reconnect budget of the client WebSocket. */
export interface MilkyWsConfig {
  /** Consecutive failures retried at `retryIntervalMs` before the loop switches to `retryLazyMs`; the loop never gives up. */
  retryTimes: number
  /** Delay between two quickly retried connection attempts (ms). */
  retryIntervalMs: number
  /** Delay of a connection attempt after the quick budget is spent (ms). */
  retryLazyMs: number
}

/** One Milky protocol endpoint (LLOneBot, NapCat, …) serving API and event sockets. */
export interface Config {
  /** Root URL of the protocol endpoint, e.g. `http://127.0.0.1:3000`; only its origin is used. */
  endpoint: string
  /** `access_token` of the protocol endpoint; an empty string means none is configured. */
  token: string
  /** QQ number of the bot account; `get_login_info.uin` must match it. */
  selfId: string
  ws: MilkyWsConfig
}

/** Validated Milky adapter configuration. */
export const Config: z<Config> = z.object({
  endpoint: z
    .string()
    .role('url')
    .required()
    .description('协议端根 URL，例如 http://127.0.0.1:3000；只使用其 origin。'),
  token: z
    .string()
    .role('secret')
    .default('')
    .description('协议端 access_token；留空表示未设置。'),
  selfId: z
    .string()
    .pattern(/^\d+$/)
    .required()
    .description('机器人 QQ 号，必须与 get_login_info.uin 一致。'),
  ws: z
    .object({
      retryTimes: z
        .natural()
        .default(6)
        .description('快重试预算；用完后改用惰性间隔，但永不放弃。'),
      retryIntervalMs: z
        .natural()
        .role('ms')
        .default(5_000)
        .description('快重试间隔。'),
      retryLazyMs: z
        .natural()
        .role('ms')
        .default(60_000)
        .description('快重试预算用完后的惰性间隔。'),
    })
    .default({}),
})
