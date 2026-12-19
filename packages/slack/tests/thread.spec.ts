/** Thread-chat addressing of the Slack adapter: target validation and `threadChat`. */
import {
  createThreadChat,
  PlatformError,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { ChatRef } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { chatIdOf, threadTsOfTarget } from '../src/thread.ts'
import { mountSlack } from './mount.ts'

const channel: ChatRef = { id: 'C1', type: 'group' }
const root = '1750000000.000001'

describe('slack thread target parsing', () => {
  it('returns no thread outside a thread chat', () => {
    expect(threadTsOfTarget('thread', { chat: channel })).toBeUndefined()
    expect(threadTsOfTarget('chat', { chat: channel })).toBeUndefined()
    expect(chatIdOf(channel)).toBe('C1')
  })

  it('addresses a thread chat by its parent and root timestamp', () => {
    const chat = createThreadChat(channel, root)
    expect(threadTsOfTarget('thread', { chat })).toBe(root)
    expect(chatIdOf(chat)).toBe('C1')
  })

  it('rejects a thread chat in chat mode and malformed or nested thread chats', () => {
    const chat = createThreadChat(channel, root)
    const errors: unknown[] = []
    for (const call of [
      () => threadTsOfTarget('chat', { chat }),
      () =>
        threadTsOfTarget('thread', {
          chat: { id: 'x#1', type: 'thread', rootMessageId: '1' },
        }),
      () =>
        threadTsOfTarget('thread', {
          chat: {
            id: 'x#1#2',
            type: 'thread',
            parent: createThreadChat(channel, '1'),
            rootMessageId: '2',
          },
        }),
    ]) {
      try {
        call()
      } catch (error) {
        errors.push(error)
      }
    }
    expect(errors).toHaveLength(3)
    for (const error of errors) {
      expect(error).toBeInstanceOf(PlatformError)
      expect(error).toMatchObject({ kind: 'invalid', published: 'no' })
    }
  })
})

describe('slack threadChat', () => {
  it('derives a thread chat only in thread mode', async () => {
    const thread = await mountSlack()
    expect(thread.bot.threadChat(channel, root)).toEqual({
      id: `C1#${root}`,
      type: 'thread',
      parent: channel,
      rootMessageId: root,
    })
    expect(thread.bot.threadChat(channel, root, 'Bug')).toEqual({
      id: `C1#${root}`,
      type: 'thread',
      name: 'Bug',
      parent: channel,
      rootMessageId: root,
    })
    await thread.ctx.fiber.dispose()

    const chat = await mountSlack({ threadScope: 'chat' })
    expect(chat.bot.threadChat(channel, root)).toBeUndefined()
    await chat.ctx.fiber.dispose()
  })

  it('refuses thread parents and empty ids', async () => {
    const { ctx, bot } = await mountSlack()
    expect(bot.threadChat(createThreadChat(channel, root), '2')).toBeUndefined()
    expect(bot.threadChat(channel, '')).toBeUndefined()
    expect(bot.threadChat({ id: '', type: 'group' }, root)).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
