import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { encodeEmoji } from '../src/decode.ts'
import { mountOnline } from './fixtures.ts'
import type { Call, Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

/** The reaction calls the adapter made. */
function reactionCalls(calls: readonly Call[]): Call[] {
  return calls.filter((call) => call.path.includes('/reactions/'))
}

describe('reactions', () => {
  it('adds a reaction with the bot identity and the encoded emoji', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.createReaction(
      { id: '900', chat: { id: '200', type: 'group' } },
      'party:600',
    )
    const call = reactionCalls(mounted.calls)[0]!
    expect(call.method).toBe('PUT')
    // A custom emoji travels as `name:id`, URL-encoded.
    expect(call.path).toBe(
      '/channels/200/messages/900/reactions/party%3A600/@me',
    )
  })

  it('removes the bot reaction from the same route', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.deleteReaction(
      { id: '900', chat: { id: '200', type: 'group' } },
      '👍',
    )
    const call = reactionCalls(mounted.calls)[0]!
    expect(call.method).toBe('DELETE')
    expect(call.path).toBe(
      '/channels/200/messages/900/reactions/%F0%9F%91%8D/@me',
    )
  })

  it('decodes an inbound emoji to the encoding the sender parses back', () => {
    expect(encodeEmoji({ id: '600', name: 'party' })).toBe('party:600')
    expect(encodeEmoji({ name: '👍' })).toBe('👍')
  })
})
