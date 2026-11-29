import { describe, expect, it } from 'vitest'
import type { Config as TelegramConfig } from '../src/config.ts'
import { Config } from '../src/config.ts'

describe('Telegram adapter config', () => {
  it('defaults to polling with link previews enabled', () => {
    const config = Config({ token: '123456:secret' } as TelegramConfig)
    expect(config.transport).toBe('polling')
    expect(config.apiBaseUrl).toBe('https://api.telegram.org')
    expect(config.linkPreview).toBe(true)
    expect(config.dropPendingUpdates).toBe(true)
    expect(config.polling.mediaGroupWindowMs).toBe(1_200)
    expect(config.polling.retryTimes).toBe(6)
    expect(config.files.local).toBe(false)
    expect(config.webhook.path).toBe('/telegram/webhook')
  })

  it('accepts the webhook transport', () => {
    const config = Config({
      token: '123456:secret',
      transport: 'webhook',
      webhook: { publicUrl: 'https://example.com' },
    } as TelegramConfig)
    expect(config.transport).toBe('webhook')
    expect(config.webhook.publicUrl).toBe('https://example.com')
  })
})
