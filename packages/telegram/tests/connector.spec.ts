/** The `telegram` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { TelegramBot } from '../src/adapter.ts'

const TOKEN = '123456789:AA-test-token'

/** One stored bot whose appId matches the token. */
function botOf(appId = '123456789'): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'telegram',
    label: 'Test bot',
    appId,
    satoriId: `telegram:${appId}`,
    options: { botId: appId },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('telegram platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the adapter bot id', () => {
    expect(platform.id).toBe('telegram')
    expect(platform.adapter).toBe(TelegramBot)
    expect(platform.satoriId('123456789')).toBe('telegram:123456789')
  })

  it('maps the token into a polling adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { token: TOKEN }),
    )
    expect(config).toEqual({
      token: TOKEN,
      transport: 'polling',
      threadScope: 'thread',
    })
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

  it('refuses a token that belongs to another bot id, at construction time', () => {
    const bot = botOf('111111111')
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { token: TOKEN }),
      ),
    ).toThrow(/belongs to bot/)
  })

  it('refuses a malformed token', () => {
    const bot = botOf()
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { token: 'no-separator' }),
      ),
    ).toThrow(/must be/)
  })

  it('answers ready when getMe confirms the token and the bot id', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ ok: true, result: { id: 123456789 } }),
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

  it('answers credentials on a rejected token, without calling the API when the shape is wrong', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const signal = new AbortController().signal
    const malformed = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { token: 'bad-token' }),
      signal,
    )
    expect(malformed).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
    expect(fetcher).not.toHaveBeenCalled()
    fetcher.mockImplementation(
      async () => new Response('{"ok":false}', { status: 401 }),
    )
    const rejected = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { token: TOKEN }),
      signal,
    )
    expect(rejected).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
  })

  it('answers mismatch when the token belongs to another bot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, result: { id: 999 } }), {
            status: 200,
          }),
      ),
    )
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { token: TOKEN }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'mismatch', message: expect.any(String) }],
    })
  })

  it('answers unknown when the API is unreachable or the answer is unusable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED')
      }),
    )
    const bot = botOf()
    const signal = new AbortController().signal
    const secret = encodeSecretJson(descriptor, { token: TOKEN })
    const unreachable = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(unreachable).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('ECONNREFUSED'),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"ok":false}', { status: 500 })),
    )
    const unusable = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(unusable).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('500'),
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
