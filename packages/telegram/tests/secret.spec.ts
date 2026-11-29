import { describe, expect, it } from 'vitest'
import { deriveWebhookSecret, matchesWebhookSecret } from '../src/secret.ts'

describe('derived webhook secret', () => {
  it('is stable and satisfies Telegram’s secret-token alphabet', () => {
    const token = '123456:ABCDEF'
    const secret = deriveWebhookSecret(token)
    expect(secret).toBe(deriveWebhookSecret(token))
    expect(secret).toMatch(/^[A-Za-z0-9_-]{1,256}$/)
    expect(secret).not.toContain(token.split(':')[1]!)
  })

  it('differs per bot token', () => {
    expect(deriveWebhookSecret('1:a')).not.toBe(deriveWebhookSecret('1:b'))
  })

  it('compares the header in constant time and rejects missing values', () => {
    const secret = deriveWebhookSecret('123456:ABCDEF')
    expect(matchesWebhookSecret(secret, secret)).toBe(true)
    expect(matchesWebhookSecret(secret, undefined)).toBe(false)
    expect(matchesWebhookSecret(secret, `${secret}x`)).toBe(false)
  })
})
