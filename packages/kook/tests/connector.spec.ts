/** The `kook` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { KookBot } from '../src/adapter.ts'

const TOKEN = 'kook-bot-token'
const SELF_ID = '1234567'

/** One stored bot whose appId is the configured bot user id. */
function botOf(appId = SELF_ID): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'kook',
    label: 'Test bot',
    appId,
    satoriId: `kook:${appId}`,
    options: { selfId: appId },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('kook platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the satori id', () => {
    expect(platform.id).toBe('kook')
    expect(platform.adapter).toBe(KookBot)
    expect(platform.satoriId(SELF_ID)).toBe(`kook:${SELF_ID}`)
  })

  it('maps the token into a Gateway adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { token: TOKEN }),
    )
    expect(config).toEqual({ token: TOKEN, selfId: SELF_ID, protocol: 'ws' })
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

  it('refuses a selfId that belongs to another bot record', () => {
    const bot = { ...botOf(), options: { selfId: '999' } }
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { token: TOKEN }),
      ),
    ).toThrow(/no longer matches the appId/)
  })

  it('answers ready when /user/me reports the bot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: 0,
              data: { id: SELF_ID, username: 'kook-bot' },
            }),
            { status: 200 },
          ),
      ),
    )
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { token: TOKEN }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({ kind: 'ready' })
  })

  it('answers credentials on a rejected token or an answer without the bot id', async () => {
    const bot = botOf()
    const signal = new AbortController().signal
    const secret = encodeSecretJson(descriptor, { token: TOKEN })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: 40100,
              message: 'token verification failed',
            }),
            { status: 200 },
          ),
      ),
    )
    const rejected = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(rejected).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ code: 0 }), { status: 200 }),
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
      encodeSecretJson(descriptor, { token: TOKEN }),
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
      encodeSecretJson(descriptor, { token: TOKEN }),
    )
    expect(values.token).toBe(TOKEN)
  })
})
