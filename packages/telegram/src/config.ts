import z from '@deepseek-ai/schemastery'
import type { ThreadScope } from 'dsh-im-more/shared'

/** How the adapter receives updates. */
export type TelegramTransport = 'polling' | 'webhook'

/** One Telegram bot. */
export interface Config {
  token: string
  transport: TelegramTransport
  threadScope: ThreadScope
  dropPendingUpdates: boolean
  apiBaseUrl: string
  files: {
    baseUrl?: string | null
    local: boolean
  }
  polling: {
    timeoutMs: number
    retryTimes: number
    retryIntervalMs: number
    retryLazyMs: number
    mediaGroupWindowMs: number
  }
  webhook: {
    path: string
    publicUrl?: string | null
    maxBodyBytes: number
  }
  media: {
    stagingTtlMs: number
    maxStagedBytes: number
  }
  linkPreview: boolean
}

/** Validated Telegram adapter configuration. */
export const Config: z<Config> = z.object({
  token: z.string().role('secret').required(),
  transport: z.union(['polling', 'webhook']).default('polling'),
  threadScope: z.union(['chat', 'thread']).default('thread'),
  dropPendingUpdates: z.boolean().default(true),
  apiBaseUrl: z.string().role('url').default('https://api.telegram.org'),
  files: z
    .object({
      baseUrl: z.string().role('url'),
      local: z.boolean().default(false),
    })
    .default({}),
  polling: z
    .object({
      timeoutMs: z.natural().role('ms').default(25_000),
      retryTimes: z.natural().default(6),
      retryIntervalMs: z.natural().role('ms').default(5_000),
      retryLazyMs: z.natural().role('ms').default(60_000),
      mediaGroupWindowMs: z.natural().role('ms').default(1_200),
    })
    .default({}),
  webhook: z
    .object({
      path: z.string().default('/telegram/webhook'),
      publicUrl: z.string().role('url'),
      maxBodyBytes: z.natural().default(1_048_576),
    })
    .default({}),
  media: z
    .object({
      stagingTtlMs: z
        .natural()
        .role('ms')
        .default(10 * 60_000),
      maxStagedBytes: z.natural().default(64 * 1024 * 1024),
    })
    .default({}),
  linkPreview: z.boolean().default(true),
})
