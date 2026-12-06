import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { Config } from '../src/adapter.ts'
import type { MailConfig } from '../src/adapter.ts'
import { BASE_CONFIG, mountMail } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('Mail adapter config', () => {
  it('applies the documented defaults', () => {
    const config = Config(BASE_CONFIG)
    expect(config).toMatchObject({
      username: 'bot@example.com',
      subject: 'Koishi',
      mailbox: 'INBOX',
      imap: { host: 'imap.example.com', tls: true, port: 993 },
      smtp: { host: 'smtp.example.com', tls: true, port: 465 },
      retry: { times: 6, interval: 5_000, lazy: 60_000 },
      media: { stagingTtlMs: 600_000, maxStagedBytes: 64 * 1024 * 1024 },
    })
  })

  it('requires the login and both endpoints', () => {
    expect(() => Config({} as MailConfig)).toThrow()
    expect(() =>
      Config({
        password: 'x',
        imap: { host: 'i' },
        smtp: { host: 's' },
      } as MailConfig),
    ).toThrow()
    expect(() =>
      Config({
        username: 'u',
        imap: { host: 'i' },
        smtp: { host: 's' },
      } as MailConfig),
    ).toThrow()
    expect(() =>
      Config({
        username: 'u',
        password: 'x',
        smtp: { host: 's' },
      } as MailConfig),
    ).toThrow()
    expect(() =>
      Config({
        username: 'u',
        password: 'x',
        imap: { host: 'i' },
      } as MailConfig),
    ).toThrow()
  })

  it('declares the password as a secret', () => {
    const schema = JSON.parse(JSON.stringify(Config)) as {
      refs?: Record<string, { meta?: { role?: string; required?: boolean } }>
    }
    const roles = Object.values(schema.refs ?? {}).map((ref) => ref.meta?.role)
    expect(roles).toContain('secret')
  })

  it('defaults the IMAP port by TLS', () => {
    const secure = Config(BASE_CONFIG)
    expect(secure.imap).toEqual({
      host: 'imap.example.com',
      tls: true,
      port: 993,
    })
    const plain = Config({
      ...BASE_CONFIG,
      imap: { host: 'imap.example.com', tls: false },
    } as MailConfig)
    expect(plain.imap).toEqual({
      host: 'imap.example.com',
      tls: false,
      port: 143,
    })
  })

  it('defaults the SMTP port by TLS', () => {
    const secure = Config(BASE_CONFIG)
    expect(secure.smtp).toEqual({
      host: 'smtp.example.com',
      tls: true,
      port: 465,
    })
    const plain = Config({
      ...BASE_CONFIG,
      smtp: { host: 'smtp.example.com', tls: false },
    } as MailConfig)
    expect(plain.smtp).toEqual({
      host: 'smtp.example.com',
      tls: false,
      port: 25,
    })
  })

  it('keeps an explicitly configured port next to TLS', () => {
    const config = Config({
      ...BASE_CONFIG,
      imap: { host: 'imap.example.com', tls: true, port: 143 },
      smtp: { host: 'smtp.example.com', tls: false, port: 2525 },
    })
    expect(config.imap.port).toBe(143)
    expect(config.smtp.port).toBe(2525)
  })

  it('defaults selfId to the login name', async () => {
    const named = await mountMail()
    contexts.push(named.ctx)
    expect(named.bot.selfId).toBe('bot@example.com')
    expect(named.bot.id).toBe('mail:bot@example.com')

    const explicit = await mountMail({ selfId: 'other@example.com' })
    contexts.push(explicit.ctx)
    expect(explicit.bot.selfId).toBe('other@example.com')
    expect(explicit.bot.id).toBe('mail:other@example.com')
  })
})
