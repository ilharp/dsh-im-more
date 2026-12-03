import { describe, expect, it } from 'vitest'
import { hookApi, jsonAnswer, mountSlack } from './mount.ts'

const chat = { id: 'C1', type: 'group' as const }

describe('reading one message', () => {
  it('bounds the history query on both ends', async () => {
    const { ctx, bot, calls } = await mountSetup()
    const message = await bot.getMessage(chat, '1750000000.000100')
    expect(calls[0]!.query.get('channel')).toBe('C1')
    expect(calls[0]!.query.get('oldest')).toBe('1750000000.0001')
    expect(calls[0]!.query.get('latest')).toBe('1750000000.0001')
    expect(calls[0]!.query.get('inclusive')).toBe('true')
    expect(calls[0]!.query.get('limit')).toBe('1')
    expect(message.id).toBe('1750000000.000100')
    await ctx.fiber.dispose()
  })

  it('reports a timestamp that names no message as not-found', async () => {
    const { ctx, bot } = await mountSetup([])
    await expect(
      bot.getMessage(chat, '1750000000.000999'),
    ).rejects.toMatchObject({ kind: 'not-found', published: 'no' })
    await ctx.fiber.dispose()
  })

  it('reports the chat the caller asked about, not one from the answer', async () => {
    const { ctx, bot } = await mountSetup()
    const message = await bot.getMessage(
      { id: 'D1', type: 'direct' },
      '1750000000.000100',
    )
    expect(message.chat).toEqual({ id: 'D1', type: 'direct' })
    expect(message.content.toString()).toContain('from history')
    await ctx.fiber.dispose()
  })
})

/** Mount a bot whose history read answers one message, or nothing. */
async function mountSetup(messages?: unknown[]) {
  const mounted = await mountSlack()
  const calls = hookApi(mounted.ctx, () =>
    jsonAnswer({
      ok: true,
      messages: messages ?? [
        {
          ts: '1750000000.000100',
          text: 'from history',
          user: 'U1',
        },
      ],
    }),
  )
  return { ...mounted, calls }
}
