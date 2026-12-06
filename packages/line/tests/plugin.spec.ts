import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import { Config, LineBot } from '../src/adapter.ts'
import type { LineConfig } from '../src/adapter.ts'
import type { BotInfoResponse } from '../src/types/index.ts'
import { FakeWebServer, PUBLIC_URL, SELF_ID } from './mount.ts'

/** The answer of `GET /v2/bot/info` for a bot whose id matches the fixture. */
function botInfo(userId = SELF_ID): BotInfoResponse {
  return {
    userId,
    basicId: '@dshbot',
    displayName: 'DSH bot',
    chatMode: 'chat',
    markAsReadMode: 'auto',
  }
}

/** One recorded platform call. */
interface Call {
  method: string
  path: string
}

/**
 * Answer the three calls `connect` makes, and nothing else.
 * @param ctx - the context whose `http` service makes the calls.
 * @param info - the `getBotInfo` answer.
 * @returns the recorded calls.
 */
function hookPlatform(ctx: Context, info: BotInfoResponse = botInfo()): Call[] {
  const calls: Call[] = []
  ctx.on('http/fetch', async (url, init) => {
    const method = init.method ?? 'GET'
    calls.push({ method, path: url.pathname })
    if (url.pathname === '/v2/bot/info' && method === 'GET') {
      return Response.json(info)
    }
    if (
      url.pathname === '/v2/bot/channel/webhook/endpoint' &&
      method === 'PUT'
    ) {
      return Response.json({})
    }
    if (
      url.pathname === '/v2/bot/channel/webhook/endpoint' &&
      method === 'GET'
    ) {
      return Response.json({
        endpoint: `${PUBLIC_URL}/line`,
        active: true,
      })
    }
    throw new Error(`unexpected request ${method} ${url.pathname}`)
  })
  return calls
}

/** One plugin row's config. */
function lineConfig(overrides: Partial<LineConfig> = {}): LineConfig {
  return Config({
    token: 'channel-token',
    secret: 'channel-secret',
    selfId: SELF_ID,
    publicUrl: PUBLIC_URL,
    ...overrides,
  } as LineConfig)
}

/** Load the adapter as a service on a fresh context. */
async function loadPlugin(
  options: {
    info?: BotInfoResponse
    config?: Partial<LineConfig>
    webServer?: boolean
    /** Hand the class a raw row instead of a normalized config, as the Loader does. */
    raw?: boolean
  } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer !== false) await ctx.plugin(FakeWebServer)
  const calls = hookPlatform(ctx, options.info)
  const config =
    options.raw === true
      ? ({
          token: 'channel-token',
          secret: 'channel-secret',
          selfId: SELF_ID,
          publicUrl: PUBLIC_URL,
          ...options.config,
        } as LineConfig)
      : lineConfig(options.config)
  await ctx.plugin(LineBot, config)
  const bot = ctx.bots.find(
    (candidate) => candidate.id === `line:${SELF_ID}`,
  ) as LineBot | undefined
  return { ctx, bot, calls }
}

describe('plugin lifecycle', () => {
  it('loads as a service, verifies its identity and comes online', async () => {
    const { ctx, bot } = await loadPlugin()
    expect(bot).toBeDefined()
    expect(bot?.selfId).toBe(SELF_ID)
    expect(bot?.status).toBe(Status.ONLINE)
    expect(bot?.user).toEqual({
      id: SELF_ID,
      name: 'DSH bot',
      isBot: true,
    })
    await ctx.fiber.dispose()
  })

  it('applies its schema to a raw profile row', async () => {
    const { ctx, bot } = await loadPlugin({ raw: true })
    expect(bot?.config.webhook.path).toBe('/line')
    expect(bot?.config.media.path).toBe('/line-media')
    await ctx.fiber.dispose()
  })

  it('stays offline and logs when getBotInfo reports another channel', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    await ctx.plugin(FakeWebServer)
    hookPlatform(ctx, botInfo('Uffffffffffffffffffffffffffffffff'))
    const errors = vi.spyOn(ctx.logger, 'error')
    await ctx.plugin(LineBot, lineConfig())
    const bot = ctx.bots.find(
      (candidate) => candidate.id === `line:${SELF_ID}`,
    ) as LineBot | undefined
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(errors).toHaveBeenCalledWith(
      'line: connect failed: %s',
      `line: selfId is ${SELF_ID} but getBotInfo returned Uffffffffffffffffffffffffffffffff`,
    )
    await ctx.fiber.dispose()
  })

  it('registers the webhook route, the media route and the channel endpoint', async () => {
    const { ctx, calls } = await loadPlugin()
    const webServer = ctx.get('webServer') as FakeWebServer
    expect(webServer.routes.map((route) => [route.kind, route.path])).toEqual([
      ['exact', '/line'],
      ['prefix', '/line-media'],
    ])
    expect(calls).toEqual([
      { method: 'GET', path: '/v2/bot/info' },
      { method: 'PUT', path: '/v2/bot/channel/webhook/endpoint' },
      { method: 'GET', path: '/v2/bot/channel/webhook/endpoint' },
    ])
    await ctx.fiber.dispose()
  })

  it('releases both routes on disconnect', async () => {
    const { ctx, bot } = await loadPlugin()
    const webServer = ctx.get('webServer') as FakeWebServer
    expect(webServer.routes).toHaveLength(2)
    await bot?.stop()
    expect(webServer.routes).toHaveLength(0)
    expect(bot?.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })

  it('stays offline and logs when getBotInfo fails', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    await ctx.plugin(FakeWebServer)
    const errors = vi.spyOn(ctx.logger, 'error')
    ctx.on('http/fetch', async () =>
      Response.json(
        { message: 'Valid channel access token is not specified' },
        { status: 401 },
      ),
    )
    await ctx.plugin(LineBot, lineConfig())
    const bot = ctx.bots.find(
      (candidate) => candidate.id === `line:${SELF_ID}`,
    ) as LineBot | undefined
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(errors).toHaveBeenCalledWith(
      'line: connect failed: %s',
      expect.stringContaining('401'),
    )
    await ctx.fiber.dispose()
  })

  it('refuses a public base that is not https before any request', async () => {
    const { ctx, bot, calls } = await loadPlugin({
      config: { publicUrl: 'http://bot.example.com' },
    })
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(String(bot?.error)).toContain('https')
    expect(calls).toHaveLength(0)
    await ctx.fiber.dispose()
  })
})
