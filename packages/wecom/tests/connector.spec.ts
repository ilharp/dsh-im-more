/** The `wecom` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { WecomBot } from '../src/adapter.ts'

const CORP_ID = 'ww1234567890abcdef'
const APP_SECRET = 'wecom-app-secret'
const CALLBACK_TOKEN = 'callbackToken0123456789'
const AES_KEY = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO01'
const AGENT_ID = '1000002'

/** One stored bot whose appId is the application's AgentId. */
function botOf(appId = AGENT_ID): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'wecom',
    label: 'Test bot',
    appId,
    satoriId: `wecom:${appId}`,
    options: { agentId: appId, corpId: CORP_ID },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

/** The JSON secret carrying the application and callback credentials. */
function secretOf(): string {
  return encodeSecretJson(descriptor, {
    secret: APP_SECRET,
    callbackToken: CALLBACK_TOKEN,
    encodingAesKey: AES_KEY,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('wecom platform registration', () => {
  it('uses the adapter and the descriptor id, and prefixes the satori id with the platform', () => {
    expect(platform.id).toBe('wecom')
    expect(platform.adapter).toBe(WecomBot)
    expect(platform.satoriId(AGENT_ID)).toBe('wecom:1000002')
  })

  it('maps the credentials, renaming the callback token and AES key to the adapter keys', () => {
    const bot = botOf()
    const config = platform.adapterConfig(
      bot,
      platform.options(bot.options),
      secretOf(),
    )
    expect(config).toEqual({
      corpId: CORP_ID,
      agentId: AGENT_ID,
      secret: APP_SECRET,
      token: CALLBACK_TOKEN,
      aesKey: AES_KEY,
      path: '/wecom',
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

  it('answers ready when gettoken and agent/get both accept the credentials', async () => {
    const fetcher = vi.fn(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/cgi-bin/gettoken')) {
        return new Response(
          JSON.stringify({
            errcode: 0,
            access_token: 'token-1',
            expires_in: 7200,
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({ errcode: 0, errmsg: 'ok', agentid: AGENT_ID }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(readiness).toEqual({ kind: 'ready' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    const tokenUrl = String(fetcher.mock.calls[0]?.[0])
    expect(tokenUrl).toContain(`corpid=${encodeURIComponent(CORP_ID)}`)
    expect(tokenUrl).toContain(`corpsecret=${encodeURIComponent(APP_SECRET)}`)
    const agentUrl = String(fetcher.mock.calls[1]?.[0])
    expect(agentUrl).toContain('access_token=token-1')
    expect(agentUrl).toContain(`agentid=${AGENT_ID}`)
  })

  it('answers credentials when gettoken refuses the CorpID/secret pair', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ errcode: 40013, errmsg: 'invalid corpid' }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'incomplete',
      issues: [
        { code: 'credentials', message: expect.stringContaining('40013') },
      ],
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('answers credentials when the agent query refuses the AgentId', async () => {
    const fetcher = vi.fn(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/cgi-bin/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, access_token: 'token-1' }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({ errcode: 60020, errmsg: 'not allowed' }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'incomplete',
      issues: [
        { code: 'credentials', message: expect.stringContaining('60020') },
      ],
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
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
      vi.fn(async () => new Response('{}', { status: 200 })),
    )
    const unusable = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      signal,
    )
    expect(unusable).toEqual({
      kind: 'unknown',
      error: expect.stringContaining('应答异常'),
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
    const values = decodeSecretJson(descriptor, secretOf())
    expect(values.secret).toBe(APP_SECRET)
    expect(values.callbackToken).toBe(CALLBACK_TOKEN)
    expect(values.encodingAesKey).toBe(AES_KEY)
  })
})
