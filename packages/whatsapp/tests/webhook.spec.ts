import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  constantTimeEqual,
  matchesSignature,
  signatureOf,
} from '../src/adapter.ts'
import {
  APP_SECRET,
  captureSessions,
  changeOf,
  deliver,
  deliverSigned,
  deliveryOf,
  entryOf,
  fakeRequest,
  fakeResponse,
  startWebhook,
  textMessage,
  valueOf,
  VERIFY_TOKEN,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Start a webhook route and capture the sessions it publishes. */
async function started() {
  const mounted = await startWebhook()
  contexts.push(mounted.ctx)
  const sessions = captureSessions(mounted.bot)
  return { ...mounted, sessions }
}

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
  request.url = '/whatsapp'
  return { request, read: () => read }
}

/** One ordinary delivery body. */
function deliveryBody(): string {
  return JSON.stringify(
    deliveryOf([entryOf([changeOf(valueOf([textMessage('hi')]))])]),
  )
}

/** Deliver one handshake request. */
async function verify(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>,
  query: Record<string, string>,
) {
  const { response, state } = fakeResponse()
  const url = `/whatsapp?${new URLSearchParams(query).toString()}`
  await handler(fakeRequest('', {}, 'GET', url), response)
  return state
}

describe('the webhook route', () => {
  it('registers one exact route and releases it on stop', async () => {
    const { webServer, webhook } = await started()
    expect(webServer.at('/whatsapp')).toMatchObject({
      kind: 'exact',
      path: '/whatsapp',
      auth: 'anonymous',
    })
    webhook.stop()
    expect(webServer.routes).toHaveLength(0)
  })

  it('answers 405 to a method other than GET and POST', async () => {
    const { handler } = await started()
    const state = await deliver(handler, '', {}, 'PUT')
    expect(state.status).toBe(405)
    expect(state.headers.allow).toBe('GET, POST')
  })
})

describe('the subscription handshake', () => {
  it('echoes the challenge when mode and token match', async () => {
    const { handler } = await started()
    const state = await verify(handler, {
      'hub.mode': 'subscribe',
      'hub.verify_token': VERIFY_TOKEN,
      'hub.challenge': '1158201444',
    })
    expect(state.status).toBe(200)
    expect(state.headers['content-type']).toBe('text/plain')
    expect(state.body).toBe('1158201444')
  })

  it('answers 403 for another mode', async () => {
    const { handler } = await started()
    const state = await verify(handler, {
      'hub.mode': 'publish',
      'hub.verify_token': VERIFY_TOKEN,
      'hub.challenge': '1158201444',
    })
    expect(state.status).toBe(403)
    expect(state.body).toBe('')
  })

  it('answers 403 for another token without echoing the challenge', async () => {
    const { handler } = await started()
    const state = await verify(handler, {
      'hub.mode': 'subscribe',
      'hub.verify_token': 'another-token',
      'hub.challenge': '1158201444',
    })
    expect(state.status).toBe(403)
    expect(state.body).toBe('')
  })

  it('answers 403 when a parameter is missing', async () => {
    const { handler } = await started()
    expect(
      (
        await verify(handler, {
          'hub.mode': 'subscribe',
          'hub.verify_token': VERIFY_TOKEN,
        })
      ).status,
    ).toBe(403)
    expect(
      (await verify(handler, { 'hub.mode': 'subscribe', 'hub.challenge': '1' }))
        .status,
    ).toBe(403)
    expect(
      (
        await verify(handler, {
          'hub.verify_token': VERIFY_TOKEN,
          'hub.challenge': '1',
        })
      ).status,
    ).toBe(403)
  })
})

describe('an event delivery', () => {
  it('rejects a request without a signature without reading its body', async () => {
    const { handler } = await started()
    const { request, read } = watchedRequest()
    const { response, state } = fakeResponse()
    await handler(request, response)
    expect(state.status).toBe(401)
    expect(read()).toBe(false)
  })

  it('rejects a wrong signature', async () => {
    const { handler, sessions } = await started()
    const state = await deliverSigned(handler, deliveryBody(), 'another-secret')
    expect(state.status).toBe(401)
    expect(sessions).toHaveLength(0)
  })

  it('verifies the signature before parsing the body', async () => {
    const { handler } = await started()
    const state = await deliver(handler, 'not json', {
      'x-hub-signature-256': signatureOf('another-secret', 'not json'),
    })
    expect(state.status).toBe(401)
  })

  it('answers 200 after intake stored the message', async () => {
    const { handler, sessions } = await started()
    const state = await deliverSigned(handler, deliveryBody())
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.message?.id).toBe('wamid.1')
  })

  it('answers 400 to a signed body that is not JSON', async () => {
    const { handler, ctx } = await started()
    const warnings = vi.spyOn(ctx.logger, 'warn')
    const state = await deliverSigned(handler, 'not json')
    expect(state.status).toBe(400)
    expect(warnings).toHaveBeenCalledWith(
      'whatsapp: cannot parse a webhook delivery: %s',
      expect.any(String),
    )
  })

  it('answers 500 when intake fails, so the platform retries', async () => {
    const { handler, bot } = await started()
    bot.receive = async () => {
      throw new Error('intake exploded')
    }
    const state = await deliverSigned(handler, deliveryBody())
    expect(state.status).toBe(500)
  })

  it('answers 200 to a delivery that carries no message', async () => {
    const { handler, sessions } = await started()
    const body = JSON.stringify(deliveryOf([entryOf([changeOf(valueOf([]))])]))
    const state = await deliverSigned(handler, body)
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(0)
  })
})

describe('signature verification', () => {
  it('computes the header value and compares it in constant time', () => {
    expect(signatureOf(APP_SECRET, 'body')).toMatch(/^sha256=[0-9a-f]{64}$/)
    expect(
      matchesSignature(APP_SECRET, 'body', signatureOf(APP_SECRET, 'body')),
    ).toBe(true)
    expect(
      matchesSignature(APP_SECRET, 'body', signatureOf(APP_SECRET, 'other')),
    ).toBe(false)
    expect(constantTimeEqual('token', undefined)).toBe(false)
    expect(constantTimeEqual('token', 'toke')).toBe(false)
    expect(constantTimeEqual('token', 'token')).toBe(true)
    expect(constantTimeEqual('token', 'Token')).toBe(false)
  })
})
