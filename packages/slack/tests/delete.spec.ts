import type { MessageHandle } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import { classifySlackError, SlackApiError } from '../src/adapter.ts'
import { bodyOf, hookApi, jsonAnswer, mountSlack } from './mount.ts'

describe('message deletion', () => {
  it('deletes a part by channel and timestamp', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookApi(ctx, () => jsonAnswer({ ok: true, channel: 'C1' }))
    const handle: MessageHandle = bot.handleOf({
      id: '1750000000.000100',
      chat: { id: 'C1', type: 'group' },
    })
    await bot.deletePart(handle.parts[0]!, handle)
    expect(bodyOf(calls[0]!)).toEqual({
      channel: 'C1',
      ts: Number('1750000000.000100'),
    })
    await ctx.fiber.dispose()
  })

  it('classifies an already deleted message as not-found and unpublished', () => {
    const classified = classifySlackError(
      new SlackApiError('slack chat.delete failed: message_not_found', {
        method: 'chat.delete',
        status: 200,
        code: 'message_not_found',
      }),
    )
    expect(classified).toMatchObject({ kind: 'not-found', published: 'no' })
  })

  it('reports a refused recall without throwing', async () => {
    const { ctx, bot } = await mountSlack()
    hookApi(ctx, () => jsonAnswer({ ok: false, error: 'message_not_found' }))
    const warn = vi.spyOn(ctx.logger, 'warn')
    const handle = bot.handleOf({
      id: '1750000000.000100',
      chat: { id: 'C1', type: 'group' },
    })
    await expect(bot.delete(handle)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})
