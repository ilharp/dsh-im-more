import type { Context } from '@deepseek-ai/cordis'
import type { ChatRef } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { failure, json, mountOnline } from './fixtures.ts'
import type { Call, Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

function group(): ChatRef {
  return { id: '200', type: 'group' }
}

/** The member-list calls the adapter made. */
function memberCalls(calls: readonly Call[]): Call[] {
  return calls.filter((call) => call.path === '/guilds/300/members')
}

describe('member lists', () => {
  it('pages through a guild member list with the cursor of the previous page', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) => {
          if (call.path !== '/guilds/300/members') return undefined
          const after = call.query.get('after')
          return json(
            after === '10003'
              ? [
                  {
                    user: {
                      id: '10004',
                      username: 'carol',
                      discriminator: '0',
                    },
                    roles: [],
                  },
                ]
              : [
                  {
                    user: {
                      id: '10002',
                      username: 'alice',
                      discriminator: '0',
                    },
                    nick: 'Alice',
                    roles: [],
                  },
                  {
                    user: { id: '10003', username: 'bob', discriminator: '0' },
                    roles: [],
                  },
                ],
          )
        },
      }),
    )
    const first = await mounted.bot.members(group(), undefined, 2)
    expect(first.data).toEqual([
      { id: '10002', name: 'Alice', isBot: false },
      { id: '10003', name: 'bob', isBot: false },
    ])
    // A full page points at its last member as the cursor of the next one.
    expect(first.next).toBe('10003')
    const second = await mounted.bot.members(group(), first.next, 2)
    expect(second.data).toEqual([{ id: '10004', name: 'carol', isBot: false }])
    expect(second.next).toBeUndefined()
    expect(
      memberCalls(mounted.calls).map((call) => call.query.get('after')),
    ).toEqual([null, '10003'])
  })

  it('lists the single recipient of a direct message', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/channels/200'
            ? json({
                id: '200',
                type: 1,
                recipients: [
                  {
                    id: '10002',
                    username: 'alice',
                    global_name: 'Alice',
                    discriminator: '0',
                  },
                ],
              })
            : undefined,
      }),
    )
    const page = await mounted.bot.members({ id: '200', type: 'direct' })
    expect(page.data).toEqual([{ id: '10002', name: 'Alice', isBot: false }])
    expect(page.next).toBeUndefined()
    expect(memberCalls(mounted.calls)).toHaveLength(0)
  })

  it('reports a missing GUILD_MEMBERS permission as permission', async () => {
    const mounted = track(
      await mountOnline({
        answer: async (call) =>
          call.path === '/guilds/300/members'
            ? failure(403, 50001, 'Missing Access')
            : undefined,
      }),
    )
    const error = await mounted.bot
      .members(group())
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('permission')
    expect((error as { published?: string }).published).toBe('no')
  })

  it('caps the page size at the documented 1000 members', async () => {
    const mounted = track(await mountOnline())
    await mounted.bot.members(group(), undefined, 5_000)
    expect(memberCalls(mounted.calls)[0]!.query.get('limit')).toBe('1000')
  })
})
