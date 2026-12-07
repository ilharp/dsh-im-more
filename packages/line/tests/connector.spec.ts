/** The `line` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { LineBot } from '../src/adapter.ts'

const CHANNEL_TOKEN = 'channel-access-token'
const CHANNEL_SECRET = 'channel-secret'
const SELF_ID = 'U0123456789abcdef0123456789abcdef'

/** One stored bot whose appId is the channel's bot user ID. */
function botOf(appId = SELF_ID): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'line',
    label: 'Test bot',
    appId,
    satoriId: `line:${appId}`,
    options: { selfId: appId, publicUrl: 'https://im.example.com' },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

/** The JSON secret carrying the channel credentials. */
function secretOf(): string {
  return encodeSecretJson(descriptor, {
    channelAccessToken: CHANNEL_TOKEN,
    channelSecret: CHANNEL_SECRET,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('line platform registration', () => {
  it('uses the adapter and the descriptor id, and prefixes the satori id with the platform', () => {
    expect(platform.id).toBe('line')
    expect(platform.adapter).toBe(LineBot)
    expect(platform.satoriId(SELF_ID)).toBe(
      'line:U0123456789abcdef0123456789abcdef',
    )
  })

  it('maps the channel credentials and webhook path into the adapter configuration', () => {
    const bot = botOf()
    const config = platform.adapterConfig(
      bot,
      platform.options(bot.options),
      secretOf(),
    )
    expect(config).toEqual({
      token: CHANNEL_TOKEN,
      secret: CHANNEL_SECRET,
      selfId: SELF_ID,
      publicUrl: 'https://im.example.com',
      webhook: { path: '/line/webhook' },
    })
  })

  it('refuses a secret JSON the page cannot have written, and a secret missing a required credential', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    expect(() =>
      platform.adapterConfig(bot, options, '{"broken":true}'),
    ).toThrow()
    expect(() =>
      platform.adapterConfig(bot, options, '{"v":1,"secret":{}}'),
    ).toThrow(/secret/)
  })

  it('answers ready when bot/info confirms the channel token and the bot user id', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ userId: SELF_ID }), { status: 200 }),
      ),
    )
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(readiness).toEqual({ kind: 'ready' })
  })

  it('answers credentials on a rejected token, without calling the API when the secret is malformed', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const signal = new AbortController().signal
    const malformed = await platform.check!(
      bot,
      platform.options(bot.options),
      '{"v":1}',
      signal,
    )
    expect(malformed).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
    expect(fetcher).not.toHaveBeenCalled()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"message":"invalid"}', { status: 401 })),
    )
    const rejected = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      signal,
    )
    expect(rejected).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
  })

  it('answers mismatch when the channel access token belongs to another bot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ userId: 'U9999' }), { status: 200 }),
      ),
    )
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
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
    const unreachable = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      signal,
    )
    expect(unreachable).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('ECONNREFUSED'),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"message":"error"}', { status: 500 })),
    )
    const unusable = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      signal,
    )
    expect(unusable).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('500'),
    })
  })

  it('keeps the descriptor and the decoded secret in step', () => {
    const values = decodeSecretJson(descriptor, secretOf())
    expect(values.channelAccessToken).toBe(CHANNEL_TOKEN)
    expect(values.channelSecret).toBe(CHANNEL_SECRET)
  })
})
