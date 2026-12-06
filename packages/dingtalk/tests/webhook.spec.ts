import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  DingtalkWebhook,
  matchesSign,
  signOf,
  TIMESTAMP_WINDOW_MS,
} from '../src/adapter.ts'
import type { FakeWebServer, FakeRoute } from './mount.ts'
import {
  answering,
  captureSessions,
  fakeRequest,
  fakeResponse,
  groupBody,
  hookApi,
  mountDingtalk,
} from './mount.ts'
import type { DingtalkConfig } from '../src/adapter.ts'

/** Mount the HTTP transport behind a fake web server. */
async function mountWebhook(overrides: Partial<DingtalkConfig> = {}) {
  const mounted = await mountDingtalk(
    { protocol: 'http', ...overrides },
    { webServer: true },
  )
  hookApi(mounted.ctx, answering({}))
  const transport = new DingtalkWebhook(mounted.bot)
  const sessions = captureSessions(mounted.bot)
  return { ...mounted, transport, sessions }
}

/** The only route the transport registered. */
function routeOf(webServer: FakeWebServer): FakeRoute {
  return webServer.routes[0]!
}

/** One signed request of a callback body. */
function signedRequest(
  body: string,
  options: {
    timestamp?: number
    sign?: string
    method?: string
  } = {},
) {
  const timestamp = options.timestamp ?? Date.now()
  return fakeRequest(
    body,
    {
      timestamp: String(timestamp),
      sign: options.sign ?? signOf('secret', String(timestamp)),
    },
    options.method ?? 'POST',
  )
}

describe('route registration', () => {
  it('registers one anonymous exact route at the configured path', async () => {
    const { ctx, transport } = await mountWebhook({ path: '/dingtalk/' })
    const webServer = ctx.get('webServer') as FakeWebServer
    await transport.start()
    expect(webServer.routes).toHaveLength(1)
    expect(routeOf(webServer)).toMatchObject({
      kind: 'exact',
      path: '/dingtalk',
      auth: 'anonymous',
    })
    await transport.stop()
    expect(webServer.routes).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('fails to start without a web server', async () => {
    const { ctx, bot } = await mountDingtalk({ protocol: 'http' })
    const error = vi.spyOn(ctx.logger, 'error')
    const transport = new DingtalkWebhook(bot)
    await expect(transport.start()).rejects.toThrow(/webServer/)
    expect(error.mock.calls[0]?.[0]).toContain('webServer')
    await ctx.fiber.dispose()
  })

  it('marks the bot online once the route is registered', async () => {
    const { ctx, bot, transport } = await mountWebhook()
    await transport.start()
    expect(bot.status).toBe(Status.ONLINE)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('loads the access token before it accepts callbacks', async () => {
    const { ctx, bot } = await mountDingtalk(
      { protocol: 'http' },
      { webServer: true },
    )
    const calls = hookApi(ctx, answering({}))
    await new DingtalkWebhook(bot).start()
    expect(calls[0]!.path).toBe('/v1.0/oauth2/accessToken')
    await ctx.fiber.dispose()
  })
})

describe('request checks', () => {
  it('answers 405 to a method other than POST', async () => {
    const { ctx, transport } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(
      signedRequest('{}', { method: 'GET' }),
      response,
    )
    expect(state.status).toBe(405)
    await ctx.fiber.dispose()
  })

  it('answers 401 without reading the body when the headers are missing', async () => {
    const { ctx, transport } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const request = fakeRequest(String(groupBody()), {})
    // A body that would fail to parse proves the request was refused before it was read.
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(request, response)
    expect(state.status).toBe(401)
    await ctx.fiber.dispose()
  })

  it('answers 401 when the timestamp is more than an hour away', async () => {
    const { ctx, transport } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const stale = Date.now() - TIMESTAMP_WINDOW_MS - 1_000
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(
      signedRequest(JSON.stringify(groupBody()), { timestamp: stale }),
      response,
    )
    expect(state.status).toBe(401)
    await ctx.fiber.dispose()
  })

  it('answers 401 for an unparsable timestamp', async () => {
    const { ctx, transport } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(
      signedRequest(JSON.stringify(groupBody()), { timestamp: Number.NaN }),
      response,
    )
    expect(state.status).toBe(401)
    await ctx.fiber.dispose()
  })

  it('answers 400 for a body that is not JSON', async () => {
    const { ctx, transport } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(signedRequest('not json'), response)
    expect(state.status).toBe(400)
    await ctx.fiber.dispose()
  })

  it('answers 401 for a wrong signature', async () => {
    const { ctx, transport } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(
      signedRequest(JSON.stringify(groupBody()), { sign: 'nope' }),
      response,
    )
    expect(state.status).toBe(401)
    await ctx.fiber.dispose()
  })

  it('compares signatures in constant time and rejects a different length', () => {
    const expected = signOf('secret', '1750000000000')
    expect(matchesSign(expected, expected)).toBe(true)
    expect(matchesSign(expected, expected.slice(1))).toBe(false)
    expect(matchesSign(expected, `${expected}x`)).toBe(false)
  })

  it('computes the signature over timestamp and secret', () => {
    // The platform signs `timestamp + "\n" + secret` with the secret as the HMAC key.
    const expected = createHmac('sha256', 'secret')
      .update('123\nsecret')
      .digest('base64')
    expect(signOf('secret', '123')).toBe(expected)
  })
})

describe('accepted callbacks', () => {
  it('answers 200 and hands the decoded message to intake', async () => {
    const { ctx, transport, sessions } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(
      signedRequest(JSON.stringify(groupBody())),
      response,
    )
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.message?.id).toBe('msg-1')
    await ctx.fiber.dispose()
  })

  it('answers 200 for a quota failure without a session', async () => {
    const { ctx, transport, sessions } = await mountWebhook()
    await transport.start()
    const webServer = ctx.get('webServer') as FakeWebServer
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(
      signedRequest(
        JSON.stringify({ errorCode: 20001, errorMessage: 'quota' }),
      ),
      response,
    )
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('answers 500 when intake failed, so the platform may resend', async () => {
    const { ctx, bot, transport } = await mountWebhook()
    await transport.start()
    bot.receive = async () => {
      throw new Error('intake down')
    }
    const webServer = ctx.get('webServer') as FakeWebServer
    const { response, state } = fakeResponse()
    await routeOf(webServer).handler(
      signedRequest(JSON.stringify(groupBody())),
      response,
    )
    expect(state.status).toBe(500)
    await ctx.fiber.dispose()
  })
})
