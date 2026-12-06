import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config, SMTP } from '../src/adapter.ts'
import type { MailConfig } from '../src/adapter.ts'
import { lastTransporter, resetTransporter } from './nodemailerMock.ts'
import { BASE_CONFIG } from './mount.ts'

vi.mock('nodemailer', async () => ({
  createTransport: (await import('./nodemailerMock.ts')).createTransport,
}))

afterEach(() => {
  resetTransporter()
})

/** Build the SMTP transport of one configuration. */
function smtp(overrides: Partial<MailConfig> = {}): SMTP {
  return new SMTP(Config({ ...BASE_CONFIG, ...overrides }))
}

describe('SMTP transport', () => {
  it('uses the bare address as From when no name is configured', () => {
    expect(smtp().from).toBe('bot@example.com')
  })

  it('formats From as "Name <address>" when a name is configured', () => {
    expect(smtp({ name: 'Mail Bot' }).from).toBe('Mail Bot <bot@example.com>')
    expect(smtp({ selfId: 'other@example.com', name: 'Mail Bot' }).from).toBe(
      'Mail Bot <other@example.com>',
    )
  })

  it('creates the nodemailer transport from the configured endpoint and returns its Message-ID', async () => {
    const transport = smtp()
    expect(lastTransporter().config).toEqual({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'bot@example.com', pass: 'secret' },
    })
    lastTransporter().messageId = '<sent@example.com>'
    await expect(
      transport.send({ to: 'alice@example.org', html: '<pre>x</pre>' }),
    ).resolves.toBe('<sent@example.com>')
    expect(lastTransporter().sent[0]).toMatchObject({
      to: 'alice@example.org',
      from: 'bot@example.com',
    })
  })
})
