import { describe, expect, it } from 'vitest'
import { Config, configError, KookBot, routePath } from '../src/adapter.ts'
import type { KookConfig } from '../src/adapter.ts'
import { mountKook } from './mount.ts'

describe('KOOK adapter config', () => {
  it('defaults the API root, the route and the retry budget', () => {
    const config = Config({
      token: 'token',
      selfId: '10000',
      protocol: 'ws',
    } as KookConfig)
    expect(config.apiBaseUrl).toBe('https://www.kookapp.cn/api/v3')
    expect(config.path).toBe('/kook')
    expect(config.verifyToken).toBe('')
    expect(config.ws).toEqual({
      retryTimes: 6,
      retryInterval: 5_000,
      retryLazy: 60_000,
    })
  })

  it('requires the bot token and selfId', () => {
    expect(() =>
      Config({ selfId: '10000', protocol: 'ws' } as KookConfig),
    ).toThrow()
    expect(() =>
      Config({ token: 'token', protocol: 'ws' } as KookConfig),
    ).toThrow()
  })

  it('refuses a selfId that is not numeric', () => {
    expect(() =>
      Config({
        token: 'token',
        selfId: 'kook-1',
        protocol: 'ws',
      } as KookConfig),
    ).toThrow()
  })

  it('requires an explicit protocol', () => {
    expect(() =>
      Config({ token: 'token', selfId: '10000' } as KookConfig),
    ).toThrow()
  })

  it('needs verifyToken for the http protocol only', () => {
    const ws = Config({
      token: 'token',
      selfId: '10000',
      protocol: 'ws',
    } as KookConfig)
    expect(configError(ws)).toBeUndefined()
    const http = Config({
      token: 'token',
      selfId: '10000',
      protocol: 'http',
    } as KookConfig)
    expect(configError(http)?.message).toContain('verifyToken')
    expect(
      configError(
        Config({
          token: 'token',
          selfId: '10000',
          protocol: 'http',
          verifyToken: 'verify',
        } as KookConfig),
      ),
    ).toBeUndefined()
  })

  it('refuses a webhook profile without its token when the plugin loads', async () => {
    const { ctx } = await mountKook()
    expect(
      () =>
        new KookBot(
          ctx,
          Config({
            token: 'token',
            selfId: '10000',
            protocol: 'http',
          } as KookConfig),
        ),
    ).toThrow(/verifyToken/)
    await ctx.fiber.dispose()
  })

  it('refuses an API root that is not http(s)', () => {
    const config = Config({
      token: 'token',
      selfId: '10000',
      protocol: 'ws',
      apiBaseUrl: 'ftp://kook.example/api',
    } as KookConfig)
    expect(configError(config)?.message).toContain('http(s)')
  })

  it('normalizes the route path', () => {
    expect(routePath('kook')).toBe('/kook')
    expect(routePath('/kook/')).toBe('/kook')
    expect(routePath('/')).toBe('/')
  })
})
