/** The `milky` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { MilkyBot } from '../src/adapter.ts'

const ENDPOINT = 'http://127.0.0.1:3000'

/** One stored bot whose appId matches the QQ number. */
function botOf(appId = '123456789'): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'milky',
    label: 'Test bot',
    appId,
    satoriId: `milky:${appId}`,
    options: { selfId: appId, endpoint: ENDPOINT },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('milky platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the adapter bot id', () => {
    expect(platform.id).toBe('milky')
    expect(platform.adapter).toBe(MilkyBot)
    expect(platform.satoriId('123456789')).toBe('milky:123456789')
  })

  it('maps the endpoint and the optional token into the adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { token: 'tok' }),
    )
    expect(config).toEqual({
      endpoint: ENDPOINT,
      token: 'tok',
      selfId: '123456789',
    })
    const bare = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, {}),
    )
    expect(bare).toEqual({ endpoint: ENDPOINT, token: '', selfId: '123456789' })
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
        '{"v":1,"secret":{"token":"tok","extra":"x"}}',
      ),
    ).toThrow()
  })

  it('refuses options whose primary field disagrees with the bot id, at construction time', () => {
    const bot = { ...botOf(), appId: '111111111' }
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { token: 'tok' }),
      ),
    ).toThrow(/no longer matches the appId/)
  })

  it('answers unknown without probing the network', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, {}),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'unknown',
      error:
        'Milky 需要与协议端建立连接后才能确认；请连接后在列表里查看连接状态',
    })
    expect(fetcher).not.toHaveBeenCalled()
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
      encodeSecretJson(descriptor, { token: 'tok' }),
    )
    expect(values.token).toBe('tok')
  })
})
