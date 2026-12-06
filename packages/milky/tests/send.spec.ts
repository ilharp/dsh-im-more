import type { Context } from '@deepseek-ai/cordis'
import { h, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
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

const group: Target = { chat: { id: 'group:123456', type: 'group' } }

describe('sendPayload routing', () => {
  it('sends a group message and reports the composite message part', async () => {
    const { bot } = await mounted()
    const calls: unknown[] = []
    bot.internal.sendGroupMessage = async (groupId, message) => {
      calls.push({ groupId, message })
      return { message_seq: 7788, time: 1_700_000_000 }
    }
    const result = await bot.send(group, 'hello')
    expect(calls).toEqual([
      {
        groupId: 123456,
        message: [{ type: 'text', data: { text: 'hello' } }],
      },
    ])
    expect(result.handle.parts).toEqual([
      { id: 'g:123456:7788', kind: 'message', time: 1_700_000_000_000 },
    ])
  })

  it('sends private and temporary conversations through send_private_message', async () => {
    const { bot } = await mounted()
    const calls: number[] = []
    bot.internal.sendPrivateMessage = async (userId) => {
      calls.push(userId)
      return { message_seq: 12, time: 1_700_000_001 }
    }
    const privateResult = await bot.send(
      { chat: { id: 'private:20002', type: 'direct' } },
      'hi',
    )
    const temporaryResult = await bot.send(
      { chat: { id: 'temporary:30003', type: 'direct' } },
      'hi',
    )
    expect(calls).toEqual([20002, 30003])
    expect(privateResult.handle.parts[0]?.id).toBe('f:20002:12')
    expect(temporaryResult.handle.parts[0]?.id).toBe('t:30003:12')
  })
})

describe('sendPayload receipts', () => {
  it('treats a send answer without message_seq as a published-unknown failure', async () => {
    const { bot } = await mounted()
    bot.internal.sendGroupMessage = async () => ({}) as never
    await expect(bot.send(group, 'hello')).rejects.toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })
})

describe('sendPayload targets', () => {
  it('refuses an explicit thread', async () => {
    const { bot } = await mounted()
    let called = false
    bot.internal.sendGroupMessage = async () => {
      called = true
      return { message_seq: 1, time: 1 }
    }
    await expect(
      bot.send({ ...group, thread: 'topic-1' }, 'hello'),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    expect(called).toBe(false)
  })

  it('ignores a request to follow the thread', async () => {
    const { bot } = await mounted()
    bot.internal.sendGroupMessage = async () => ({ message_seq: 2, time: 1 })
    const result = await bot.send({ ...group, thread: true }, 'hello')
    expect(result.handle.parts[0]?.id).toBe('g:123456:2')
  })

  it('refuses a chat id this adapter did not write', async () => {
    const { bot } = await mounted()
    await expect(
      bot.send({ chat: { id: 'milky:test', type: 'group' } }, 'hello'),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })
})

describe('sendPayload quotes', () => {
  it('refuses to answer a message of another conversation', async () => {
    const { bot } = await mounted()
    await expect(
      bot.send(group, [h('quote', { id: 'f:20002:12' }), h('p', 'answer')]),
    ).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('reports the quoted sequence as the first segment', async () => {
    const { bot } = await mounted()
    const messages: unknown[] = []
    bot.internal.sendGroupMessage = async (_groupId, message) => {
      messages.push(message)
      return { message_seq: 90, time: 1 }
    }
    await bot.send(group, [
      h('quote', { id: 'g:123456:7000' }),
      h('p', 'answer'),
    ])
    expect(messages).toEqual([
      [
        { type: 'reply', data: { message_seq: 7000 } },
        { type: 'text', data: { text: 'answer' } },
      ],
    ])
  })

  it('carries a classified refusal unchanged', async () => {
    const { bot } = await mounted()
    bot.internal.sendGroupMessage = async () => {
      throw new PlatformError('permission', 'not allowed', { published: 'no' })
    }
    await expect(bot.send(group, 'hello')).rejects.toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })
})
