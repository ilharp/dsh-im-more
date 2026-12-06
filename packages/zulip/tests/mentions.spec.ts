import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeMessage } from '../src/adapter.ts'
import { mountZulip, streamMessage } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one message with the bot's own id set to 31. */
async function mentions(content: string, flags?: string[]) {
  const { ctx, bot } = await mountZulip()
  contexts.push(ctx)
  bot.selfId = '31'
  const message = await decodeMessage(bot, streamMessage(1, { content }), flags)
  return message.mentions
}

describe('message mentions', () => {
  it('marks a direct mention from the mentioned flag', async () => {
    const result = await mentions('hello', ['mentioned'])
    expect(result.self).toBe(true)
    expect(result.all).toBe(false)
  })

  it('marks a stream wildcard mention as self and all', async () => {
    const result = await mentions('hello', ['stream_wildcard_mentioned'])
    expect(result).toMatchObject({ self: true, all: true })
  })

  it('marks the legacy wildcard_mentioned flag as self and all', async () => {
    const result = await mentions('hello', ['wildcard_mentioned'])
    expect(result).toMatchObject({ self: true, all: true })
  })

  it('marks a topic wildcard mention as self but not all', async () => {
    const result = await mentions('hello', ['topic_wildcard_mentioned'])
    expect(result).toMatchObject({ self: true, all: false })
  })

  it('collects the mentioned users and recognises its own id in the content', async () => {
    const result = await mentions('hi @**Alice|31**', [])
    expect(result.self).toBe(true)
    expect(result.users).toEqual([{ id: '31', name: 'Alice' }])
  })

  it('falls back to the content when the event carried no flags', async () => {
    const result = await mentions('hi @_**Bob|31** and @**Carol|44**')
    expect(result.self).toBe(true)
    expect(result.all).toBe(false)
    expect(result.users.map((user) => user.id)).toEqual(['31', '44'])
  })
})
