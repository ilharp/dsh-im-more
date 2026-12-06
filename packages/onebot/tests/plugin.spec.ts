import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import { OneBotBot } from '../src/adapter.ts'
import type { OneBotConfig } from '../src/adapter.ts'
import { answerLogin, FakeWebServer, hookWebSocket, until } from './mount.ts'

/** A raw config as a profile row writes it. */
function raw(overrides: Partial<OneBotConfig>): OneBotConfig {
  return { selfId: '10000', ...overrides } as OneBotConfig
}

/** A context with the services the adapter injects. */
async function context() {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  return ctx
}

/** The bot a plugin load registered. */
function botOf(ctx: Context): OneBotBot {
  const bot = ctx.bots.find((candidate) => candidate.id === 'onebot:10000')
  expect(bot).toBeDefined()
  return bot as OneBotBot
}

describe('plugin lifecycle', () => {
  it('loads as a service and comes online after the login handshake', async () => {
    const ctx = await context()
    const { sockets } = hookWebSocket(ctx)
    await ctx.plugin(
      OneBotBot,
      raw({ protocol: 'ws', endpoint: 'ws://127.0.0.1:6700' }),
    )
    const bot = botOf(ctx)
    expect(bot.selfId).toBe('10000')
    expect(bot.modeOrder).toEqual(['segment'])
    expect(Object.keys(bot.modes)).toEqual(['segment'])
    await answerLogin(sockets[0]!)
    await until(() => bot.status === Status.ONLINE)
    expect(bot.user).toMatchObject({ id: '10000', name: 'Bot', isBot: true })
    await ctx.fiber.dispose()
  })

  it('applies its schema to the raw config a profile row supplies', async () => {
    const ctx = await context()
    const { sockets } = hookWebSocket(ctx)
    await ctx.plugin(
      OneBotBot,
      raw({ protocol: 'ws', endpoint: 'ws://127.0.0.1:6700' }),
    )
    const bot = botOf(ctx)
    expect(bot.config.protocol).toBe('ws')
    expect(bot.config.path).toBe('/onebot')
    expect(bot.config.ws.retryTimes).toBe(6)
    expect(bot.config.advanced.splitMixedContent).toBe(true)
    await answerLogin(sockets[0]!)
    await ctx.fiber.dispose()
  })

  it('keeps the bot offline and reports a wrong selfId', async () => {
    const ctx = await context()
    const { sockets } = hookWebSocket(ctx)
    const errors = vi.spyOn(ctx.logger, 'error')
    await ctx.plugin(
      OneBotBot,
      raw({ protocol: 'ws', endpoint: 'ws://127.0.0.1:6700' }),
    )
    const bot = botOf(ctx)
    await answerLogin(sockets[0]!, { user_id: 42, nickname: 'Other' })
    await until(() => bot.status === Status.OFFLINE)
    expect(errors).toHaveBeenCalled()
    expect(String(bot.error)).toContain('selfId')
    await ctx.fiber.dispose()
  })

  it('starts the reverse WebSocket branch on a profile webServer', async () => {
    const ctx = await context()
    const webServer = new FakeWebServer(ctx)
    await ctx.plugin(OneBotBot, raw({ protocol: 'ws-reverse' }))
    expect(webServer.upgrades).toHaveLength(1)
    expect(webServer.upgrades[0]?.path).toBe('/onebot')
    await ctx.fiber.dispose()
    expect(webServer.upgrades).toHaveLength(0)
  })

  it('starts the http branch on a profile webServer and goes online', async () => {
    const ctx = await context()
    const webServer = new FakeWebServer(ctx)
    await ctx.plugin(
      OneBotBot,
      raw({ protocol: 'http', endpoint: 'http://127.0.0.1:5700' }),
    )
    const bot = botOf(ctx)
    expect(webServer.routes).toHaveLength(1)
    expect(bot.status).toBe(Status.ONLINE)
    await ctx.fiber.dispose()
    expect(webServer.routes).toHaveLength(0)
  })

  it('disconnects its transport when the plugin is disposed', async () => {
    const ctx = await context()
    const { sockets } = hookWebSocket(ctx)
    await ctx.plugin(
      OneBotBot,
      raw({ protocol: 'ws', endpoint: 'ws://127.0.0.1:6700' }),
    )
    await answerLogin(sockets[0]!)
    await until(() => botOf(ctx).status === Status.ONLINE)
    await ctx.fiber.dispose()
    expect(sockets[0]?.closed?.code).toBe(1000)
  })
})
