import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { answering, envelope, hookApi, mountKook } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One `/message/view` answer. */
function messageView(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    type: 9,
    content: 'hello from the channel',
    author: { id: 'u1', username: 'ann', nickname: 'Annie', bot: false },
    extra: { type: 9, guild_id: 'guild-1', code: '' },
    ...overrides,
  }
}

describe('getMessage', () => {
  it('reads a channel message through /message/view', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/view': () => envelope(messageView()),
      }),
    )
    const chat = { id: 'channel-1', type: 'group' as const }
    const message = await bot.getMessage(chat, 'm1')
    expect(calls[0]!.path).toBe('/api/v3/message/view')
    expect(calls[0]!.query.get('msg_id')).toBe('m1')
    expect(message.chat).toEqual(chat)
    expect(message.id).toBe('m1')
    expect(message.sender).toEqual({ id: 'u1', name: 'Annie' })
    expect(message.content.children[0]).toMatchObject({ type: 'p' })
  })

  it('reads a direct message through /user-chat/view and keeps the requested chat', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/user-chat/view': () =>
          envelope(messageView({ id: 'm2', channel_id: 'channel-x' })),
      }),
    )
    const chat = { id: 'a'.repeat(32), type: 'direct' as const }
    const message = await bot.getMessage(chat, 'm2')
    expect(calls[0]!.path).toBe('/api/v3/user-chat/view')
    expect(calls[0]!.query.get('msg_id')).toBe('m2')
    expect(message.chat).toEqual(chat)
  })

  it('reports a missing message as not-found', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v3/message/view': () => envelope(null),
      }),
    )
    await expect(
      bot.getMessage({ id: 'channel-1', type: 'group' }, 'm3'),
    ).rejects.toMatchObject({
      kind: 'not-found',
      published: 'no',
    })
  })
})
