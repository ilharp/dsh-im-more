import { toText } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { mountOneBot, recordActions } from './mount.ts'

/** A `get_msg` answer. */
function storedMessage(
  message: unknown,
  overrides: Record<string, unknown> = {},
) {
  return {
    message_id: 7,
    real_id: 8,
    time: 1_700_000_000,
    message_type: 'group',
    group_id: 200,
    sender: { user_id: 300, nickname: 'Ann' },
    message,
    ...overrides,
  }
}

describe('reading one stored message', () => {
  it('decodes a get_msg answer into an inbound message', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot, () =>
      storedMessage([{ type: 'text', data: { text: 'stored' } }]),
    )
    const message = await bot.getMessage(
      { id: 'group:200', type: 'group' },
      '7',
    )
    expect(calls[0]).toEqual({ action: 'get_msg', params: { message_id: 7 } })
    expect(message.id).toBe('7')
    expect(message.aliases).toEqual(['8'])
    expect(toText(message.content)).toBe('stored')
    await ctx.fiber.dispose()
  })

  it('keeps the requested chat id, which the answer does not carry', async () => {
    const { ctx, bot } = await mountOneBot()
    recordActions(bot, () =>
      storedMessage([{ type: 'text', data: { text: 'stored' } }], {
        message_type: undefined,
        group_id: undefined,
      }),
    )
    const chat = { id: 'private:300', type: 'direct' as const }
    const message = await bot.getMessage(chat, '7')
    expect(message.chat).toEqual(chat)
    await ctx.fiber.dispose()
  })

  it('expands a merged forward into phrasing content', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot, (action) =>
      action === 'get_forward_msg'
        ? {
            messages: [
              {
                type: 'node',
                data: {
                  nickname: 'Bob',
                  content: [{ type: 'text', data: { text: 'inside' } }],
                },
              },
            ],
          }
        : storedMessage([{ type: 'forward', data: { id: 'f1' } }]),
    )
    const message = await bot.getMessage(
      { id: 'group:200', type: 'group' },
      '7',
    )
    expect(calls.map((call) => call.action)).toEqual([
      'get_msg',
      'get_forward_msg',
    ])
    expect(calls[1]?.params).toEqual({ message_id: 'f1' })
    expect(toText(message.content)).toBe('Bob: inside\n')
    const forward = message.content.children[0]
    expect(forward?.type).toBe('forward')
    expect(forward?.children.map((child) => child.type)).toEqual([
      'b',
      'text',
      'text',
      'br',
    ])
    await ctx.fiber.dispose()
  })

  it('reads a forward answer that names its nodes "message"', async () => {
    const { ctx, bot } = await mountOneBot()
    recordActions(bot, (action) =>
      action === 'get_forward_msg'
        ? {
            message: [
              {
                type: 'node',
                data: {
                  name: 'Cara',
                  content: 'hello from a node',
                },
              },
            ],
          }
        : storedMessage([{ type: 'forward', data: { id: 'f1' } }]),
    )
    const message = await bot.getMessage(
      { id: 'group:200', type: 'group' },
      '7',
    )
    expect(toText(message.content)).toBe('Cara: hello from a node\n')
    await ctx.fiber.dispose()
  })

  it('recalls one published message', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.deletePart({ id: '7', kind: 'message', time: 0 })
    expect(calls[0]).toEqual({
      action: 'delete_msg',
      params: { message_id: 7 },
    })
    await ctx.fiber.dispose()
  })

  it('adds and removes one reaction', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    const message = {
      id: '7',
      chat: { id: 'group:200', type: 'group' as const },
    }
    await bot.createReaction(message, '128516')
    await bot.deleteReaction(message, '128516')
    expect(calls.map((call) => call.params)).toEqual([
      { message_id: 7, emoji_id: 128516, set: true },
      { message_id: 7, emoji_id: 128516, set: false },
    ])
    await ctx.fiber.dispose()
  })
})
