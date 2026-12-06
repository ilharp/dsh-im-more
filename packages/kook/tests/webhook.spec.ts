import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KookWebhook } from '../src/adapter.ts'
import type { FakeWebServer } from './mount.ts'
import { fakeRequest, fakeResponse, messageEvent, mountKook } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount a webhook bot with a fake web server. */
async function mountWebhook() {
  const mounted = await mountKook(
    { protocol: 'http', verifyToken: 'verify-token' },
    { webServer: true },
  )
  contexts.push(mounted.ctx)
  const webServer = mounted.ctx.get('webServer') as FakeWebServer
  const webhook = new KookWebhook(mounted.bot)
  return { ...mounted, webServer, webhook }
}

/** One webhook body carrying a message whose token matches. */
function webhookBody(d: Record<string, unknown> = messageEvent()): string {
  return JSON.stringify({ d: { ...d, verify_token: 'verify-token' } })
}

describe('route registration', () => {
  it('registers an anonymous exact route and goes online', async () => {
    const { bot, webServer, webhook } = await mountWebhook()
    await webhook.start()
    expect(webServer.routes).toHaveLength(1)
    expect(webServer.routes[0]).toMatchObject({
      kind: 'exact',
      path: '/kook',
      auth: 'anonymous',
    })
    expect(bot.status).toBe(1)
    await webhook.stop()
    expect(webServer.routes).toHaveLength(0)
  })

  it('logs the missing web server and keeps the ws hint', async () => {
    const { ctx, bot } = await mountKook({
      protocol: 'http',
      verifyToken: 'verify-token',
    })
    contexts.push(ctx)
    const errors = vi.spyOn(ctx.logger, 'error')
    const webhook = new KookWebhook(bot)
    await expect(webhook.start()).rejects.toThrow(/webServer.*ws/)
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('profile-provided webServer'),
    )
  })
})

describe('request handling', () => {
  it('refuses a non-POST request', async () => {
    const { webServer, webhook } = await mountWebhook()
    await webhook.start()
    const { response, state } = fakeResponse()
    await webServer.routes[0]!.handler(fakeRequest('{}', {}, 'GET'), response)
    expect(state.status).toBe(405)
    await webhook.stop()
  })

  it('answers the challenge handshake', async () => {
    const { webServer, webhook } = await mountWebhook()
    await webhook.start()
    const { response, state } = fakeResponse()
    await webServer.routes[0]!.handler(
      fakeRequest(
        webhookBody({
          channel_type: 'WEBHOOK_CHALLENGE',
          challenge: 'abc123',
        }),
      ),
      response,
    )
    expect(state.status).toBe(200)
    expect(JSON.parse(state.body)).toEqual({ challenge: 'abc123' })
    await webhook.stop()
  })

  it('refuses a challenge with another verify_token', async () => {
    const { webServer, webhook } = await mountWebhook()
    await webhook.start()
    const { response, state } = fakeResponse()
    await webServer.routes[0]!.handler(
      fakeRequest(
        JSON.stringify({
          d: {
            channel_type: 'WEBHOOK_CHALLENGE',
            challenge: 'abc',
            verify_token: 'wrong',
          },
        }),
      ),
      response,
    )
    expect(state.status).toBe(403)
    await webhook.stop()
  })

  it('refuses an event with another verify_token before decoding it', async () => {
    const { bot, webServer, webhook } = await mountWebhook()
    await webhook.start()
    let received = 0
    bot.receive = async () => {
      received += 1
    }
    const { response, state } = fakeResponse()
    await webServer.routes[0]!.handler(
      fakeRequest(
        JSON.stringify({
          d: { ...messageEvent(), verify_token: 'wrong' },
        }),
      ),
      response,
    )
    expect(state.status).toBe(403)
    expect(received).toBe(0)
    await webhook.stop()
  })

  it('confirms a request only after intake accepted it', async () => {
    const { bot, webServer, webhook } = await mountWebhook()
    await webhook.start()
    let release: (() => void) | undefined
    bot.receive = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    const { response, state } = fakeResponse()
    const handling = webServer.routes[0]!.handler(
      fakeRequest(webhookBody()),
      response,
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(state.status).toBe(0)
    release?.()
    await handling
    expect(state.status).toBe(200)
    await webhook.stop()
  })

  it('answers 500 when intake rejects the frame', async () => {
    const { ctx, bot, webServer, webhook } = await mountWebhook()
    await webhook.start()
    vi.spyOn(ctx.logger, 'warn')
    bot.receive = async () => {
      throw new Error('store is closed')
    }
    const { response, state } = fakeResponse()
    await webServer.routes[0]!.handler(fakeRequest(webhookBody()), response)
    expect(state.status).toBe(500)
    await webhook.stop()
  })

  it('answers 400 for a body that is not JSON', async () => {
    const { webServer, webhook } = await mountWebhook()
    await webhook.start()
    const { response, state } = fakeResponse()
    await webServer.routes[0]!.handler(fakeRequest('deflated bytes'), response)
    expect(state.status).toBe(400)
    await webhook.stop()
  })

  it('keeps the bot online while a message is handled', async () => {
    const { bot, webServer, webhook } = await mountWebhook()
    await webhook.start()
    const received: string[] = []
    bot.receive = async (session) => {
      received.push(session.event.id ?? '')
    }
    const { response } = fakeResponse()
    await webServer.routes[0]!.handler(fakeRequest(webhookBody()), response)
    expect(received).toEqual(['msg-1'])
    expect(bot.status).toBe(1)
    await webhook.stop()
  })
})
