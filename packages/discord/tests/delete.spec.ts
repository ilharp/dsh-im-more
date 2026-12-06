import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { failure, mountOnline } from './fixtures.ts'
import type { Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

describe('deleting messages', () => {
  it('deletes every published part', async () => {
    const mounted = track(await mountOnline())
    const result = await mounted.bot.send(
      { chat: { id: '200', type: 'group' } },
      h('p', 'delete me'),
    )
    await mounted.bot.delete(result.handle)
    const deletion = mounted.calls.find((call) => call.method === 'DELETE')
    expect(deletion?.path).toBe('/channels/200/messages/901')
  })

  it('only warns when the platform refuses the deletion', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.method === 'DELETE'
            ? failure(403, 50013, 'Missing Permissions')
            : undefined,
      }),
    )
    const warnings = vi.spyOn(mounted.ctx.logger, 'warn')
    const result = await mounted.bot.send(
      { chat: { id: '200', type: 'group' } },
      h('p', 'keep me'),
    )
    // `Bot.delete` never throws: an undeletable message is a logged no-op.
    await expect(mounted.bot.delete(result.handle)).resolves.toBeUndefined()
    expect(
      warnings.mock.calls.some((call) =>
        String(call[0]).includes('did not delete'),
      ),
    ).toBe(true)
  })
})
