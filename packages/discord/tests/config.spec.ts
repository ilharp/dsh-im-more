import { describe, expect, it } from 'vitest'
import { Config, defaultIntents } from '../src/adapter.ts'
import type { DiscordConfig } from '../src/adapter.ts'
import { Gateway } from '../src/types/index.ts'

describe('configuration', () => {
  it('defaults to the documented intents, API base URL and reconnect budget', () => {
    const config = Config({
      token: 'bot-token',
      selfId: '10001',
    } as DiscordConfig)
    expect(config.intents).toBe(46_592)
    expect(defaultIntents()).toBe(46_592)
    expect(config.intents).toBe(
      Gateway.Intent.GUILD_MESSAGES |
        Gateway.Intent.GUILD_MESSAGE_REACTIONS |
        Gateway.Intent.DIRECT_MESSAGES |
        Gateway.Intent.DIRECT_MESSAGE_REACTIONS |
        Gateway.Intent.MESSAGE_CONTENT,
    )
    expect(config.apiBaseUrl).toBe('https://discord.com/api/v10')
    expect(config.ws).toEqual({
      retryTimes: 6,
      retryInterval: 5_000,
      retryLazy: 60_000,
    })
  })

  it('defaults the stream interval and the link preview', () => {
    const config = Config({
      token: 'bot-token',
      selfId: '10001',
    } as DiscordConfig)
    expect(config.stream.intervalMs).toBe(1_000)
    expect(config.linkPreview).toBe(true)
  })

  it('refuses a selfId that is not a snowflake', () => {
    expect(() =>
      Config({ token: 'bot-token', selfId: 'bot-1' } as DiscordConfig),
    ).toThrow()
    expect(
      Config({ token: 'bot-token', selfId: '10001' } as DiscordConfig).selfId,
    ).toBe('10001')
  })

  it('requires a token', () => {
    expect(() => Config({ selfId: '10001' } as DiscordConfig)).toThrow()
  })

  it('accepts an explicit intents bitset', () => {
    const intents =
      Gateway.Intent.GUILD_MESSAGES | Gateway.Intent.DIRECT_MESSAGES
    const config = Config({
      token: 'bot-token',
      selfId: '10001',
      intents,
    } as Parameters<typeof Config>[0])
    expect(config.intents).toBe(intents)
  })
})
