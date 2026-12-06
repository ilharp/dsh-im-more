import { describe, expect, it, vi } from 'vitest'
import { matchesSignature, signatureOf, SlackWebhook } from '../src/adapter.ts'
import type { FakeWebServer } from './mount.ts'
import {
  fakeRequest,
  fakeResponse,
  hookApi,
  jsonAnswer,
  mountSlack,
} from './mount.ts'

/** Mount the Events API transport behind a fake web server. */
async function mountWebhook(overrides: Record<string, unknown> = {}) {
  const mounted = await mountSlack(
    { protocol: 'http', signing: 'signing-secret', ...overrides },
    { webServer: true },
  )
  const transport = new SlackWebhook(mounted.bot)
  await transport.start()
  const webServer = mounted.ctx.get('webServer') as FakeWebServer
  const route = webServer.routes[0]!
  return { ...mounted, transport, route, webServer }
}

/** One signed JSON request. */
function signedRequest(
  body: string,
  options: {
    timestamp?: number
    signature?: string
    contentType?: string
    method?: string
    retry?: string
  } = {},
) {
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000)
  const headers: Record<string, string> = {
    'content-type': options.contentType ?? 'application/json',
    'x-slack-request-timestamp': String(timestamp),
    'x-slack-signature':
      options.signature ??
      signatureOf('signing-secret', String(timestamp), body),
    ...(options.retry === undefined
      ? {}
      : { 'x-slack-retry-num': options.retry }),
  }
  return fakeRequest(body, headers, options.method ?? 'POST')
}

/** The body of one event callback. */
function callback(event: Record<string, unknown>, eventId = 'Ev-1'): string {
  return JSON.stringify({
    type: 'event_callback',
    event_id: eventId,
    event: {
      type: 'message',
      text: 'hello',
      ts: '1750000000.000100',
      channel: 'C1',
      channel_type: 'channel',
      user: 'U1',
      ...event,
    },
  })
}

describe('route registration', () => {
  it('registers one anonymous exact route at the configured path', async () => {
    const { ctx, route, webServer, transport } = await mountWebhook()
    expect(webServer.routes).toHaveLength(1)
    expect(route).toMatchObject({
      kind: 'exact',
      path: '/slack',
      auth: 'anonymous',
    })
    await transport.stop()
    expect(webServer.routes).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('fails to start without a web server', async () => {
    const { ctx, bot } = await mountSlack({ protocol: 'http' })
    const error = vi.spyOn(ctx.logger, 'error')
    await expect(new SlackWebhook(bot).start()).rejects.toThrow(/webServer/)
    expect(error).toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})

describe('request authentication', () => {
  it('refuses a method other than POST', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    await route.handler(signedRequest('{}', { method: 'GET' }), response)
    expect(state.status).toBe(405)
    expect(state.headers.allow).toBe('POST')
    await ctx.fiber.dispose()
  })

  it('refuses a form body', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    await route.handler(
      fakeRequest('payload=%7B%7D', {
        'content-type': 'application/x-www-form-urlencoded',
      }),
      response,
    )
    expect(state.status).toBe(400)
    await ctx.fiber.dispose()
  })

  it('refuses a request without a signature', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    await route.handler(
      fakeRequest('{}', { 'content-type': 'application/json' }),
      response,
    )
    expect(state.status).toBe(401)
    await ctx.fiber.dispose()
  })

  it('refuses a timestamp outside the five-minute window', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    const stale = Math.floor(Date.now() / 1000) - 6 * 60
    await route.handler(signedRequest('{}', { timestamp: stale }), response)
    expect(state.status).toBe(403)
    await ctx.fiber.dispose()
  })

  it('refuses a signature that does not cover the body', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    await route.handler(
      signedRequest('{"a":1}', { signature: `v0=${'0'.repeat(64)}` }),
      response,
    )
    expect(state.status).toBe(403)
    await ctx.fiber.dispose()
  })

  it('compares signatures of different lengths without failing', () => {
    expect(matchesSignature('v0=aaaa', 'v0=aaaa')).toBe(true)
    expect(matchesSignature('v0=aaaa', 'v0=aaa')).toBe(false)
    expect(matchesSignature('v0=aaaa', 'v0=bbbb')).toBe(false)
  })

  it('refuses a body that is not JSON', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    await route.handler(signedRequest('not json'), response)
    expect(state.status).toBe(400)
    await ctx.fiber.dispose()
  })
})

describe('event delivery', () => {
  it('answers the URL verification challenge', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    const body = JSON.stringify({
      type: 'url_verification',
      challenge: 'abc123',
    })
    await route.handler(signedRequest(body), response)
    expect(state.status).toBe(200)
    expect(JSON.parse(state.body)).toEqual({ challenge: 'abc123' })
    await ctx.fiber.dispose()
  })

  it('confirms an event before intake runs', async () => {
    const { ctx, bot, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    let confirmedWhenReceived: boolean | undefined
    bot.receive = async () => {
      confirmedWhenReceived = state.headersSent
    }
    await route.handler(signedRequest(callback({})), response)
    expect(state.status).toBe(200)
    expect(state.body).toBe('ok')
    expect(confirmedWhenReceived).toBe(true)
    await ctx.fiber.dispose()
  })

  it('keeps the confirmation when intake fails', async () => {
    const { ctx, bot, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    const error = vi.spyOn(ctx.logger, 'error')
    bot.receive = async () => {
      throw new Error('storage is down')
    }
    await route.handler(signedRequest(callback({})), response)
    expect(state.status).toBe(200)
    expect(error).toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('answers 200 and drops an event this adapter does not carry', async () => {
    const { ctx, bot, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    let received = 0
    bot.receive = async () => {
      received += 1
    }
    await route.handler(
      signedRequest(
        JSON.stringify({
          type: 'event_callback',
          event_id: 'Ev-2',
          event: { type: 'channel_left', channel: 'C1' },
        }),
      ),
      response,
    )
    expect(state.status).toBe(200)
    expect(received).toBe(0)
    await ctx.fiber.dispose()
  })

  it('logs the redelivery headers without skipping the event', async () => {
    const { ctx, bot, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    const debug = vi.spyOn(ctx.logger, 'debug')
    let received = 0
    bot.receive = async () => {
      received += 1
    }
    await route.handler(signedRequest(callback({}), { retry: '2' }), response)
    expect(state.status).toBe(200)
    expect(received).toBe(1)
    expect(debug).toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('drops an event type it does not know with a 200', async () => {
    const { ctx, route } = await mountWebhook()
    const { response, state } = fakeResponse()
    await route.handler(
      signedRequest(JSON.stringify({ type: 'app_rate_limited' })),
      response,
    )
    expect(state.status).toBe(200)
    await ctx.fiber.dispose()
  })
})

describe('transport start', () => {
  it('goes online once the route is registered', async () => {
    const { ctx, bot } = await mountSlack(
      { protocol: 'http', signing: 's' },
      { webServer: true },
    )
    hookApi(ctx, () => jsonAnswer({ ok: true }))
    await new SlackWebhook(bot).start()
    expect(bot.status).toBe(1)
    await ctx.fiber.dispose()
  })
})
