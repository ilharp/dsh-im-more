import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { DingtalkBot } from '../src/adapter.ts'
import type { FakeWebServer } from './mount.ts'
import {
  answering,
  hookApi,
  hookWebSocket,
  mountDingtalk,
  until,
} from './mount.ts'

describe('plugin wiring', () => {
  it('registers itself under the configured identity', async () => {
    const { ctx, bot } = await mountDingtalk()
    expect(bot.id).toBe('dingtalk:dingtest')
    expect(bot.platform).toBe('dingtalk')
    expect(bot.selfId).toBe('dingtest')
    expect(bot.user).toEqual({ id: 'dingtest', isBot: true })
    expect(ctx.satori.toJSON().logins.map((login) => login.id)).toContain(
      'dingtalk:dingtest',
    )
    expect(Object.keys(bot.modes)).toEqual(['markdown'])
    expect(bot.modeOrder).toEqual(['markdown'])
    await ctx.fiber.dispose()
  })

  it('registers the message media route', async () => {
    const { ctx, bot } = await mountDingtalk()
    const names = bot._internalRouter.routes.map((route) =>
      route.keys.map((key) => key.name),
    )
    expect(names).toEqual([['messageId', 'index']])
    await ctx.fiber.dispose()
  })

  it('fails to connect on an empty credential', async () => {
    const { ctx, bot } = await mountDingtalk()
    const empty = new DingtalkBot(ctx, { ...bot.config, appkey: '' })
    await expect(empty.connect()).rejects.toThrow(/appkey/)
    expect(empty.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })

  it('starts the Stream transport and stops it again', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        '/v1.0/gateway/connections/open': () =>
          Response.json({ endpoint: 'wss://stream.test/link', ticket: 't1' }),
      }),
    )
    const { dials } = hookWebSocket(ctx)
    await bot.start()
    await until(() => dials.length === 1)
    expect(bot.status).toBe(Status.CONNECT)
    await bot.stop()
    expect(bot.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })

  it('starts the HTTP transport from the profile web server', async () => {
    const { ctx, bot } = await mountDingtalk(
      { protocol: 'http' },
      { webServer: true },
    )
    hookApi(ctx, answering({}))
    await bot.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    expect(webServer.routes.map((route) => route.path)).toEqual(['/dingtalk'])
    expect(bot.status).toBe(Status.ONLINE)
    await bot.stop()
    expect(webServer.routes).toEqual([])
    await ctx.fiber.dispose()
  })

  it('fails to connect without a web server for the HTTP transport', async () => {
    const { ctx, bot } = await mountDingtalk({ protocol: 'http' })
    hookApi(ctx, answering({}))
    await expect(bot.connect()).rejects.toThrow(/webServer/)
    expect(bot.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })
})
