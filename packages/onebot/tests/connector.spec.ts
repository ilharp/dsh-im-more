/** The `onebot` platform registration: id, field mapping, the endpoint rule and the always-unknown readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { OneBotBot } from '../src/adapter.ts'

const SELF_ID = '10000'
const TOKEN = 'access-token'
const SIGNATURE = 'hmac-secret'

/** One stored bot whose appId is the configured QQ number, on the default ws-reverse protocol. */
function botOf(appId = SELF_ID): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'onebot',
    label: 'Test bot',
    appId,
    satoriId: `onebot:${appId}`,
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

describe('onebot platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the satori id', () => {
    expect(platform.id).toBe('onebot')
    expect(platform.adapter).toBe(OneBotBot)
    expect(platform.satoriId(SELF_ID)).toBe(`onebot:${SELF_ID}`)
  })

  it('maps the record onto the default ws-reverse adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { token: TOKEN, signature: SIGNATURE }),
    )
    expect(config).toEqual({
      selfId: SELF_ID,
      token: TOKEN,
      secret: SIGNATURE,
      protocol: 'ws-reverse',
      endpoint: '',
      path: '/onebot',
    })
  })

  it('maps an explicit endpoint onto a ws adapter configuration', () => {
    const bot = {
      ...botOf(),
      options: {
        selfId: SELF_ID,
        protocol: 'ws',
        endpoint: 'http://127.0.0.1:3001',
      },
    }
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { token: TOKEN }),
    )
    expect(config).toEqual({
      selfId: SELF_ID,
      token: TOKEN,
      secret: '',
      protocol: 'ws',
      endpoint: 'http://127.0.0.1:3001',
      path: '/onebot',
    })
  })

  it('refuses an empty endpoint for the ws and http protocols', () => {
    const wsBot = { ...botOf(), options: { selfId: SELF_ID, protocol: 'ws' } }
    expect(() =>
      platform.adapterConfig(
        wsBot,
        platform.options(wsBot.options),
        encodeSecretJson(descriptor, {}),
      ),
    ).toThrow(/协议端地址不能为空/)
    const httpBot = {
      ...botOf(),
      options: { selfId: SELF_ID, protocol: 'http' },
    }
    expect(() =>
      platform.adapterConfig(
        httpBot,
        platform.options(httpBot.options),
        encodeSecretJson(descriptor, {}),
      ),
    ).toThrow(/协议端地址不能为空/)
  })

  it('refuses a secret JSON the page cannot have written and a selfId that belongs to another bot record', () => {
    const bot = botOf()
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        '{"broken":true}',
      ),
    ).toThrow()
    const other = { ...botOf(), options: { selfId: '999' } }
    expect(() =>
      platform.adapterConfig(
        other,
        platform.options(other.options),
        encodeSecretJson(descriptor, {}),
      ),
    ).toThrow(/no longer matches the appId/)
  })

  it('always answers unknown without calling the API', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      encodeSecretJson(descriptor, { token: TOKEN }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'unknown',
      error:
        'OneBot 需要与协议端建立连接后才能确认；请连接后在列表里查看连接状态',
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

  it('keeps the descriptor and the decoded secret in step, leaving empty optionals absent', () => {
    const values = decodeSecretJson(
      descriptor,
      encodeSecretJson(descriptor, { token: TOKEN, signature: SIGNATURE }),
    )
    expect(values.token).toBe(TOKEN)
    expect(values.signature).toBe(SIGNATURE)
    expect(
      decodeSecretJson(descriptor, encodeSecretJson(descriptor, {})),
    ).toEqual({})
  })
})
