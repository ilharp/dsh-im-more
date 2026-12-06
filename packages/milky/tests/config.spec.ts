import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { MilkyConfigError } from '../src/errors.ts'
import type { MilkyConfig } from '../src/adapter.ts'
import { MilkyBot } from '../src/adapter.ts'
import {
  createMilkyRequest,
  eventUrl,
  milkyOrigin,
  normalizeEndpoint,
} from '../src/request.ts'

const base = { endpoint: 'http://127.0.0.1:3000', selfId: '10001' }

describe('Milky adapter config', () => {
  it('defaults to no token and the fast/lazy reconnect budget', () => {
    const config = Config(base as MilkyConfig)
    expect(config.token).toBe('')
    expect(config.ws.retryTimes).toBe(6)
    expect(config.ws.retryIntervalMs).toBe(5_000)
    expect(config.ws.retryLazyMs).toBe(60_000)
  })

  it('requires an endpoint and a numeric selfId', () => {
    expect(() => Config({ selfId: '10001' } as never)).toThrow()
    expect(() =>
      Config({ endpoint: 'http://localhost:3000' } as never),
    ).toThrow()
    expect(() => Config({ ...base, selfId: 'bot' } as never)).toThrow()
    expect(() => Config({ ...base, selfId: '' } as never)).toThrow()
  })

  it('reduces the endpoint to its origin and strips a trailing slash', () => {
    expect(normalizeEndpoint('http://127.0.0.1:3000/')).toBe(
      'http://127.0.0.1:3000',
    )
    expect(normalizeEndpoint('http://127.0.0.1:3000/sub/path/?x=1')).toBe(
      'http://127.0.0.1:3000/sub/path/?x=1',
    )
    expect(milkyOrigin('http://127.0.0.1:3000/sub/path/?x=1')).toBe(
      'http://127.0.0.1:3000',
    )
    expect(milkyOrigin('https://bot.example.com')).toBe(
      'https://bot.example.com',
    )
  })

  it('refuses an endpoint that is not an http(s) URL', () => {
    expect(() => milkyOrigin('ws://127.0.0.1:3000')).toThrow(MilkyConfigError)
    expect(() => milkyOrigin('127.0.0.1:3000')).toThrow(MilkyConfigError)
    expect(() => milkyOrigin('ftp://127.0.0.1')).toThrow(MilkyConfigError)
  })

  it('derives the event socket from the same origin', () => {
    expect(
      eventUrl(createMilkyRequest({} as Context, '', 'http://127.0.0.1:3000')),
    ).toBe('ws://127.0.0.1:3000/event')
    expect(
      eventUrl(
        createMilkyRequest({} as Context, '', 'https://bot.example.com'),
      ),
    ).toBe('wss://bot.example.com/event')
  })

  it('asserts selfId in the constructor even when the schema was bypassed', () => {
    const config = { ...base, selfId: 'not-a-number' } as MilkyConfig
    expect(() => new MilkyBot({} as Context, config)).toThrow(MilkyConfigError)
  })
})
