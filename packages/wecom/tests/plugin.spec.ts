import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WecomApiError, WecomBot } from '../src/adapter.ts'
import type { FakeWebServer } from './mount.ts'
import {
  AGENT_ID,
  answering,
  callsTo,
  CORP_ID,
  hookApi,
  jsonAnswer,
  mountWecom,
  OTHER_AGENT_ID,
  USER_ID,
  wecomConfig,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GET_TOKEN = '/cgi-bin/gettoken'
const AGENT_GET = '/cgi-bin/agent/get'

/** The platform stand-in of a successful connect. */
function platform(agentid = Number(AGENT_ID)) {
  return answering({
    [GET_TOKEN]: () =>
      jsonAnswer({ errcode: 0, access_token: 'token-1', expires_in: 7_200 }),
    [AGENT_GET]: () =>
      jsonAnswer({
        errcode: 0,
        agentid,
        name: 'DSH assistant',
        square_logo_url: 'https://example.com/logo.png',
      }),
  })
}

describe('the plugin identity', () => {
  it('registers itself under the configured application id', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    expect(bot.id).toBe('wecom:218')
    expect(bot.platform).toBe('wecom')
    expect(bot.adapterName).toBe('wecom')
    expect(bot.selfId).toBe(AGENT_ID)
    expect(Object.keys(bot.modes)).toEqual(['markdown'])
    expect(bot.modeOrder).toEqual(['markdown'])
    expect(ctx.satori.toJSON().logins.map((login) => login.id)).toContain(
      'wecom:218',
    )
    expect(bot.config.corpId).toBe(CORP_ID)
  })

  it('registers the inbound media route', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    expect(
      bot._internalRouter.routes.map((entry) =>
        entry.keys.map((key) => key.name),
      ),
    ).toEqual([['mediaId']])
  })

  it('classifies a platform failure through the adapter', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    expect(
      bot.classify(new WecomApiError('wecom: failed', { errcode: 40001 })),
    ).toMatchObject({ kind: 'permission', published: 'no' })
  })
})

describe('connect', () => {
  it('mints the token, reads the application, registers the route and comes online', async () => {
    const { ctx, bot } = await mountWecom({}, { webServer: true })
    contexts.push(ctx)
    const calls = hookApi(ctx, platform())
    await bot.start()
    expect(callsTo(calls, GET_TOKEN)).toHaveLength(1)
    expect(callsTo(calls, AGENT_GET)).toHaveLength(1)
    expect(callsTo(calls, AGENT_GET)[0]!.query.get('agentid')).toBe(AGENT_ID)
    expect(bot.status).toBe(Status.ONLINE)
    expect(bot.user).toEqual({
      id: AGENT_ID,
      name: 'DSH assistant',
      avatar: 'https://example.com/logo.png',
      isBot: true,
    })
    const webServer = ctx.get('webServer') as FakeWebServer
    expect(webServer.routes.map((route) => route.path)).toEqual(['/wecom'])
    await bot.stop()
    expect(webServer.routes).toEqual([])
    expect(bot.status).toBe(Status.OFFLINE)
  })

  it('refuses an application id the platform answers with another value', async () => {
    const { ctx, bot } = await mountWecom({}, { webServer: true })
    contexts.push(ctx)
    hookApi(ctx, platform(Number(OTHER_AGENT_ID)))
    const error = vi.spyOn(ctx.logger, 'error')
    await expect(bot.connect()).rejects.toThrow(
      /agentId is 218 but agent\/get returned 219/,
    )
    expect(error).toHaveBeenCalled()
    expect(bot.status).toBe(Status.OFFLINE)
  })

  it('fails loudly on a configuration the callback cannot decrypt with', async () => {
    const { ctx } = await mountWecom()
    contexts.push(ctx)
    const empty = new WecomBot(ctx, wecomConfig({ aesKey: '' }))
    const error = vi.spyOn(ctx.logger, 'error')
    await expect(empty.connect()).rejects.toThrow(/aesKey/)
    expect(error).toHaveBeenCalled()
    expect(empty.status).toBe(Status.OFFLINE)
  })

  it('surfaces a token refusal instead of sending with an empty token', async () => {
    const { ctx, bot } = await mountWecom({}, { webServer: true })
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        [GET_TOKEN]: () =>
          jsonAnswer({ errcode: 40001, errmsg: 'invalid secret' }),
      }),
    )
    await expect(bot.connect()).rejects.toThrow(/invalid secret/)
    expect(bot.status).toBe(Status.OFFLINE)
  })
})

describe('the direct chat', () => {
  it('addresses the member by the callback userid', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    expect(USER_ID).toBe('zhangsan')
    expect(
      bot.resourceScope({ chat: { id: USER_ID, type: 'direct' } }, 'image'),
    ).toBe('wecom:218')
  })
})
