/** The `whatsapp` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { WhatsappBot } from '../src/adapter.ts'

const SYSTEM_TOKEN = 'system-user-token'
const VERIFY_TOKEN = 'webhook-verify-token'
const APP_SECRET = 'whatsapp-app-secret'
const PHONE_NUMBER_ID = '123456789012345'

/** One stored bot whose appId is the phone number's Graph id. */
function botOf(appId = PHONE_NUMBER_ID): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'whatsapp',
    label: 'Test bot',
    appId,
    satoriId: `whatsapp:${appId}`,
    options: { phoneNumberId: appId },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

/** The JSON secret carrying the Cloud API credentials. */
function secretOf(): string {
  return encodeSecretJson(descriptor, {
    systemToken: SYSTEM_TOKEN,
    verifyToken: VERIFY_TOKEN,
    appSecret: APP_SECRET,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('whatsapp platform registration', () => {
  it('uses the adapter and the descriptor id, and prefixes the satori id with the platform', () => {
    expect(platform.id).toBe('whatsapp')
    expect(platform.adapter).toBe(WhatsappBot)
    expect(platform.satoriId(PHONE_NUMBER_ID)).toBe('whatsapp:123456789012345')
  })

  it('maps the Cloud API credentials, renaming the app secret to the adapter key', () => {
    const bot = botOf()
    const config = platform.adapterConfig(
      bot,
      platform.options(bot.options),
      secretOf(),
    )
    expect(config).toEqual({
      phoneNumberId: PHONE_NUMBER_ID,
      systemToken: SYSTEM_TOKEN,
      verifyToken: VERIFY_TOKEN,
      secret: APP_SECRET,
      webhook: { path: '/whatsapp/webhook' },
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

  it('answers ready when the Graph confirms the phone number with the system token', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetcher)
    const bot = botOf()
    const readiness = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(readiness).toEqual({ kind: 'ready' })
    expect(fetcher).toHaveBeenCalledWith(
      `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}`,
      expect.objectContaining({
        headers: { Authorization: `Bearer ${SYSTEM_TOKEN}` },
      }),
    )
  })

  it('answers credentials on a rejected system token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('{"error":{"code":190}}', { status: 401 }),
      ),
    )
    const bot = botOf()
    const rejected = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(rejected).toEqual({
      kind: 'incomplete',
      issues: [{ code: 'credentials', message: expect.any(String) }],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":{"code":4}}', { status: 403 })),
    )
    const forbidden = await platform.check!(
      bot,
      platform.options(bot.options),
      secretOf(),
      new AbortController().signal,
    )
    expect(forbidden).toEqual({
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
      vi.fn(
        async () =>
          new Response('{"error":{"message":"server down"}}', { status: 500 }),
      ),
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
    expect(values.systemToken).toBe(SYSTEM_TOKEN)
    expect(values.verifyToken).toBe(VERIFY_TOKEN)
    expect(values.appSecret).toBe(APP_SECRET)
  })
})
