import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori } from '@deepseek-ai/cordis-plugin-im-core'
import { Config, MilkyBot } from '../src/adapter.ts'
import type { MilkyConfig } from '../src/adapter.ts'

/** Mount one adapter on a fresh context without a transport (no network). */
export async function mountMilky(overrides: Partial<MilkyConfig> = {}) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  const config = Config({
    endpoint: 'http://127.0.0.1:3000',
    selfId: '10001',
    ...overrides,
  } as MilkyConfig)
  const bot = new MilkyBot(ctx, config)
  return { ctx, bot, config }
}

export type MountedMilky = Awaited<ReturnType<typeof mountMilky>>
