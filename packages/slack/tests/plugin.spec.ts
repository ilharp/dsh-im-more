import { describe, expect, it } from 'vitest'
import { SlackBot } from '../src/adapter.ts'
import {
  answering,
  hookApi,
  hookWebSocket,
  jsonAnswer,
  mountSlack,
  until,
} from './mount.ts'

/** Answer `auth.test` with one account and `apps.connections.open` with a connection URL. */
function identityAnswers(userId = 'U0BOT') {
  return answering({
    '/api/auth.test': () =>
      jsonAnswer({
        ok: true,
        user_id: userId,
        user: 'deepseek',
        team_id: 'T1',
        team: 'Example',
        bot_id: 'B1',
      }),
    '/api/apps.connections.open': () =>
      jsonAnswer({ ok: true, url: 'wss://slack.test/link' }),
  })
}

describe('plugin wiring', () => {
  it('registers itself under the configured identity', async () => {
    const { ctx, bot } = await mountSlack()
    expect(bot.id).toBe('slack:U0BOT')
    expect(bot.platform).toBe('slack')
    expect(bot.selfId).toBe('U0BOT')
    expect(ctx.satori.toJSON().logins.map((login) => login.id)).toContain(
      'slack:U0BOT',
    )
    expect(Object.keys(bot.modes)).toEqual(['mrkdwn'])
    expect(bot.modeOrder).toEqual(['mrkdwn'])
    await ctx.fiber.dispose()
  })

  it('refuses a protocol whose credential is missing', async () => {
    const { ctx, bot } = await mountSlack()
    expect(() => new SlackBot(bot.ctx, { ...bot.config, token: '' })).toThrow(
      /needs token/,
    )
    await ctx.fiber.dispose()
  })

  it('verifies the configured selfId against auth.test', async () => {
    const { ctx, bot } = await mountSlack()
    hookApi(ctx, identityAnswers('U0OTHER'))
    await expect(bot.connect()).rejects.toThrow(/selfId/)
    expect(bot.status).toBe(0)
    await ctx.fiber.dispose()
  })

  it('starts the Socket Mode transport and records the verified identity', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, identityAnswers())
    const { dials } = hookWebSocket(ctx)
    await bot.connect()
    expect(calls[0]!.path).toBe('/api/auth.test')
    expect(bot.user).toMatchObject({
      id: 'U0BOT',
      name: 'deepseek',
      isBot: true,
    })
    expect(bot.teamId).toBe('T1')
    await until(() => dials.length === 1)
    expect(dials[0]).toBe('wss://slack.test/link')
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('starts the Events API transport from the profile web server', async () => {
    const { ctx, bot } = await mountSlack(
      { protocol: 'http', signing: 'secret' },
      { webServer: true },
    )
    hookApi(ctx, identityAnswers())
    await bot.connect()
    const webServer = ctx.get('webServer') as { routes: { path: string }[] }
    expect(webServer.routes.map((route) => route.path)).toEqual(['/slack'])
    expect(bot.status).toBe(1)
    await bot.disconnect()
    expect(webServer.routes).toEqual([])
    await ctx.fiber.dispose()
  })

  it('fails to connect without a web server for the Events API', async () => {
    const { ctx, bot } = await mountSlack({
      protocol: 'http',
      signing: 'secret',
    })
    hookApi(ctx, identityAnswers())
    await expect(bot.connect()).rejects.toThrow(/webServer/)
    expect(bot.status).toBe(0)
    await ctx.fiber.dispose()
  })
})
