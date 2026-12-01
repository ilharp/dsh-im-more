/** Discord adapter configuration: bot credentials, the gateway intents, the REST base URL and the tuning budgets. */

import z from '@deepseek-ai/schemastery'
import { Gateway } from './types/gateway.ts'

/** The intents this adapter subscribes by default. */
export function defaultIntents(): number {
  return (
    0 |
    Gateway.Intent.GUILD_MESSAGES |
    Gateway.Intent.GUILD_MESSAGE_REACTIONS |
    Gateway.Intent.DIRECT_MESSAGES |
    Gateway.Intent.DIRECT_MESSAGE_REACTIONS |
    Gateway.Intent.MESSAGE_CONTENT
  )
}

/** Reconnect budget of the gateway WebSocket. */
export interface DiscordWsConfig {
  /** Consecutive failures retried at `retryInterval` before the loop switches to `retryLazy`; the loop never gives up. */
  retryTimes: number
  /** Delay between two quickly retried connection attempts (ms). */
  retryInterval: number
  /** Delay of a connection attempt after the quick budget is spent (ms). */
  retryLazy: number
}

/** Streaming behaviour of the one mode. */
export interface DiscordStreamConfig {
  /** Minimum interval between two edits of a streamed message (ms). */
  intervalMs: number
}

/** One Discord bot application. */
export interface Config {
  /** Bot token; sent as `Authorization: Bot <token>`. */
  token: string
  /** Snowflake id of the bot user; the `Ready` event and `/users/@me` must agree with it. */
  selfId: string
  /**
   * Gateway intents as a bitset. The default `46592` includes `MESSAGE_CONTENT`, which Discord grants only after it is
   * enabled in the application's Bot settings; without it, message bodies of guild messages the bot was not mentioned
   * in arrive empty.
   */
  intents: number
  /** REST base URL (`https://discord.com/api/v10` by default). */
  apiBaseUrl: string
  ws: DiscordWsConfig
  stream: DiscordStreamConfig
  /** Emit links as `[label](url)`; `false` emits `[label](<url>)` to suppress the Discord link preview. */
  linkPreview: boolean
}

/** Validated Discord adapter configuration. */
export const Config: z<Config> = z.object({
  token: z
    .string()
    .role('secret')
    .required()
    .description('机器人用户令牌，取自 Discord 应用设置的 Bot 页。'),
  selfId: z
    .string()
    .pattern(/^\d+$/)
    .required()
    .description('机器人账号的雪花 id；用于 bot.id 与 Ready 事件的校验。'),
  intents: z
    .bitset(Gateway.Intent)
    .default(defaultIntents())
    .description(
      '需要订阅的 Gateway 事件位集；默认 46592，含特权 intent MESSAGE_CONTENT。',
    ),
  apiBaseUrl: z
    .string()
    .role('url')
    .default('https://discord.com/api/v10')
    .description('REST API 基地址；生产环境必须使用 https。'),
  ws: z
    .object({
      retryTimes: z
        .natural()
        .default(6)
        .description('快重试预算；用完后改用惰性间隔，但永不放弃。'),
      retryInterval: z
        .natural()
        .role('ms')
        .default(5_000)
        .description('快重试间隔。'),
      retryLazy: z
        .natural()
        .role('ms')
        .default(60_000)
        .description('快重试预算用完后的惰性间隔。'),
    })
    .default({}),
  stream: z
    .object({
      intervalMs: z
        .natural()
        .role('ms')
        .default(1_000)
        .description(
          '流式编辑的最小间隔；平台没有公布配额，这是客户端礼貌值。',
        ),
    })
    .default({}),
  linkPreview: z
    .boolean()
    .default(true)
    .description('是否允许 Discord 生成链接预览；关闭时链接地址用尖括号包裹。'),
})
