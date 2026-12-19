/** Thread-chat addressing of the Telegram adapter: target validation and `threadChat`. */
import {
  createThreadChat,
  PlatformError,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { ChatRef } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { chatIdOf, parsePeerId, parseTopicId, threadIdOf } from '../src/thread.ts'
import { mountTelegram } from './mount.ts'

const group: ChatRef = { id: '-100', type: 'group' }
const direct: ChatRef = { id: '5', type: 'direct' }

/** Run `fn` and return its thrown value. */
function thrown(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('expected the call to throw')
}

describe('telegram thread target parsing', () => {
  it('parses peer and topic ids', () => {
    expect(parsePeerId('-100')).toBe(-100)
    expect(parsePeerId('5')).toBe(5)
    expect(parsePeerId('0')).toBeUndefined()
    expect(parsePeerId('group:abc')).toBeUndefined()
    expect(parsePeerId('-0')).toBeUndefined()
    expect(parseTopicId('9')).toBe(9)
    expect(parseTopicId('0')).toBeUndefined()
    expect(parseTopicId('09')).toBeUndefined()
    expect(parseTopicId('abc')).toBeUndefined()
  })

  it('returns no thread id outside a thread chat', () => {
    expect(threadIdOf('chat', { chat: group })).toBeUndefined()
    expect(threadIdOf('thread', { chat: direct })).toBeUndefined()
    expect(chatIdOf(group)).toBe('-100')
    expect(chatIdOf(direct)).toBe('5')
  })

  it('addresses group threads by their parent peer in both modes', () => {
    const chat = createThreadChat(group, '9')
    expect(threadIdOf('chat', { chat })).toBe(9)
    expect(threadIdOf('thread', { chat })).toBe(9)
    expect(chatIdOf(chat)).toBe('-100')
  })

  it('addresses direct threads only in thread mode', () => {
    const chat = createThreadChat(direct, '55')
    expect(threadIdOf('thread', { chat })).toBe(55)
    expect(chatIdOf(chat)).toBe('5')
    const error = thrown(() => threadIdOf('chat', { chat }))
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('rejects malformed, nested and unsupported thread targets before any request', () => {
    const malformed: ChatRef = { id: 'x#9', type: 'thread', rootMessageId: '9' }
    const nested = {
      id: 'x#9#10',
      type: 'thread',
      parent: createThreadChat(group, '9'),
      rootMessageId: '10',
    } as ChatRef
    const topicParent = createThreadChat({ id: '-100', type: 'topic' }, '9')
    for (const chat of [malformed, nested, topicParent]) {
      const error = thrown(() => threadIdOf('thread', { chat }))
      expect(error).toBeInstanceOf(PlatformError)
      expect(error).toMatchObject({ kind: 'invalid', published: 'no' })
    }
    const badPeer = createThreadChat({ id: 'group:abc', type: 'group' }, '9')
    const badRoot = createThreadChat(group, '0')
    expect(() => threadIdOf('thread', { chat: badPeer })).toThrow(/not a Telegram chat id/)
    expect(() => threadIdOf('thread', { chat: badRoot })).toThrow(/forum topic id/)
  })
})

describe('telegram threadChat', () => {
  it('derives group topics in both modes', async () => {
    for (const threadScope of ['chat', 'thread'] as const) {
      const { ctx, bot } = await mountTelegram({ threadScope })
      expect(bot.threadChat(group, '9')).toEqual({
        id: '-100#9',
        type: 'thread',
        parent: group,
        rootMessageId: '9',
      })
      expect(bot.threadChat(group, '9', 'General')).toEqual({
        id: '-100#9',
        type: 'thread',
        name: 'General',
        parent: group,
        rootMessageId: '9',
      })
      await ctx.fiber.dispose()
    }
  })

  it('derives direct topics only in thread mode', async () => {
    const thread = await mountTelegram({ threadScope: 'thread' })
    expect(thread.bot.threadChat(direct, '55')).toEqual({
      id: '5#55',
      type: 'thread',
      parent: direct,
      rootMessageId: '55',
    })
    await thread.ctx.fiber.dispose()

    const chat = await mountTelegram({ threadScope: 'chat' })
    expect(chat.bot.threadChat(direct, '55')).toBeUndefined()
    await chat.ctx.fiber.dispose()
  })

  it('refuses unsupported parents and malformed ids', async () => {
    const { ctx, bot } = await mountTelegram({ threadScope: 'thread' })
    expect(bot.threadChat({ id: '-100', type: 'topic' }, '9')).toBeUndefined()
    expect(bot.threadChat(createThreadChat(group, '9'), '10')).toBeUndefined()
    expect(bot.threadChat({ id: 'group:abc', type: 'group' }, '9')).toBeUndefined()
    expect(bot.threadChat(group, '')).toBeUndefined()
    expect(bot.threadChat(group, '0')).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
