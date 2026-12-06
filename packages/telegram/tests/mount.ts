import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import { Config, TelegramBot } from '../src/adapter.ts'
import type { TelegramConfig } from '../src/adapter.ts'

/** Mount one adapter on a fresh context without a transport (no network). */
export async function mountTelegram(overrides: Partial<TelegramConfig> = {}) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const config = Config({
    token: '123456:secret',
    ...overrides,
  } as TelegramConfig)
  const bot = new TelegramBot(ctx, config)
  // Deterministic keys so corpus goldens and conformance render the same payloads every run.
  bot.upload = async (ref) => ({ key: `telegram-media:${ref.kind}:${ref.src}` })
  return { ctx, bot, config }
}
