import { describe, expect, it } from 'vitest'
import { Config, configError, routePath } from '../src/adapter.ts'
import type { DingtalkConfig } from '../src/adapter.ts'

/** A complete configuration of the Stream Mode transport. */
function config(overrides: Partial<DingtalkConfig> = {}): DingtalkConfig {
  return Config({
    appkey: 'dingtest',
    secret: 'secret',
    protocol: 'ws',
    ...overrides,
  } as DingtalkConfig)
}

describe('DingTalk adapter config', () => {
  it('defaults both roots, the route and the retry triple', () => {
    const value = config()
    expect(value.path).toBe('/dingtalk')
    expect(value.apiBaseUrl).toBe('https://api.dingtalk.com')
    expect(value.oapiBaseUrl).toBe('https://oapi.dingtalk.com')
    expect(value.ws).toEqual({
      retryTimes: 6,
      retryInterval: 5_000,
      retryLazy: 60_000,
    })
  })

  it('requires a protocol and both credentials', () => {
    expect(() =>
      Config({ appkey: 'dingtest', secret: 'secret' } as DingtalkConfig),
    ).toThrow()
    expect(() =>
      Config({ secret: 'secret', protocol: 'ws' } as DingtalkConfig),
    ).toThrow()
    expect(() =>
      Config({ appkey: 'dingtest', protocol: 'ws' } as DingtalkConfig),
    ).toThrow()
  })

  it('rejects an empty credential only when the bot starts', () => {
    // The schema sees a present string; the emptiness is what `connect()` reports.
    expect(configError(config({ appkey: '' }))?.message).toContain('appkey')
    expect(configError(config({ secret: '' }))?.message).toContain('secret')
    expect(configError(config())).toBeUndefined()
  })

  it('requires an https root, because the secret rides every request', () => {
    expect(
      configError(config({ apiBaseUrl: 'http://api.dingtalk.com' }))?.message,
    ).toContain('apiBaseUrl')
    expect(
      configError(config({ oapiBaseUrl: 'http://oapi.dingtalk.com' }))?.message,
    ).toContain('oapiBaseUrl')
  })

  it('does not require a web server for the Stream transport', () => {
    expect(configError(config({ protocol: 'ws' }))).toBeUndefined()
  })

  it('normalizes the inbound route path', () => {
    expect(routePath('dingtalk')).toBe('/dingtalk')
    expect(routePath('/dingtalk/')).toBe('/dingtalk')
    expect(routePath('/dingtalk//')).toBe('/dingtalk')
    expect(routePath('/')).toBe('/')
  })

  it('marks the secret field with the secret role', () => {
    const secret = Config.dict?.secret
    expect(secret?.meta.role).toBe('secret')
    expect(secret?.meta.required).toBe(true)
  })
})
