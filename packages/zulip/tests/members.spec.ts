import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { members } from '../src/adapter.ts'
import { answering, hookApi, jsonAnswer, mountZulip, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount and answer GET /users with the given rows. */
async function mountMembers(rows: unknown[]) {
  const mounted = await mountZulip()
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({
      '/api/v1/users': () => jsonAnswer({ result: 'success', members: rows }),
    }),
  )
  return { ...mounted, calls }
}

describe('members', () => {
  it('reads GET /users with client_gravatar', async () => {
    const { bot, calls } = await mountMembers([])
    await members(bot, TARGET.chat)
    expect(calls.length).toBe(1)
    expect(calls[0]!.path).toBe('/api/v1/users')
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      client_gravatar: 'true',
    })
  })

  it('drops deactivated users', async () => {
    const { bot } = await mountMembers([
      { user_id: 1, full_name: 'Active', is_active: true },
      { user_id: 2, full_name: 'Gone', is_active: false },
    ])
    const page = await members(bot, TARGET.chat)
    expect(page.data.map((user) => user.id)).toEqual(['1'])
  })

  it('maps owner, admin and member roles', async () => {
    const { bot } = await mountMembers([
      { user_id: 1, is_owner: true, is_admin: true },
      { user_id: 2, is_admin: true },
      { user_id: 3 },
    ])
    const page = await members(bot, TARGET.chat)
    expect(page.data.map((user) => user.role)).toEqual([
      'owner',
      'admin',
      'member',
    ])
  })

  it('has no next cursor because the platform list is not paged', async () => {
    const { bot } = await mountMembers([{ user_id: 1 }])
    expect((await members(bot, TARGET.chat, 'ignored', 1)).next).toBeUndefined()
  })

  it('returns user references with the fields the host reads', async () => {
    const { bot } = await mountMembers([
      { user_id: 7, full_name: 'Alice', is_bot: true },
      { user_id: 8, full_name: 'Bob' },
    ])
    expect((await members(bot, TARGET.chat)).data).toEqual([
      { id: '7', name: 'Alice', isBot: true, role: 'member' },
      { id: '8', name: 'Bob', role: 'member' },
    ])
  })
})
