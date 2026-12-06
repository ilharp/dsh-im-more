import { describe, expect, it } from 'vitest'
import { Config } from '../src/adapter.ts'
import type { ZulipConfig } from '../src/adapter.ts'

/** A complete configuration. */
function config(overrides: Partial<ZulipConfig> = {}): ZulipConfig {
  return Config({
    baseUrl: 'https://org.zulip.test',
    email: 'bot@example.test',
    key: 'secret-key',
    ...overrides,
  } as ZulipConfig)
}

describe('Zulip adapter config', () => {
  it('defaults the transport, the retry triple and allPublicStreams', () => {
    const value = config()
    expect(value.protocol).toBe('polling')
    expect(value.retryTimes).toBe(6)
    expect(value.retryInterval).toBe(5_000)
    expect(value.retryLazy).toBe(60_000)
    expect(value.allPublicStreams).toBe(false)
  })

  it('carries the configured credentials', () => {
    expect(config()).toMatchObject({
      baseUrl: 'https://org.zulip.test',
      email: 'bot@example.test',
      key: 'secret-key',
    })
  })

  it('requires baseUrl', () => {
    expect(() =>
      Config({ email: 'bot@example.test', key: 'k' } as ZulipConfig),
    ).toThrow()
  })

  it('requires email and key', () => {
    expect(() =>
      Config({ baseUrl: 'https://org.zulip.test', key: 'k' } as ZulipConfig),
    ).toThrow()
    expect(() =>
      Config({
        baseUrl: 'https://org.zulip.test',
        email: 'bot@example.test',
      } as ZulipConfig),
    ).toThrow()
  })

  it('accepts only the polling transport', () => {
    expect(() => config({ protocol: 'webhook' as 'polling' })).toThrow()
    expect(config({ protocol: 'polling' }).protocol).toBe('polling')
  })
})
