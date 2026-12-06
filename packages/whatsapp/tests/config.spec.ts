import { describe, expect, it } from 'vitest'
import { Config, configError, routePath } from '../src/adapter.ts'
import type { WhatsappConfig } from '../src/adapter.ts'

/** A complete configuration. */
function config(overrides: Partial<WhatsappConfig> = {}): WhatsappConfig {
  return Config({
    phoneNumberId: '123456789012345',
    systemToken: 'system-token',
    verifyToken: 'verify-token',
    secret: 'app-secret',
    ...overrides,
  } as WhatsappConfig)
}

describe('WhatsApp adapter config', () => {
  it('defaults the API root, the callback path and the link preview', () => {
    const value = config()
    expect(value.apiBaseUrl).toBe('https://graph.facebook.com')
    expect(value.webhook.path).toBe('/whatsapp')
    expect(value.linkPreview).toBe(true)
    expect(configError(value)).toBeUndefined()
  })

  it('requires the number, the token, the subscription token and the app secret', () => {
    expect(() =>
      Config({
        systemToken: 't',
        verifyToken: 'v',
        secret: 's',
      } as WhatsappConfig),
    ).toThrow()
    expect(() =>
      Config({
        phoneNumberId: '1',
        verifyToken: 'v',
        secret: 's',
      } as WhatsappConfig),
    ).toThrow()
    expect(() =>
      Config({
        phoneNumberId: '1',
        systemToken: 't',
        secret: 's',
      } as WhatsappConfig),
    ).toThrow()
    expect(() =>
      Config({
        phoneNumberId: '1',
        systemToken: 't',
        verifyToken: 'v',
      } as WhatsappConfig),
    ).toThrow()
  })

  it('marks the three credentials as secrets', () => {
    expect(Config.dict?.systemToken?.meta.role).toBe('secret')
    expect(Config.dict?.systemToken?.meta.required).toBe(true)
    expect(Config.dict?.verifyToken?.meta.role).toBe('secret')
    expect(Config.dict?.verifyToken?.meta.required).toBe(true)
    expect(Config.dict?.secret?.meta.role).toBe('secret')
    expect(Config.dict?.secret?.meta.required).toBe(true)
  })

  it('reports an empty credential through configError', () => {
    expect(configError(config({ systemToken: '' }))?.message).toContain(
      'systemToken',
    )
    expect(configError(config({ verifyToken: '' }))?.message).toContain(
      'verifyToken',
    )
    expect(configError(config({ secret: '' }))?.message).toContain('secret')
    expect(configError(config({ phoneNumberId: '' }))?.message).toContain(
      'phoneNumberId',
    )
  })

  it('rejects an API root that is not an absolute https URL', () => {
    expect(
      configError(config({ apiBaseUrl: 'http://graph.facebook.com' }))?.message,
    ).toContain('https')
    expect(configError(config({ apiBaseUrl: 'not a url' }))?.message).toContain(
      'apiBaseUrl',
    )
    expect(configError(config({ apiBaseUrl: '' }))?.message).toContain(
      'apiBaseUrl',
    )
  })

  it('normalizes a callback path', () => {
    expect(routePath('whatsapp')).toBe('/whatsapp')
    expect(routePath('/whatsapp/')).toBe('/whatsapp')
    expect(routePath('/whatsapp//')).toBe('/whatsapp')
    expect(routePath('/hooks/whatsapp')).toBe('/hooks/whatsapp')
    expect(routePath('/')).toBe('/')
  })
})
