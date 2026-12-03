import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { answering, envelope, hookApi, mountKook } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const group = { id: 'channel-1', type: 'group' as const }
const direct = { id: 'a'.repeat(32), type: 'direct' as const }

/** One guild member row. */
function member(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    username: 'ann',
    nickname: 'Annie',
    bot: false,
    roles: [],
    ...overrides,
  }
}

/** One `guild/user-list` answer. */
function userList(items: unknown[], page = 1, pageTotal = 1) {
  return envelope({
    items,
    meta: { page, page_total: pageTotal, page_size: 50, total: items.length },
    sort: {},
  })
}

describe('members', () => {
  it('pages a guild through /channel/view and /guild/user-list', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/channel/view': () =>
          envelope({ id: 'channel-1', guild_id: 'guild-1' }),
        '/api/v3/guild/user-list': () =>
          userList(
            [
              member(),
              member({ id: 'u2', username: 'bob', nickname: '', bot: true }),
            ],
            1,
            2,
          ),
      }),
    )
    const page = await bot.members(group)
    expect(calls.map((call) => call.path)).toEqual([
      '/api/v3/channel/view',
      '/api/v3/guild/user-list',
    ])
    expect(calls[0]!.query.get('target_id')).toBe('channel-1')
    expect(calls[1]!.query.get('guild_id')).toBe('guild-1')
    expect(calls[1]!.query.get('page')).toBe('1')
    expect(calls[1]!.query.get('page_size')).toBe('50')
    expect(page).toMatchObject({
      data: [
        { id: 'u1', name: 'Annie' },
        { id: 'u2', name: 'bob', isBot: true },
      ],
      next: '2',
    })
  })

  it('follows a cursor and caps the page size at fifty', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/channel/view': () =>
          envelope({ id: 'channel-1', guild_id: 'guild-1' }),
        '/api/v3/guild/user-list': () => userList([member()], 2, 2),
      }),
    )
    const page = await bot.members(group, '2', 100)
    expect(calls[1]!.query.get('page')).toBe('2')
    expect(calls[1]!.query.get('page_size')).toBe('50')
    expect(page.next).toBeUndefined()
  })

  it('lists the single member of a direct chat', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    const calls = hookApi(
      ctx,
      answering({
        '/api/v3/user-chat/view': () =>
          envelope({
            code: 'a'.repeat(32),
            target_info: {
              id: 'u9',
              username: 'zoe',
              nickname: 'Zoe',
              bot: false,
            },
          }),
      }),
    )
    const page = await bot.members(direct)
    expect(calls[0]!.query.get('chat_code')).toBe('a'.repeat(32))
    expect(page).toEqual({ data: [{ id: 'u9', name: 'Zoe' }] })
  })

  it('names a member whose guild nickname is empty by the username', async () => {
    const { ctx, bot } = await mountKook()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v3/channel/view': () =>
          envelope({ id: 'channel-1', guild_id: 'guild-1' }),
        '/api/v3/guild/user-list': () =>
          userList([member({ username: 'carol', nickname: '' })], 1, 1),
      }),
    )
    const page = await bot.members(group, undefined, 1)
    expect(page.data[0]).toEqual({ id: 'u1', name: 'carol' })
  })
})
