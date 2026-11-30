import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { parseReaction } from '../src/reads.ts'
import { mountMilky } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mounted() {
  const mounted = await mountMilky()
  contexts.push(mounted.ctx)
  return mounted
}

const groupMessage = {
  id: 'g:123456:7788',
  chat: { id: 'group:123456', type: 'group' },
} as const

describe('group reactions', () => {
  it('adds and removes a reaction with is_add', async () => {
    const { bot } = await mounted()
    const calls: unknown[] = []
    bot.internal.sendGroupMessageReaction = async (
      groupId,
      messageSeq,
      reaction,
      reactionType,
      isAdd,
    ) => {
      calls.push({ groupId, messageSeq, reaction, reactionType, isAdd })
      return {}
    }
    await bot.createReaction(groupMessage, 'face|14')
    await bot.deleteReaction(groupMessage, 'face|14')
    expect(calls).toEqual([
      {
        groupId: 123456,
        messageSeq: 7788,
        reaction: '14',
        reactionType: 'face',
        isAdd: true,
      },
      {
        groupId: 123456,
        messageSeq: 7788,
        reaction: '14',
        reactionType: 'face',
        isAdd: false,
      },
    ])
  })

  it('refuses a reaction in a private chat', async () => {
    const { bot } = await mounted()
    let called = false
    bot.internal.sendGroupMessageReaction = async () => {
      called = true
      return {}
    }
    await expect(
      bot.createReaction(
        {
          id: 'f:20002:12',
          chat: { id: 'private:20002', type: 'direct' },
        },
        'face|14',
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(called).toBe(false)
  })
})

describe('reaction encoding', () => {
  it('defaults a bare value to a face and keeps an explicit type', () => {
    expect(parseReaction('14')).toEqual({ type: 'face', id: '14' })
    expect(parseReaction('face|14')).toEqual({ type: 'face', id: '14' })
    expect(parseReaction('emoji|😀')).toEqual({ type: 'emoji', id: '😀' })
  })

  it('refuses an unknown reaction type prefix', () => {
    expect(() => parseReaction('sticker|14')).toThrow(/reaction type/)
  })
})
