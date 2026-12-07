/** The `zulip` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { ZulipBot } from '../src/adapter.ts'

const BASE_URL = 'https://chat.example.com'
const EMAIL = 'test-bot@zulip.example.com'
const API_KEY = 'test-api-key'

/** One stored bot whose appId matches the bot email. */
function botOf(appId = EMAIL): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'zulip',
    label: 'Test bot',
    appId,
    satoriId: `zulip:${appId}`,
    options: { email: appId, baseUrl: BASE_URL },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('zulip platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the adapter bot id', () => {
    expect(platform.id).toBe('zulip')
    expect(platform.adapter).toBe(ZulipBot)
    expect(platform.satoriId(EMAIL)).toBe(`zulip:${EMAIL}`)
  })

  it('maps the server root, the API key and the stream switch into the adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { apiKey: API_KEY }),
    )
    expect(config).toEqual({
      baseUrl: BASE_URL,
      email: EMAIL,
      key: API_KEY,
      allPublicStreams: false,
    })
    const listeningBot = botOf()
    const listening = platform.adapterConfig(
      listeningBot,
      platform.options({ ...listeningBot.options, allPublicStreams: true }),
      encodeSecretJson(descriptor, { apiKey: API_KEY }),
    )
    expect(listening).toEqual({
      baseUrl: BASE_URL,
      email: EMAIL,
      key: API_KEY,
      allPublicStreams: true,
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
    ).toThrow(/is missing/)
  })

  it('refuses options whose primary field disagrees with the bot id, at construction time', () => {
    const bot = { ...botOf(), appId: 'other-bot@zulip.example.com' }
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { apiKey: API_KEY }),
      ),
    ).toThrow(/no longer matches the appId/)
  })

  it('answers ready when users/me accepts the credentials, stripping the root path', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ user_id: 12, email: EMAIL, is_bot: true }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { apiKey: API_KEY }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({ kind: 'ready' })
    expect(fetcher).toHaveBeenCalledWith(
      `${BASE_URL}/api/v1/users/me`,
      expect.objectContaining({
        headers: { Authorization: `Basic ${btoa(`${EMAIL}:${API_KEY}`)}` },
      }),
    )
    const slashBot = botOf()
    await platform.check!(
      slashBot,
      platform.options({ ...slashBot.options, baseUrl: `${BASE_URL}/` }),
      encodeSecretJson(descriptor, { apiKey: API_KEY }),
      new AbortController().signal,
    )
    expect(fetcher).toHaveBeenLastCalledWith(
      `${BASE_URL}/api/v1/users/me`,
      expect.anything(),
    )
  })

  it('answers credentials when the server rejects the API key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ result: 'error', msg: 'Invalid API key' }),
            { status: 401 },
          ),
      ),
    )
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { apiKey: API_KEY }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
  })

  it('answers unknown when the server is unreachable or the answer is unusable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED')
      }),
    )
    const bot = botOf()
    const signal = new AbortController().signal
    const secret = encodeSecretJson(descriptor, { apiKey: API_KEY })
    const unreachable = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(unreachable).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('Cannot reach the Zulip server'),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"result":"error"}', { status: 500 })),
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
      encodeSecretJson(descriptor, { apiKey: API_KEY }),
    )
    expect(values.apiKey).toBe(API_KEY)
  })
})
