import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { signatureOf } from '../src/transport/shared.ts'
import {
  FakeWebServer,
  fakeRequest,
  fakeResponse,
  mountOneBot,
} from './mount.ts'
import type { FakeRoute } from './mount.ts'

/** One event report body. */
const report = {
  post_type: 'message',
  message_type: 'group',
  group_id: 200,
  message_id: 7,
  time: 1_700_000_000,
  sender: { user_id: 300, nickname: 'Ann' },
  message: [{ type: 'text', data: { text: 'hi' } }],
}

/** Mount an http-protocol bot with the given secret and token. */
async function mountHttp(
  options: Partial<{ secret: string; token: string }> = {},
) {
  const mounted = await mountOneBot({
    protocol: 'http',
    endpoint: 'http://127.0.0.1:5700',
    ...options,
  })
  const webServer = new FakeWebServer(mounted.ctx)
  await mounted.bot.connect()
  const route = webServer.routes[0]!
  return { ...mounted, webServer, route }
}

/** Deliver one report through the route. */
async function deliver(
  route: FakeRoute,
  body: string,
  headers: Record<string, string> = {},
  method = 'POST',
) {
  const { response, state } = fakeResponse()
  await route.handler(fakeRequest(body, headers, method), response)
  return state
}

/** Answer one outbound call, recording its URL and headers. */
function hookHttp(ctx: Context) {
  const calls: { url: string; body: string; headers: Headers }[] = []
  ctx.on('http/fetch', (url, init) => {
    calls.push({
      url: url.href,
      body: String(init.body ?? ''),
      headers: new Headers(init.headers as Record<string, string> | undefined),
    })
    return Promise.resolve(
      new Response(
        JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 5 } }),
        { headers: { 'content-type': 'application/json' } },
      ),
    )
  })
  return calls
}

describe('http transport', () => {
  it('claims the event route, goes online and releases it on stop', async () => {
    const { ctx, bot, webServer, route } = await mountHttp()
    expect(webServer.routes).toHaveLength(1)
    expect(route.path).toBe('/onebot')
    expect(route.auth).toBe('anonymous')
    expect(bot.status).toBe(Status.ONLINE)
    await bot.disconnect()
    expect(webServer.routes).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('posts each action to {endpoint}/{action} with a Bearer token', async () => {
    const { ctx, bot } = await mountHttp({ token: 's3cret' })
    const calls = hookHttp(ctx)
    await bot.internal.getStatus()
    expect(calls[0]?.url).toBe('http://127.0.0.1:5700/get_status')
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer s3cret')
    expect(calls[0]?.body).toBe('{}')
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('sends no Authorization header without a token', async () => {
    const { ctx, bot } = await mountHttp()
    const calls = hookHttp(ctx)
    await bot.internal.getStatus()
    expect(calls[0]?.headers.get('authorization')).toBeNull()
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('accepts a correctly signed report and answers 204', async () => {
    const { ctx, bot, route } = await mountHttp({ secret: 'shh' })
    const received: string[] = []
    bot.receive = async (session) => {
      received.push(session.event.id ?? '')
    }
    const body = JSON.stringify(report)
    const state = await deliver(route, body, {
      'x-signature': signatureOf('shh', report),
      'x-self-id': '10000',
    })
    expect(state.status).toBe(204)
    expect(received).toEqual(['message:7:1700000000'])
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('refuses a report without a signature with 401', async () => {
    const { ctx, bot, route } = await mountHttp({ secret: 'shh' })
    let calls = 0
    bot.receive = async () => {
      calls += 1
    }
    const state = await deliver(route, JSON.stringify(report), {
      'x-self-id': '10000',
    })
    expect(state.status).toBe(401)
    expect(calls).toBe(0)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('refuses a report with a wrong signature with 403', async () => {
    const { ctx, bot, route } = await mountHttp({ secret: 'shh' })
    let calls = 0
    bot.receive = async () => {
      calls += 1
    }
    const state = await deliver(route, JSON.stringify(report), {
      'x-signature': signatureOf('other', report),
      'x-self-id': '10000',
    })
    expect(state.status).toBe(403)
    expect(calls).toBe(0)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('refuses a report of another account with 403', async () => {
    const { ctx, bot, route } = await mountHttp({ secret: 'shh' })
    const state = await deliver(route, JSON.stringify(report), {
      'x-signature': signatureOf('shh', report),
      'x-self-id': '999',
    })
    expect(state.status).toBe(403)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('refuses a body that is not JSON with 400', async () => {
    const { ctx, bot, route } = await mountHttp()
    const state = await deliver(route, 'not json', { 'x-self-id': '10000' })
    expect(state.status).toBe(400)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('refuses a method other than POST with 405', async () => {
    const { ctx, bot, route } = await mountHttp()
    const state = await deliver(route, '', { 'x-self-id': '10000' }, 'GET')
    expect(state.status).toBe(405)
    expect(state.headers.allow).toBe('POST')
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('answers 500 when the host refused the event', async () => {
    const { ctx, bot, route } = await mountHttp({ secret: 'shh' })
    bot.receive = async () => {
      throw new Error('intake is down')
    }
    const state = await deliver(route, JSON.stringify(report), {
      'x-signature': signatureOf('shh', report),
      'x-self-id': '10000',
    })
    expect(state.status).toBe(500)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })
})
