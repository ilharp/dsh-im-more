import { describe, expect, it } from 'vitest'
import { classifySlackError, SlackApiError } from '../src/adapter.ts'
import { bodyOf, hookApi, jsonAnswer, mountSlack } from './mount.ts'

const message = {
  id: '1750000000.000100',
  chat: { id: 'C1', type: 'group' as const },
}

describe('reactions', () => {
  it('adds a reaction under the emoji name', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () => jsonAnswer({ ok: true }))
    await bot.createReaction(message, ':tada:')
    expect(bodyOf(calls[0]!)).toEqual({
      channel: 'C1',
      timestamp: '1750000000.000100',
      name: 'tada',
    })
    await ctx.fiber.dispose()
  })

  it('removes a reaction under the same name', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () => jsonAnswer({ ok: true }))
    await bot.deleteReaction(message, '+1')
    expect(calls[0]!.path).toBe('/api/reactions.remove')
    expect(bodyOf(calls[0]!)).toEqual({
      channel: 'C1',
      timestamp: '1750000000.000100',
      name: '+1',
    })
    await ctx.fiber.dispose()
  })

  it('classifies a rejected emoji name as invalid and unpublished', () => {
    const classified = classifySlackError(
      new SlackApiError('slack reactions.add failed: invalid_name', {
        method: 'reactions.add',
        status: 200,
        code: 'invalid_name',
      }),
    )
    expect(classified).toMatchObject({ kind: 'invalid', published: 'no' })
  })
})
