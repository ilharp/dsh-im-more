import { describe, expect, it } from 'vitest'
import { Config, configError, routePath } from '../src/adapter.ts'
import type { SlackConfig } from '../src/adapter.ts'

/** A complete configuration of the Socket Mode transport. */
function config(overrides: Partial<SlackConfig> = {}): SlackConfig {
  return Config({
    selfId: 'U0BOT',
    botToken: 'xoxb-test',
    token: 'xapp-test',
    protocol: 'ws',
    ...overrides,
  } as SlackConfig)
}

describe('Slack adapter config', () => {
  it('defaults the route, the API root, thread broadcast and the retry triple', () => {
    const value = config()
    expect(value.path).toBe('/slack')
    expect(value.apiBaseUrl).toBe('https://slack.com/api')
    expect(value.replyBroadcast).toBe(false)
    expect(value.ws).toEqual({
      retryTimes: 6,
      retryInterval: 5_000,
      retryLazy: 60_000,
    })
    expect(value.signing).toBe('')
  })

  it('requires an app-level token for the Socket Mode transport', () => {
    expect(configError(config({ token: '' }))?.message).toContain('needs token')
    expect(configError(config())).toBeUndefined()
  })

  it('requires a signing secret for the Events API transport', () => {
    const missing = configError(config({ protocol: 'http' }))
    expect(missing?.message).toContain('needs signing')
    expect(
      configError(config({ protocol: 'http', signing: 'secret', token: '' })),
    ).toBeUndefined()
  })

  it('requires selfId and botToken', () => {
    expect(configError(config({ selfId: '' }))?.message).toContain('selfId')
    expect(configError(config({ botToken: '' }))?.message).toContain('botToken')
    expect(() =>
      Config({ botToken: 'xoxb', protocol: 'ws' } as SlackConfig),
    ).toThrow()
    expect(() =>
      Config({ selfId: 'U1', protocol: 'ws' } as SlackConfig),
    ).toThrow()
  })

  it('requires a protocol', () => {
    expect(() =>
      Config({ selfId: 'U1', botToken: 'xoxb', token: 'xapp' } as SlackConfig),
    ).toThrow()
  })

  it('normalizes the inbound route path', () => {
    expect(routePath('slack')).toBe('/slack')
    expect(routePath('/slack/')).toBe('/slack')
    expect(routePath('/slack//')).toBe('/slack')
    expect(routePath('/')).toBe('/')
  })
})
