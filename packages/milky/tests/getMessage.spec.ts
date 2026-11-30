import type { Context } from '@deepseek-ai/cordis'
import { h, toText } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { friendMessage, groupMessage, seg } from './fixtures.ts'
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

const groupChat = { id: 'group:123456', type: 'group' } as const

describe('getMessage', () => {
  it('reads one message and keeps the requested chat', async () => {
    const { bot } = await mounted()
    const calls: unknown[] = []
    bot.internal.getMessage = async (scene, peerId, messageSeq) => {
      calls.push({ scene, peerId, messageSeq })
      return { message: groupMessage([seg.text('stored')]) }
    }
    const message = await bot.getMessage(groupChat, 'g:123456:7788')
    expect(calls).toEqual([
      { scene: 'group', peerId: 123456, messageSeq: 7788 },
    ])
    expect(message.id).toBe('g:123456:7788')
    expect(message.chat.id).toBe('group:123456')
    expect(toText(message.content)).toBe('stored')
  })

  it('refuses a file part id and an id of another chat', async () => {
    const { bot } = await mounted()
    await expect(
      bot.getMessage(groupChat, 'g:123456:file:file-1'),
    ).rejects.toMatchObject({ kind: 'invalid' })
    await expect(bot.getMessage(groupChat, 'f:20002:12')).rejects.toMatchObject(
      { kind: 'invalid' },
    )
  })

  it('expands a merged forward into one line per entry and never recurses', async () => {
    const { bot } = await mounted()
    bot.internal.getMessage = async () => ({
      message: groupMessage([seg.forward('fwd-1'), seg.text(' after')]),
    })
    const calls: string[] = []
    bot.internal.getForwardedMessages = async (forwardId) => {
      calls.push(forwardId)
      return {
        messages: [
          {
            message_seq: 1,
            sender_name: 'Carol',
            avatar_url: '',
            time: 1,
            segments: [seg.text('hello '), seg.image('res-1')],
          },
          {
            message_seq: 2,
            sender_name: 'Dave',
            avatar_url: '',
            time: 2,
            segments: [seg.forward('nested-1'), seg.text('outer')],
          },
        ],
      }
    }
    const message = await bot.getMessage(groupChat, 'g:123456:7788')
    expect(calls).toEqual(['fwd-1'])
    const forward = message.content.children[0]!
    expect(forward.type).toBe('forward')
    expect(forward.children).toEqual([
      h('text', { content: 'Carol: hello [图片]' }),
      h('br'),
      h('text', { content: 'Dave: [合并转发 #nested-1]outer' }),
    ])
    expect(toText(message.content)).toContain('after')
  })

  it('refuses a message the endpoint answered for another chat', async () => {
    const { bot } = await mounted()
    bot.internal.getMessage = async () => ({
      message: friendMessage([seg.text('wrong')]),
    })
    await expect(
      bot.getMessage(groupChat, 'g:123456:7788'),
    ).rejects.toMatchObject({ kind: 'invalid' })
  })
})
