import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import { Config, DiscordBot } from '../src/adapter.ts'
import type { DiscordConfig } from '../src/adapter.ts'

/** Mount one adapter on a fresh context without a transport (no network). */
export async function mountDiscord(overrides: Partial<DiscordConfig> = {}) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const config = Config({
    token: 'bot-token',
    selfId: '10001',
    ...overrides,
  } as DiscordConfig)
  const bot = new DiscordBot(ctx, config)
  // Deterministic keys so corpus goldens and conformance render the same payloads every run. The stub resolves no
  // bytes on purpose: the recorded payload is then the same request body a dry run produces (`bot.render`).
  bot.upload = async (ref) => ({
    key: `discord-media:${ref.kind}:${ref.meta.name ?? ref.src}`,
  })
  return { ctx, bot, config }
}

export type MountedDiscord = Awaited<ReturnType<typeof mountDiscord>>
