/** Thread-chat addressing of the Matrix adapter: target validation, `threadChat` and chat-mode decoding. */
import {
  createThreadChat,
  PlatformError,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { ChatRef } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { chatIdOf, threadRootOfTarget } from '../src/thread.ts'
import { GROUP_TARGET, mountMatrix, ROOM_ID, textEvent } from './mount.ts'

const room: ChatRef = GROUP_TARGET.chat
const root = '$root'

describe('matrix thread target parsing', () => {
  it('returns no thread outside a thread chat', () => {
    expect(threadRootOfTarget('thread', { chat: room })).toBeUndefined()
    expect(threadRootOfTarget('chat', { chat: room })).toBeUndefined()
    expect(chatIdOf(room)).toBe(ROOM_ID)
  })

  it('addresses a thread chat by its parent room and root event id', () => {
    const chat = createThreadChat(room, root)
    expect(threadRootOfTarget('thread', { chat })).toBe(root)
    expect(chatIdOf(chat)).toBe(ROOM_ID)
  })

  it('rejects a thread chat in chat mode and malformed or nested thread chats', () => {
    const chat = createThreadChat(room, root)
    const errors: unknown[] = []
    for (const call of [
      () => threadRootOfTarget('chat', { chat }),
      () =>
        threadRootOfTarget('thread', {
          chat: { id: 'x#1', type: 'thread', rootMessageId: '1' },
        }),
      () =>
        threadRootOfTarget('thread', {
          chat: {
            id: 'x#1#2',
            type: 'thread',
            parent: createThreadChat(room, '1'),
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

describe('matrix threadChat and chat mode', () => {
  it('derives a thread chat only in thread mode', async () => {
    const thread = await mountMatrix()
    expect(thread.bot.threadChat(room, root)).toEqual({
      id: `${ROOM_ID}#${root}`,
      type: 'thread',
      parent: room,
      rootMessageId: root,
    })
    expect(thread.bot.threadChat(room, root, 'Bug')).toEqual({
      id: `${ROOM_ID}#${root}`,
      type: 'thread',
      name: 'Bug',
      parent: room,
      rootMessageId: root,
    })
    await thread.ctx.fiber.dispose()

    const chat = await mountMatrix({ threadScope: 'chat' })
    expect(chat.bot.threadChat(room, root)).toBeUndefined()
    await chat.ctx.fiber.dispose()
  })

  it('refuses thread parents and empty ids', async () => {
    const { ctx, bot } = await mountMatrix()
    expect(bot.threadChat(createThreadChat(room, root), '2')).toBeUndefined()
    expect(bot.threadChat(room, '')).toBeUndefined()
    expect(bot.threadChat({ id: '', type: 'group' }, root)).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('merges threaded events into the room in chat mode', async () => {
    const { ctx, bot } = await mountMatrix({ threadScope: 'chat' })
    const session = await bot.decode(
      textEvent('in thread', {
        'm.relates_to': { rel_type: 'm.thread', event_id: root },
      }),
    )
    expect(session!.message!.chat).toEqual({ id: ROOM_ID, type: 'group' })
    expect(session!.message!.quote).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
