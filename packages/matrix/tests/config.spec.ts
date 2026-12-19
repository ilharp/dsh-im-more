import { describe, expect, it } from 'vitest'
import { Config, configError } from '../src/config.ts'

describe('Matrix adapter config', () => {
  it('defaults the route, autoJoin and the endpoint', () => {
    const config = Config({
      host: 'matrix.test',
      id: 'dshbot',
      asToken: 'as',
      hsToken: 'hs',
    })
    expect(config.path).toBe('/matrix')
    expect(config.autoJoin).toBe(true)
    expect(config.threadScope).toBe('thread')
    expect(
      Config({
        host: 'matrix.test',
        id: 'dshbot',
        asToken: 'as',
        hsToken: 'hs',
        threadScope: 'chat',
      }).threadScope,
    ).toBe('chat')
    expect(config.endpoint).toBe('https://matrix.test')
    expect(
      Config({
        host: 'matrix.test',
        id: 'dshbot',
        asToken: 'as',
        hsToken: 'hs',
        endpoint: 'https://hs.example/',
      }).endpoint,
    ).toBe('https://hs.example')
  })

  it('requires the virtual user and both registration tokens', () => {
    expect(() =>
      Config({
        host: 'matrix.test',
        id: 'dshbot',
        asToken: 'as',
      }),
    ).toThrow()
    expect(() =>
      Config({
        host: 'matrix.test',
        id: 'dshbot',
        hsToken: 'hs',
      }),
    ).toThrow()
    expect(() =>
      Config({
        host: 'matrix.test',
        asToken: 'as',
        hsToken: 'hs',
      }),
    ).toThrow()
    expect(() =>
      Config({ id: 'dshbot', asToken: 'as', hsToken: 'hs' }),
    ).toThrow()
  })

  it('marks the endpoint as a URL and refuses a non-http endpoint at load', () => {
    expect(Config.inner?.dict?.endpoint?.meta.role).toBe('url')
    const config = Config({
      host: 'matrix.test',
      id: 'dshbot',
      asToken: 'as',
      hsToken: 'hs',
      endpoint: 'ftp://hs.example',
    })
    expect(configError(config)).toBeInstanceOf(Error)
  })

  it('marks both tokens as secrets', () => {
    expect(Config.inner?.dict?.asToken?.meta.role).toBe('secret')
    expect(Config.inner?.dict?.hsToken?.meta.role).toBe('secret')
  })
})
