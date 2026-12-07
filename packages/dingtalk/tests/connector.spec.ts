/** The `dingtalk` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { DingtalkBot } from '../src/adapter.ts'

const APPKEY = 'ding0123456789abcdef'
const SECRET = 'dingtalk-app-secret'

/** One stored bot whose appId is the configured AppKey. */
function botOf(appId = APPKEY): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'dingtalk',
    label: 'Test bot',
    appId,
    satoriId: `dingtalk:${appId}`,
    options: { appkey: appId },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('dingtalk platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the satori id', () => {
    expect(platform.id).toBe('dingtalk')
    expect(platform.adapter).toBe(DingtalkBot)
    expect(platform.satoriId(APPKEY)).toBe(`dingtalk:${APPKEY}`)
  })

  it('maps the credentials into a Stream Mode adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { secret: SECRET }),
    )
    expect(config).toEqual({ appkey: APPKEY, secret: SECRET, protocol: 'ws' })
  })

  it('refuses a secret JSON the page cannot have written', () => {
    const bot = botOf()
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        '{"broken":true}',
      ),
    ).toThrow()
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        '{"v":1,"secret":{}}',
      ),
    ).toThrow()
  })

  it('refuses an appkey that belongs to another bot record', () => {
    const bot = { ...botOf(), options: { appkey: 'ding_other' } }
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { secret: SECRET }),
      ),
    ).toThrow(/no longer matches the appId/)
  })

  it('answers ready when the accessToken request succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ accessToken: 'access-token', expireIn: 7200 }),
            { status: 200 },
          ),
      ),
    )
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { secret: SECRET }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({ kind: 'ready' })
  })

  it('answers credentials when the app credentials are refused or the answer carries no token', async () => {
    const bot = botOf()
    const signal = new AbortController().signal
    const secret = encodeSecretJson(descriptor, { secret: SECRET })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: 'BadRequest.Credential',
              message: 'appKey not exist',
            }),
            { status: 400 },
          ),
      ),
    )
    const refused = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(refused).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ expireIn: 7200 }), { status: 200 }),
      ),
    )
    const empty = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(empty).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
  })

  it('answers unknown when the API is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED')
      }),
    )
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { secret: SECRET }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('ECONNREFUSED'),
    })
  })

  it('answers a credentials issue when the stored secret cannot decode', async () => {
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      '{"v":1}',
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'incomplete',
      issues: [
        { code: 'credentials', message: expect.stringContaining('secret') },
      ],
    })
  })

  it('keeps the descriptor and the decoded secret in step', () => {
    const values = decodeSecretJson(
      descriptor,
      encodeSecretJson(descriptor, { secret: SECRET }),
    )
    expect(values.secret).toBe(SECRET)
  })
})
