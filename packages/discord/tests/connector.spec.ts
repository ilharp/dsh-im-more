/** The `discord` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { DiscordBot } from '../src/adapter.ts'

const TOKEN = 'discord-bot-token'
const SELF_ID = '123456789012345678'

/** One stored bot whose appId is the configured bot user id. */
function botOf(appId = SELF_ID): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'discord',
    label: 'Test bot',
    appId,
    satoriId: `discord:${appId}`,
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

describe('discord platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the satori id', () => {
    expect(platform.id).toBe('discord')
    expect(platform.adapter).toBe(DiscordBot)
    expect(platform.satoriId(SELF_ID)).toBe(`discord:${SELF_ID}`)
  })

  it('maps the token and the bot id into an adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { token: TOKEN }),
    )
    expect(config).toEqual({ token: TOKEN, selfId: SELF_ID })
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
    const bot = { ...botOf(), options: { selfId: '999999999999999999' } }
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { token: TOKEN }),
      ),
    ).toThrow(/no longer matches the appId/)
  })

  it('answers ready when /users/@me confirms the token and the account', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ id: SELF_ID, username: 'test-bot' }), {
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
    expect(readiness).toEqual({ kind: 'ready' })
  })

  it('answers credentials on a rejected token, without calling the API when the secret cannot decode', async () => {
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
      issues: [
        { code: 'credentials', message: expect.stringContaining('secret') },
      ],
    })
    expect(fetcher).not.toHaveBeenCalled()
    fetcher.mockImplementation(
      async () =>
        new Response('{"message":"401: Unauthorized"}', { status: 401 }),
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

  it('answers mismatch when the token belongs to another account', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ id: '999999999999999999' }), {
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
      vi.fn(
        async () => new Response('{"message":"Server error"}', { status: 500 }),
      ),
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

  it('keeps the descriptor and the decoded secret in step', () => {
    const values = decodeSecretJson(
      descriptor,
      encodeSecretJson(descriptor, { token: TOKEN }),
    )
    expect(values.token).toBe(TOKEN)
  })
})
