import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { mountOneBot, recordActions } from './mount.ts'

describe('member lists', () => {
  it('maps get_group_member_list onto UserRef entries', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot, () => [
      { user_id: 300, nickname: 'Ann', card: 'Annie', role: 'owner' },
      { user_id: 301, nickname: 'Bob' },
    ])
    const page = await bot.members({ id: 'group:200', type: 'group' })
    expect(calls[0]).toEqual({
      action: 'get_group_member_list',
      params: { group_id: 200 },
    })
    expect(page).toEqual({
      data: [
        { id: '300', name: 'Annie', role: 'owner' },
        { id: '301', name: 'Bob' },
      ],
    })
    await ctx.fiber.dispose()
  })

  it('refuses a member list of a private chat', async () => {
    const { ctx, bot } = await mountOneBot()
    recordActions(bot)
    const error = await bot
      .members({ id: 'private:300', type: 'direct' })
      .catch((reason) => reason)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({ kind: 'invalid' })
    await ctx.fiber.dispose()
  })
})
