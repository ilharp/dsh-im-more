import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { toText } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WecomBot } from '../src/adapter.ts'
import { configError } from '../src/adapter.ts'
import {
  AES_KEY,
  AGENT_ID,
  captureSessions,
  CORP_ID,
  deliver,
  encryptedCallback,
  encryptFor,
  messageFields,
  mountWecom,
  OTHER_AGENT_ID,
  plainCallback,
  startWebhook,
  TIMESTAMP,
  TOKEN,
  USER_ID,
  verifyQuery,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** The envelope and signature the platform publishes in 加解密方案说明. */
const PUBLISHED_CALLBACK = {
  signature: '477715d11cdb4164915debcba66cb864d751f3e6',
  encrypt:
    'RypEvHKD8QQKFhvQ6QleEB4J58tiPdvo+rtK1I9qca6aM/wvqnLSV5zEPeusUiX5L5X/0lWfrf0QADHHhGd3QczcdCUpj911L3vg3W/sYYvuJTs3TUUkSUXxaccAS0qhxchrRYt66wiSpGLYL42aM6A8dTT+6k4aSknmPj48kzJs8qLjvd4Xgpue06DOdnLxAUHzM6+kDZ+HMZfJYuR+LtwGc2hgf5gsijff0ekUNXZiqATP7PF5mZxZ3Izoun1s4zG4LUMnvw2r+KqCKIw+3IQH03v+BCA9nMELNqbSf6tiWSrXJB3LAVGUcallcrw8V2t9EL4EhzJWrQUax5wLVMNS0+rUPA3k22Ncx4XXZS9o0MBH27Bo6BpNelZpS+/uh9KsNlY6bHCmJU9p8g7m3fVKn28H3KDYA5Pl/T8Z1ptDAVe0lXdQ2YoyyH2uyPIGHBZZIs2pDBS8R07+qN+E7Q==',
  timestamp: '1409659813',
  nonce: '1372623149',
}

/** The variable names the verification query of every fixture carries. */
const VERIFY_PARAMS = [
  'msg_signature',
  'timestamp',
  'nonce',
  'echostr',
] as const

describe('the callback route', () => {
  it('answers every method but GET and POST with 405', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const state = await deliver(handler, '', '/wecom', 'PUT')
    expect(state.status).toBe(405)
    expect(state.headers.allow).toBe('GET, POST')
  })
})

describe('the URL verification (GET)', () => {
  it('answers 400 when a parameter is missing', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    for (const name of VERIFY_PARAMS) {
      const query = new URLSearchParams({
        msg_signature: 'sig',
        timestamp: '1',
        nonce: '2',
        echostr: 'echo',
      })
      query.delete(name)
      const state = await deliver(handler, '', `/wecom?${query}`, 'GET')
      expect(state.status).toBe(400)
    }
  })

  it('answers 403 for a signature that does not match, without decrypting', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const echostr = encryptFor(AES_KEY, CORP_ID, 'echo-plaintext')
    const state = await deliver(
      handler,
      '',
      verifyQuery(echostr, { token: 'wrong-token' }),
      'GET',
    )
    expect(state.status).toBe(403)
    expect(state.body).toBe('')
  })

  it('returns the decrypted echostr verbatim, with no quotes, BOM or trailing newline', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const plaintext = 'echo-plaintext-返回'
    const echostr = encryptFor(AES_KEY, CORP_ID, plaintext)
    const state = await deliver(handler, '', verifyQuery(echostr), 'GET')
    expect(state.status).toBe(200)
    expect(state.body).toBe(plaintext)
    expect(state.headers['content-type']).toBe('text/plain; charset=utf-8')
  })

  it('decodes URL-encoded query parameters', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    // The platform's published ciphertext is fixed and carries `+`, `/` and `==`, so this fixture does not depend on which
    // characters a freshly encrypted value happens to draw.
    const echostr = PUBLISHED_CALLBACK.encrypt
    expect(echostr).toContain('+')
    const url = verifyQuery(echostr, {
      timestamp: PUBLISHED_CALLBACK.timestamp,
      nonce: PUBLISHED_CALLBACK.nonce,
    })
    // The Base64 padding and the `+` of the ciphertext only survive the query string because the handler decodes them.
    expect(url).toContain('%2B')
    expect(url).toContain('%3D')
    const state = await deliver(handler, '', url, 'GET')
    expect(state.status).toBe(200)
    expect(state.body.startsWith('<xml>')).toBe(true)
    expect(state.body).toContain('<Content><![CDATA[hello]]></Content>')
  })

  it('answers 403 when the payload was encrypted for another enterprise', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const echostr = encryptFor(AES_KEY, 'wx0000000000000000', 'echo')
    const state = await deliver(handler, '', verifyQuery(echostr), 'GET')
    expect(state.status).toBe(403)
  })
})

