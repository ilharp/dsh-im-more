/** The `mail` platform registration: id, field mapping, secret decoding and the readiness check. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImBot, ImBotId } from '@deepseek-ai/dsh-im-connector'
import { decodeSecretJson, encodeSecretJson } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'
import { platform } from '../src/index.ts'
import { MailBot } from '../src/adapter.ts'

const USERNAME = 'user@example.com'

/** One stored bot whose appId matches the login name. */
function botOf(appId = USERNAME): ImBot {
  return {
    id: 'bot-1' as ImBotId,
    platform: 'mail',
    label: 'Test bot',
    appId,
    satoriId: `mail:${appId}`,
    options: {
      username: appId,
      imapHost: 'imap.example.com',
      imapPort: 993,
      imapTls: true,
      smtpHost: 'smtp.example.com',
      smtpPort: 465,
      smtpTls: true,
      mailbox: 'INBOX',
    },
    enabled: true,
    access: { chats: [], users: [], writable: true },
    createdAt: 0,
    updatedAt: 0,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('mail platform registration', () => {
  it('uses the adapter and the descriptor id, and agrees with the adapter bot id', () => {
    expect(platform.id).toBe('mail')
    expect(platform.adapter).toBe(MailBot)
    expect(platform.satoriId(USERNAME)).toBe(`mail:${USERNAME}`)
  })

  it('maps the endpoints and the password into the adapter configuration', () => {
    const bot = botOf()
    const options = platform.options(bot.options)
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { password: 'pw' }),
    )
    expect(config).toEqual({
      username: USERNAME,
      selfId: USERNAME,
      password: 'pw',
      mailbox: 'INBOX',
      imap: { host: 'imap.example.com', port: 993, tls: true },
      smtp: { host: 'smtp.example.com', port: 465, tls: true },
    })
  })

  it('maps a plain-SMTP endpoint onto the adapter configuration', () => {
    const bot = botOf()
    const options = platform.options({
      ...bot.options,
      imapPort: 143,
      imapTls: false,
      smtpPort: 25,
      smtpTls: false,
      mailbox: 'Archive',
    })
    const config = platform.adapterConfig(
      bot,
      options,
      encodeSecretJson(descriptor, { password: 'pw' }),
    )
    expect(config).toEqual({
      username: USERNAME,
      selfId: USERNAME,
      password: 'pw',
      mailbox: 'Archive',
      imap: { host: 'imap.example.com', port: 143, tls: false },
      smtp: { host: 'smtp.example.com', port: 25, tls: false },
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
    const bot = { ...botOf(), appId: 'other@example.com' }
    expect(() =>
      platform.adapterConfig(
        bot,
        platform.options(bot.options),
        encodeSecretJson(descriptor, { password: 'pw' }),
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
      encodeSecretJson(descriptor, { password: 'pw' }),
      new AbortController().signal,
    )
    expect(readiness).toEqual({
      kind: 'unknown',
      error:
        'Mail credentials can only be confirmed once the bot is running; check its state in the list.',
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
      encodeSecretJson(descriptor, { password: 'pw' }),
    )
    expect(values.password).toBe('pw')
  })
})
