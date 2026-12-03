import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mountKook,
  answering,
  bodyOf,
  envelope,
  hookApi,
  refusal,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('deletePart', () => {
  it('deletes a channel message through /message/delete', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/message/delete': () => envelope({}),
      }),
    )
    await bot.delete({ id: 'm1', chat: { id: 'channel-1', type: 'group' } })
    expect(calls[0]!.path).toBe('/api/v3/message/delete')
    expect(bodyOf(calls[0]!)).toEqual({ msg_id: 'm1' })
  })

  it('deletes a direct message through /user-chat/delete-msg', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/user-chat/delete-msg': () => envelope({}),
      }),
    )
    await bot.delete({ id: 'm2', chat: { id: 'b'.repeat(32), type: 'direct' } })
    expect(calls[0]!.path).toBe('/api/v3/user-chat/delete-msg')
    expect(bodyOf(calls[0]!)).toEqual({ msg_id: 'm2' })
  })

  it('only warns when the platform refuses the deletion', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const warnings = vi.spyOn(ctx.logger, 'warn')
    hookApi(
      ctx,
      answering({
        '/api/v3/message/delete': () =>
          refusal(40000, 'message not found', { status: 404 }),
      }),
    )
    await expect(
      bot.delete({ id: 'm3', chat: { id: 'channel-1', type: 'group' } }),
    ).resolves.toBeUndefined()
    expect(warnings).toHaveBeenCalled()
  })
})
