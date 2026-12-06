import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LineMediaRoute, LineWebhook } from '../src/adapter.ts'
import type { SetWebhookEndpointRequest } from '../src/types/index.ts'
import type { FakeWebServer } from './mount.ts'
import {
  captureSessions,
  fakeRequest,
  fakeResponse,
  messageEvent,
  mountLine,
  PUBLIC_URL,
  signatureHeader,
  textMessage,
  webhookBody,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>

/** One request whose body reports whether anything read it. */
function watchedRequest(): { request: IncomingMessage; read: () => boolean } {
  let read = false
  const stream = new Readable({
    read() {
      read = true
      this.push(null)
    },
  })
  const request = stream as unknown as IncomingMessage
  request.method = 'POST'
  request.headers = {}
  return { request, read: () => read }
}

/** Mount an adapter with a fake web server and start its webhook route. */
async function startWebhook(options: { active?: boolean } = {}) {
  const mounted = await mountLine({}, { webServer: true })
  contexts.push(mounted.ctx)
  const webServer = mounted.ctx.get('webServer') as FakeWebServer
  const puts: SetWebhookEndpointRequest[] = []
  mounted.bot.internal.setWebhookEndpoint = async (body) => {
    puts.push(body)
    return {}
  }
  mounted.bot.internal.getWebhookEndpoint = async () => ({
    endpoint: `${PUBLIC_URL}/line`,
    active: options.active ?? true,
  })
  const warnings = vi.spyOn(mounted.ctx.logger, 'warn')
  const webhook = new LineWebhook(mounted.bot, webServer)
  webhook.start()
  await webhook.announce()
  const handler = webServer.at('/line')?.handler
  if (handler === undefined)
    throw new Error('the webhook route is not registered')
  return { ...mounted, webServer, webhook, handler, puts, warnings }
}

/** Deliver one webhook body to a started route. */
async function deliver(
  handler: Handler,
  body: string,
  headers: Record<string, string> = {},
) {
  const { response, state } = fakeResponse()
  await handler(fakeRequest(body, headers), response)
  return state
}

/** The signed request of one webhook body. */
async function deliverSigned(handler: Handler, body: string) {
  return await deliver(handler, body, {
    'x-line-signature': signatureHeader(body),
  })
}

describe('webhook transport', () => {
  it('registers the route and points the channel at it', async () => {
    const { webhook, webServer, puts } = await startWebhook()
    expect(webServer.at('/line')).toMatchObject({
      kind: 'exact',
      path: '/line',
      auth: 'anonymous',
    })
    expect(puts).toEqual([{ endpoint: `${PUBLIC_URL}/line` }])
    webhook.stop()
  })

  it('answers 405 to a method other than POST', async () => {
    const { handler } = await startWebhook()
    const { response, state } = fakeResponse()
    await handler(fakeRequest('', {}, 'GET'), response)
    expect(state.status).toBe(405)
    expect(state.headers.allow).toBe('POST')
  })

  it('rejects a request without a signature without reading its body', async () => {
    const { handler } = await startWebhook()
    const { request, read } = watchedRequest()
    const { response, state } = fakeResponse()
    await handler(request, response)
    expect(state.status).toBe(401)
    expect(read()).toBe(false)
  })

  it('rejects a wrong signature', async () => {
    const { handler, bot } = await startWebhook()
    const received = captureSessions(bot)
    const body = JSON.stringify(webhookBody([messageEvent(textMessage('hi'))]))
    const state = await deliver(handler, body, {
      'x-line-signature': signatureHeader(body, 'another-secret'),
    })
    expect(state.status).toBe(401)
    expect(received).toHaveLength(0)
  })

  it('verifies the signature before parsing the body', async () => {
    const { handler } = await startWebhook()
    const state = await deliver(handler, 'not json', {
      'x-line-signature': signatureHeader('not json', 'another-secret'),
    })
    expect(state.status).toBe(401)
  })

  it('answers 400 to a signed body that is not JSON', async () => {
    const { handler, warnings } = await startWebhook()
    const state = await deliverSigned(handler, 'not json')
    expect(state.status).toBe(400)
    expect(warnings).toHaveBeenCalledWith(
      'line: cannot parse a webhook request: %s',
      expect.any(String),
    )
  })

  it('answers 403 when the destination is another channel', async () => {
    const { handler, bot } = await startWebhook()
    const received = captureSessions(bot)
    const body = JSON.stringify(
      webhookBody(
        [messageEvent(textMessage('hi'))],
        'Uffffffffffffffffffffffffffffffff',
      ),
    )
    const state = await deliverSigned(handler, body)
    expect(state.status).toBe(403)
    expect(received).toHaveLength(0)
  })

  it('answers 200 to the eventless body the console sends as a probe', async () => {
    const { handler, bot } = await startWebhook()
    const received = captureSessions(bot)
    const state = await deliverSigned(handler, JSON.stringify(webhookBody([])))
    expect(state.status).toBe(200)
    expect(received).toHaveLength(0)
  })

  it('answers 200 after intake stored one event', async () => {
    const { handler, bot } = await startWebhook()
    const received = captureSessions(bot)
    const body = JSON.stringify(webhookBody([messageEvent(textMessage('hi'))]))
    const state = await deliverSigned(handler, body)
    expect(state.status).toBe(200)
    expect(received).toHaveLength(1)
    expect(received[0]?.message?.id).toBe('msg-1')
  })

  it('processes several events in order', async () => {
    const { handler, bot } = await startWebhook()
    const received: Session[] = []
    bot.receive = async (session) => {
      received.push(session)
    }
    const body = JSON.stringify(
      webhookBody([
        messageEvent(textMessage('first')),
        messageEvent(textMessage('second')),
      ]),
    )
    const state = await deliverSigned(handler, body)
    expect(state.status).toBe(200)
    expect(
      received.map(
        (session) => session.message?.content.children[0]?.children[0],
      ),
    ).toMatchObject([
      { attrs: { content: 'first' } },
      { attrs: { content: 'second' } },
    ])
  })

  it('stops at a failed event and answers 5xx', async () => {
    const { handler, bot, warnings } = await startWebhook()
    let calls = 0
    bot.receive = async () => {
      calls += 1
      throw new Error('intake exploded')
    }
    const body = JSON.stringify(
      webhookBody([
        messageEvent(textMessage('first')),
        messageEvent(textMessage('second')),
      ]),
    )
    const state = await deliverSigned(handler, body)
    expect(state.status).toBe(500)
    expect(calls).toBe(1)
    expect(warnings).toHaveBeenCalledWith(
      'line: webhook delivery failed: %s',
      'intake exploded',
    )
  })

  it('warns when the channel webhook is not active', async () => {
    const { webhook, warnings } = await startWebhook({ active: false })
    expect(warnings).toHaveBeenCalledWith(expect.stringContaining('not active'))
    webhook.stop()
  })

  it('releases the route when the endpoint cannot be set', async () => {
    const mounted = await mountLine({}, { webServer: true })
    contexts.push(mounted.ctx)
    const errors = vi.spyOn(mounted.ctx.logger, 'error')
    const webServer = mounted.ctx.get('webServer') as FakeWebServer
    mounted.bot.internal.setWebhookEndpoint = async () => {
      throw new Error('401 Unauthorized')
    }
    const webhook = new LineWebhook(mounted.bot, webServer)
    webhook.start()
    await expect(webhook.announce()).rejects.toThrow('401 Unauthorized')
    expect(webServer.routes).toHaveLength(0)
    expect(errors).toHaveBeenCalledWith(
      'line: setWebhookEndpoint failed: %s',
      '401 Unauthorized',
    )
  })

  it('releases both routes when the transport stops', async () => {
    const { bot, webServer, webhook } = await startWebhook()
    const media = new LineMediaRoute(bot, webServer)
    media.start()
    expect(webServer.routes).toHaveLength(2)
    webhook.stop()
    media.stop()
    expect(webServer.routes).toHaveLength(0)
  })
})

describe('web server requirement', () => {
  it('logs and fails connect without a web server', async () => {
    const { ctx, bot } = await mountLine({}, { webServer: false })
    contexts.push(ctx)
    const errors = vi.spyOn(ctx.logger, 'error')
    await expect(bot.connect()).rejects.toThrow(/profile-provided webServer/)
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('profile-provided webServer'),
    )
  })
})