describe('a business callback (POST)', () => {
  it('accepts the callback the platform publishes, signature and ciphertext included', async () => {
    const { ctx, bot, handler } = await startWebhook()
    contexts.push(ctx)
    const sessions = captureSessions(bot)
    const body =
      `<xml><ToUserName><![CDATA[${CORP_ID}]]></ToUserName>` +
      `<Encrypt><![CDATA[${PUBLISHED_CALLBACK.encrypt}]]></Encrypt>` +
      `<AgentID><![CDATA[${AGENT_ID}]]></AgentID></xml>`
    const query = new URLSearchParams({
      msg_signature: PUBLISHED_CALLBACK.signature,
      timestamp: PUBLISHED_CALLBACK.timestamp,
      nonce: PUBLISHED_CALLBACK.nonce,
    })
    const state = await deliver(handler, body, `/wecom?${query}`)
    expect(state.status).toBe(200)
    expect(state.body).toBe('success')
    expect(sessions).toHaveLength(1)
    const message = sessions[0]!.message!
    expect(message.id).toBe('4561255354251345929')
    expect(message.chat.id).toBe('mycreate')
    expect(message.sender.id).toBe('mycreate')
    expect(message.time).toBe(1_409_659_813_000)
    expect(toText(message.content)).toBe('hello')
  })

  it('answers 403 when the outer AgentID names another application', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const sessions = captureSessions(ctx.bots[0] as WecomBot)
    const { body, url } = encryptedCallback(messageFields(), {
      agentId: OTHER_AGENT_ID,
    })
    expect((await deliver(handler, body, url)).status).toBe(403)
    expect(sessions).toHaveLength(0)
  })

  it('answers 403 for a signature that does not match', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const { body, url } = encryptedCallback(messageFields(), {
      token: 'wrong-token',
    })
    expect((await deliver(handler, body, url)).status).toBe(403)
  })

  it('answers 403 when the payload was encrypted for another enterprise', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const { body, url } = encryptedCallback(messageFields(), {
      receiveId: 'wx0000000000000000',
    })
    expect((await deliver(handler, body, url)).status).toBe(403)
  })

  it('stores the message and answers success', async () => {
    const { ctx, bot, handler } = await startWebhook()
    contexts.push(ctx)
    const sessions = captureSessions(bot)
    const { body, url } = encryptedCallback(
      messageFields({ Content: 'hello over the callback' }),
    )
    const state = await deliver(handler, body, url)
    expect(state.status).toBe(200)
    expect(state.body).toBe('success')
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.type).toBe('message')
    expect(sessions[0]!.message!.chat.id).toBe(USER_ID)
  })

  it('answers 500 when intake failed, so the delivery is not acknowledged', async () => {
    const { ctx, bot, handler } = await startWebhook()
    contexts.push(ctx)
    bot.receive = async () => {
      throw new Error('intake is down')
    }
    const warn = vi.spyOn(ctx.logger, 'warn')
    const { body, url } = encryptedCallback(messageFields())
    expect((await deliver(handler, body, url)).status).toBe(500)
    expect(warn).toHaveBeenCalled()
  })

  it('answers 400 for a body that is not XML', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    expect((await deliver(handler, '<xml><a>', '/wecom')).status).toBe(400)
  })

  it('answers 400 when the encrypted envelope carries no signature parameters', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    const { body } = encryptedCallback(messageFields())
    expect((await deliver(handler, body, '/wecom')).status).toBe(400)
  })

  it('accepts a plaintext envelope, which the platform sends in plaintext mode', async () => {
    const { ctx, bot, handler } = await startWebhook()
    contexts.push(ctx)
    const sessions = captureSessions(bot)
    const { body, url } = plainCallback(
      messageFields({ Content: 'plaintext mode' }),
    )
    const state = await deliver(handler, body, url)
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(1)
  })

  it('acknowledges an event it drops, so the platform does not retry it', async () => {
    const { ctx, bot, handler } = await startWebhook()
    contexts.push(ctx)
    const sessions = captureSessions(bot)
    const { body, url } = encryptedCallback(
      messageFields({ MsgType: 'event', Event: 'subscribe' }),
    )
    const state = await deliver(handler, body, url)
    expect(state.status).toBe(200)
    expect(sessions).toHaveLength(0)
  })

  it('verifies the envelope with the timestamp the query carries, not the message time', async () => {
    const { ctx, handler } = await startWebhook()
    contexts.push(ctx)
    // The signing components are the query's, so a body message timestamped elsewhere still verifies.
    const { body, url } = encryptedCallback(
      messageFields({ CreateTime: '1600000000' }),
      {
        timestamp: String(TIMESTAMP),
      },
    )
    expect((await deliver(handler, body, url)).status).toBe(200)
  })
})

describe('the web server dependency', () => {
  it('fails to connect without a profile web server and says what to add', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    const error = vi.spyOn(ctx.logger, 'error')
    await expect(bot.connect()).rejects.toThrow(/webServer/)
    expect(error).toHaveBeenCalled()
    expect(bot.status).toBe(Status.OFFLINE)
  })

  it('leaves no route behind after disconnect', async () => {
    const { ctx, bot, webServer, webhook } = await startWebhook()
    contexts.push(ctx)
    expect(webServer.routes.map((route) => route.path)).toEqual(['/wecom'])
    webhook.stop()
    expect(webServer.routes).toEqual([])
    await bot.disconnect()
  })
})

describe('configuration the route depends on', () => {
  it('rejects the same credentials it would otherwise reject at connect', () => {
    expect(configError({ ...wecomConfigOf(), aesKey: '' })?.message).toContain(
      'aesKey',
    )
  })
})

/** A valid configuration for a fixture that only checks one field. */
function wecomConfigOf() {
  return {
    corpId: CORP_ID,
    agentId: AGENT_ID,
    secret: 'corp-secret',
    token: TOKEN,
    aesKey: AES_KEY,
    path: '/wecom',
    apiBaseUrl: 'https://qyapi.weixin.qq.com',
  }
}
