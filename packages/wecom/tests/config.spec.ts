import { describe, expect, it } from 'vitest'
import {
  AES_KEY_CHARS,
  Config,
  configError,
  routePath,
} from '../src/adapter.ts'
import type { WecomConfig } from '../src/adapter.ts'

/** A complete configuration. */
function config(overrides: Partial<WecomConfig> = {}): WecomConfig {
  return Config({
    corpId: 'ww0123456789abcdef',
    agentId: '1000002',
    secret: 'corp-secret',
    token: 'callback-token',
    aesKey: 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C',
    ...overrides,
  } as WecomConfig)
}

describe('WeCom adapter config', () => {
  it('defaults the callback path and the API root', () => {
    const value = config()
    expect(value.path).toBe('/wecom')
    expect(value.apiBaseUrl).toBe('https://qyapi.weixin.qq.com')
    expect(configError(value)).toBeUndefined()
  })

  it('requires all five credentials', () => {
    expect(() =>
      Config({
        agentId: '1',
        secret: 's',
        token: 't',
        aesKey: 'a',
      } as WecomConfig),
    ).toThrow()
    expect(() =>
      Config({
        corpId: 'c',
        secret: 's',
        token: 't',
        aesKey: 'a',
      } as WecomConfig),
    ).toThrow()
    expect(() =>
      Config({
        corpId: 'c',
        agentId: '1',
        token: 't',
        aesKey: 'a',
      } as WecomConfig),
    ).toThrow()
    expect(() =>
      Config({
        corpId: 'c',
        agentId: '1',
        secret: 's',
        aesKey: 'a',
      } as WecomConfig),
    ).toThrow()
    expect(() =>
      Config({
        corpId: 'c',
        agentId: '1',
        secret: 's',
        token: 't',
      } as WecomConfig),
    ).toThrow()
    for (const field of [
      'corpId',
      'agentId',
      'secret',
      'token',
      'aesKey',
    ] as const) {
      expect(configError(config({ [field]: '' }))?.message).toContain(field)
    }
  })

  it('marks the three callback and application credentials as secrets', () => {
    expect(Config.dict?.secret?.meta.role).toBe('secret')
    expect(Config.dict?.token?.meta.role).toBe('secret')
    expect(Config.dict?.aesKey?.meta.role).toBe('secret')
    expect(Config.dict?.secret?.meta.required).toBe(true)
    expect(Config.dict?.token?.meta.required).toBe(true)
    expect(Config.dict?.aesKey?.meta.required).toBe(true)
  })

  it('requires an EncodingAESKey of exactly 43 letters or digits', () => {
    expect(AES_KEY_CHARS).toBe(43)
    expect(
      configError(config({ aesKey: 'a'.repeat(AES_KEY_CHARS - 1) }))?.message,
    ).toContain('aesKey')
    expect(
      configError(config({ aesKey: 'a'.repeat(AES_KEY_CHARS + 1) }))?.message,
    ).toContain('aesKey')
    expect(
      configError(config({ aesKey: 'a'.repeat(AES_KEY_CHARS - 1) + '+' }))
        ?.message,
    ).toContain('aesKey')
    expect(
      configError(config({ aesKey: 'a'.repeat(AES_KEY_CHARS) })),
    ).toBeUndefined()
  })

  it('requires a positive integer AgentID and a short alphanumeric token', () => {
    expect(configError(config({ agentId: 'abc' }))?.message).toContain(
      'agentId',
    )
    expect(configError(config({ agentId: '0' }))?.message).toContain('agentId')
    expect(configError(config({ agentId: '1.5' }))?.message).toContain(
      'agentId',
    )
    expect(configError(config({ token: 'a'.repeat(33) }))?.message).toContain(
      'token',
    )
    expect(
      configError(config({ agentId: '1000002', token: 'a-'.repeat(16) })),
    ).toBeUndefined()
  })

  it('requires an https API root and normalizes the callback path', () => {
    expect(
      configError(config({ apiBaseUrl: 'http://qyapi.weixin.qq.com' }))
        ?.message,
    ).toContain('https')
    expect(configError(config({ apiBaseUrl: '' }))?.message).toContain(
      'apiBaseUrl',
    )
    expect(routePath('wecom')).toBe('/wecom')
    expect(routePath('/wecom/')).toBe('/wecom')
    expect(routePath('/wecom//')).toBe('/wecom')
    expect(routePath('/hooks/wecom')).toBe('/hooks/wecom')
    expect(routePath('/')).toBe('/')
  })
})
