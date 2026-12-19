/** The `slack` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { SlackBot } from '../src/adapter.ts'

const BOT_TOKEN = 'xoxb-test-bot-token'
const APP_TOKEN = 'xapp-test-app-token'

/** One stored bot whose appId matches the bot user id. */
function botOf(appId = 'U0123456789'): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'slack',
    label: 'Test bot',
    appId,
    satoriId: `slack:${appId}`,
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

describe('slack platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the adapter bot id', () => {
    expect(platform.id).toBe('slack')
    expect(platform.adapter).toBe(SlackBot)
    expect(platform.satoriId('U0123456789')).toBe('slack:U0123456789')
  })

  it('maps both tokens into a Socket Mode adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, {
        botToken: BOT_TOKEN,
        appToken: APP_TOKEN,
      }),
    )
    expect(config).toEqual({
      selfId: 'U0123456789',
      botToken: BOT_TOKEN,
      token: APP_TOKEN,
      protocol: 'ws',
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
    ).toThrow(/is missing/)
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { botToken: BOT_TOKEN }),
      ),
    ).toThrow(/is missing/)
  })

  it('refuses options whose primary field disagrees with the bot id, at construction time', () => {
    const bot = { ...botOf(), appId: 'U9999999999' }
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, {
          botToken: BOT_TOKEN,
          appToken: APP_TOKEN,
        }),
      ),
    ).toThrow(/no longer matches the appId/)
  })

  it('answers ready when auth.test confirms the bot token, presenting it as the bearer', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, user_id: 'U0123456789' }), {
          status: 200,
        }),
    )
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, {
        botToken: BOT_TOKEN,
        appToken: APP_TOKEN,
      }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({ kind: 'ready' })
    expect(fetcher).toHaveBeenCalledWith(
      'https://slack.com/api/auth.test',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Bearer ${BOT_TOKEN}`,
        }),
      }),
    )
  })

  it('answers credentials when Slack rejects the token, naming the error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }), {
            status: 200,
          }),
      ),
    )
    const bot = botOf()
    const secret = encodeSecretJson(descriptor, {
      botToken: BOT_TOKEN,
      appToken: APP_TOKEN,
    })
    const rejected = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      new AbortController().signal,
    )
    expect(rejected).toEqual({
      kind: 'incomplete',
      issues: [
        {
          code: 'credentials',
          message: expect.stringContaining('invalid_auth'),
        },
      ],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"ok":false}', { status: 200 })),
    )
    const bare = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      new AbortController().signal,
    )
    expect(bare).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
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
    const secret = encodeSecretJson(descriptor, {
      botToken: BOT_TOKEN,
      appToken: APP_TOKEN,
    })
    const unreachable = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(unreachable).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('Cannot reach the Slack API'),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('gateway timeout', { status: 502 })),
    )
    const unusable = await platform.check!(
      bot,
      platform.options(bot.options),
      secret,
      signal,
    )
    expect(unusable).toEqual({ kind: 'unknown', error: expect.any(String) })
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
      encodeSecretJson(descriptor, {
        botToken: BOT_TOKEN,
        appToken: APP_TOKEN,
      }),
    )
    expect(values.botToken).toBe(BOT_TOKEN)
    expect(values.appToken).toBe(APP_TOKEN)
  })
})
