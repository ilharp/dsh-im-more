import { describe, expect, it } from 'vitest'
import { Config, configError, publicBase, routePath } from '../src/adapter.ts'
import type { LineConfig } from '../src/adapter.ts'

/** A complete configuration. */
function config(overrides: Partial<LineConfig> = {}): LineConfig {
  return Config({
    token: 'channel-token',
    secret: 'channel-secret',
    selfId: 'U0123456789abcdef0123456789abcdef',
    publicUrl: 'https://bot.example.com',
    ...overrides,
  } as LineConfig)
}

describe('LINE adapter config', () => {
  it('defaults the two routes', () => {
    const value = config()
    expect(value.webhook.path).toBe('/line')
    expect(value.media.path).toBe('/line-media')
    expect(configError(value)).toBeUndefined()
  })

  it('requires both credentials, the bot user id and the public base', () => {
    expect(() => Config({ secret: 's' } as LineConfig)).toThrow()
    expect(() => Config({ token: 't' } as LineConfig)).toThrow()
    expect(() =>
      Config({ token: 't', secret: 's', publicUrl: 'https://x' } as LineConfig),
    ).toThrow()
    expect(() =>
      Config({ token: 't', secret: 's', selfId: 'U1' } as LineConfig),
    ).toThrow()
  })

  it('marks the token and the secret as secrets', () => {
    expect(Config.dict?.token?.meta.role).toBe('secret')
    expect(Config.dict?.token?.meta.required).toBe(true)
    expect(Config.dict?.secret?.meta.role).toBe('secret')
    expect(Config.dict?.secret?.meta.required).toBe(true)
  })

  it('rejects a public base that is not https', () => {
    expect(
      configError(config({ publicUrl: 'http://bot.example.com' }))?.message,
    ).toContain('publicUrl')
    expect(configError(config({ publicUrl: 'not a url' }))?.message).toContain(
      'publicUrl',
    )
  })

  it('rejects paths that would shadow each other', () => {
    expect(
      configError(
        config({ webhook: { path: '/line' }, media: { path: '/line' } }),
      )?.message,
    ).toContain('must differ')
  })

  it('normalizes paths and the public base', () => {
    expect(routePath('line')).toBe('/line')
    expect(routePath('/line/')).toBe('/line')
    expect(routePath('/line//')).toBe('/line')
    expect(routePath('/')).toBe('/')
    expect(publicBase('https://bot.example.com/')).toBe(
      'https://bot.example.com',
    )
    expect(publicBase('https://bot.example.com///')).toBe(
      'https://bot.example.com',
    )
  })
})
