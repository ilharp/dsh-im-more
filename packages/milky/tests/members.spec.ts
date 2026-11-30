import type { Context } from '@deepseek-ai/cordis'
import type { ChatRef } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { member } from './fixtures.ts'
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

const groupChat: ChatRef = { id: 'group:123456', type: 'group' }
const directChat: ChatRef = { id: 'private:20002', type: 'direct' }

describe('group members', () => {
  it('pages the full member list with an index cursor', async () => {
    const { bot } = await mounted()
    bot.internal.getGroupMemberList = async () => ({
      members: [
        member({ user_id: 1, nickname: 'One', card: '', role: 'owner' }),
        member({
          user_id: 2,
          nickname: 'Two',
          card: 'Two (card)',
          role: 'admin',
        }),
        member({ user_id: 3, nickname: 'Three', card: '', role: 'member' }),
      ],
    })
    const first = await bot.members(groupChat, undefined, 2)
    expect(first.data).toEqual([
      { id: '1', name: 'One', role: 'owner' },
      { id: '2', name: 'Two (card)', role: 'admin' },
    ])
    expect(first.next).toBe('2')
    const second = await bot.members(groupChat, '2', 2)
    expect(second.data).toEqual([{ id: '3', name: 'Three', role: 'member' }])
    expect(second.next).toBeUndefined()
  })

  it('passes the platform failure through', async () => {
    const { bot } = await mounted()
    const failure = new Error('group not found')
    bot.internal.getGroupMemberList = async () => {
      throw failure
    }
    await expect(bot.members(groupChat)).rejects.toBe(failure)
  })
})

describe('direct members', () => {
  it('lists the counterpart as the only member of a private chat', async () => {
    const { bot } = await mounted()
    const calls: number[] = []
    bot.internal.getUserProfile = async (userId) => {
      calls.push(userId)
      return {
        nickname: 'Bob',
        qid: 'bob',
        age: 20,
        sex: 'male',
        remark: '',
        bio: '',
        level: 1,
        country: '',
        city: '',
        school: '',
      }
    }
    const page = await bot.members(directChat)
    expect(calls).toEqual([20002])
    expect(page).toEqual({ data: [{ id: '20002', name: 'Bob' }] })
    expect(await bot.members(directChat, '1')).toEqual({ data: [] })
  })
})
