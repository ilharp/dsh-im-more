import { describe, expect, it, vi } from 'vitest'
import { Config, OneBotBot } from '../src/adapter.ts'
import type { OneBotConfig } from '../src/adapter.ts'
import { FakeWebServer, mountOneBot } from './mount.ts'

/** A raw config as a profile row would write it. */
function raw(overrides: Partial<OneBotConfig> = {}): OneBotConfig {
  return { selfId: '10000', ...overrides } as OneBotConfig
}

describe('configuration', () => {
  it('applies the upstream defaults', () => {
    const config = Config(raw())
    expect(config).toMatchObject({
      selfId: '10000',
      token: '',
      secret: '',
      protocol: 'ws-reverse',
      endpoint: '',
      path: '/onebot',
      ws: {
        retryTimes: 6,
        retryInterval: 5_000,
        retryLazy: 60_000,
        responseTimeout: 60_000,
      },
      advanced: { splitMixedContent: true },
    })
  })

  it('rejects a ws protocol without an endpoint', async () => {
    const { ctx, bot } = await mountOneBot({ protocol: 'ws' })
    const errors = vi.spyOn(ctx.logger, 'error')
    await expect(bot.connect()).rejects.toThrow(/needs endpoint/)
    expect(errors).toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('rejects an http protocol without an endpoint', async () => {
    const { ctx, bot } = await mountOneBot({ protocol: 'http' })
    await expect(bot.connect()).rejects.toThrow(/needs endpoint/)
    await ctx.fiber.dispose()
  })

  it('rejects an endpoint whose scheme does not match the protocol', async () => {
    const ws = await mountOneBot({
      protocol: 'ws',
      endpoint: 'http://127.0.0.1:5700',
    })
    await expect(ws.bot.connect()).rejects.toThrow(/must be a ws: or wss: URL/)
    await ws.ctx.fiber.dispose()

    const http = await mountOneBot({
      protocol: 'http',
      endpoint: 'ws://127.0.0.1:5700',
    })
    await expect(http.bot.connect()).rejects.toThrow(
      /must be a http: or https: URL/,
    )
    await http.ctx.fiber.dispose()
  })

  it('rejects an endpoint that is not a URL at all', async () => {
    const { ctx, bot } = await mountOneBot({
      protocol: 'ws',
      endpoint: 'not a url',
    })
    await expect(bot.connect()).rejects.toThrow(/is not a valid URL/)
    await ctx.fiber.dispose()
  })

  it('rejects a ws-reverse protocol without a profile webServer', async () => {
    const { ctx, bot } = await mountOneBot({ protocol: 'ws-reverse' })
    const errors = vi.spyOn(ctx.logger, 'error')
    await expect(bot.connect()).rejects.toThrow(
      /needs a profile-provided webServer/,
    )
    expect(errors).toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('rejects an http protocol without a profile webServer', async () => {
    const { ctx, bot } = await mountOneBot({
      protocol: 'http',
      endpoint: 'http://127.0.0.1:5700',
    })
    await expect(bot.connect()).rejects.toThrow(
      /needs a profile-provided webServer/,
    )
    await ctx.fiber.dispose()
  })

  it('accepts an endpoint that matches the protocol', async () => {
    const { ctx, bot } = await mountOneBot({
      protocol: 'http',
      endpoint: 'http://127.0.0.1:5700',
    })
    new FakeWebServer(ctx)
    await bot.connect()
    expect(bot.status).toBe(1)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('normalizes the inbound path to an absolute pathname without a trailing slash', async () => {
    const { ctx, bot } = await mountOneBot({
      protocol: 'ws-reverse',
      path: 'onebot/events/',
    })
    const webServer = new FakeWebServer(ctx)
    await bot.connect()
    expect(webServer.upgrades[0]?.path).toBe('/onebot/events')
    await bot.disconnect()
    await ctx.fiber.dispose()
  })
})

describe('class-level config', () => {
  it('exposes the schema the Loader applies', () => {
    expect(OneBotBot.Config).toBe(Config)
  })
})
