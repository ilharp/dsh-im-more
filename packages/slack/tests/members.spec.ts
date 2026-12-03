import { describe, expect, it } from 'vitest'
import { hookApi, jsonAnswer, mountSlack } from './mount.ts'

/** Mount a bot whose member listing answers `members`. */
async function mountMembers(
  members: unknown[],
  metadata: Record<string, unknown> = {},
) {
  const mounted = await mountSlack()
  const calls = hookApi(mounted.ctx, () =>
    jsonAnswer({
      ok: true,
      members,
      response_metadata: metadata,
    }),
  )
  return { ...mounted, calls }
}

const chat = { id: 'C1', type: 'group' as const }

describe('workspace members', () => {
  it('passes the cursor and the page size through', async () => {
    const { ctx, bot, calls } = await mountMembers([], {
      next_cursor: 'next-page',
    })
    const page = await bot.members(chat, 'cursor-1', 50)
    expect(calls[0]!.query.get('cursor')).toBe('cursor-1')
    expect(calls[0]!.query.get('limit')).toBe('50')
    expect(page.next).toBe('next-page')
    await ctx.fiber.dispose()
  })

  it('reports no next page when the cursor is empty', async () => {
    const { ctx, bot } = await mountMembers([], { next_cursor: '' })
    const page = await bot.members(chat)
    expect(page.next).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('leaves out deactivated members', async () => {
    const { ctx, bot } = await mountMembers([
      {
        id: 'U1',
        name: 'alice',
        real_name: 'Alice',
        is_bot: false,
        deleted: false,
      },
      { id: 'U2', name: 'bob', deleted: true },
    ])
    const page = await bot.members(chat)
    expect(page.data).toEqual([{ id: 'U1', name: 'Alice', isBot: false }])
    await ctx.fiber.dispose()
  })

  it('names a member by real name, display name, then user name', async () => {
    const { ctx, bot } = await mountMembers([
      { id: 'U1', real_name: 'Alice A', name: 'alice', is_bot: false },
      {
        id: 'U2',
        real_name: '',
        name: 'bob',
        profile: { display_name: 'Bobby' },
      },
      { id: 'U3', name: 'carol', is_bot: true },
    ])
    const page = await bot.members(chat)
    expect(page.data).toEqual([
      { id: 'U1', name: 'Alice A', isBot: false },
      { id: 'U2', name: 'Bobby' },
      { id: 'U3', name: 'carol', isBot: true },
    ])
    await ctx.fiber.dispose()
  })
})
