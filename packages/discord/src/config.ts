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
    .description(
      'The bot user token from the Bot page of the application settings.',
    ),
  selfId: z
    .string()
    .pattern(/^\d+$/)
    .required()
    .description(
      'Snowflake id of the bot user; checked against `bot.id` and the Ready event.',
    ),
  intents: z
    .bitset(Gateway.Intent)
    .default(defaultIntents())
    .description(
      'Gateway event bitset to subscribe to; the default 46592 includes the privileged `MESSAGE_CONTENT` intent.',
    ),
  apiBaseUrl: z
    .string()
    .role('url')
    .default('https://discord.com/api/v10')
    .description('REST API base URL; production must use https.'),
  ws: z
    .object({
      retryTimes: z
        .natural()
        .default(6)
        .description(
          'Quick retries before the lazy interval takes over; the client never gives up.',
        ),
      retryInterval: z
        .natural()
        .role('ms')
        .default(5_000)
        .description('Interval of the quick retries.'),
      retryLazy: z
        .natural()
        .role('ms')
        .default(60_000)
        .description('Lazy interval once the quick-retry budget is spent.'),
    })
    .default({}),
  stream: z
    .object({
      intervalMs: z
        .natural()
        .role('ms')
        .default(1_000)
        .description(
          'Minimum interval between streaming edits; Discord publishes no quota, so this is a courtesy value.',
        ),
    })
    .default({}),
  linkPreview: z
    .boolean()
    .default(true)
    .description(
      'Whether Discord may render link previews; when off, a link URL is wrapped in angle brackets.',
    ),
})
