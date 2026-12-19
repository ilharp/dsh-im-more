import { toText } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { decodeMessage, decodeUpdate } from '../src/decode.ts'
import { mountTelegram } from './mount.ts'

describe('inbound decoding', () => {
  it('turns entities into elements and detects a self mention', async () => {
    const { ctx, bot } = await mountTelegram()
    bot.selfId = '42'
    bot.username = 'dsh_bot'
    const message = decodeMessage(bot, [
      {
        message_id: 10,
        date: 1_700_000_000,
        chat: { id: -100, type: 'supergroup', title: 'Chat' },
        from: { id: 7, is_bot: false, first_name: 'Ann' },
        text: 'hi @dsh_bot bold',
        entities: [
          {
            type: 'text_mention',
            offset: 3,
            length: 8,
            user: {
              id: 42,
              is_bot: true,
              first_name: 'Dsh',
              username: 'dsh_bot',
            },
          },
          { type: 'bold', offset: 12, length: 4 },
        ],
      },
    ])
    expect(message.chat).toEqual({ id: '-100', type: 'group', name: 'Chat' })
    expect(message.sender).toMatchObject({ id: '7', name: 'Ann' })
    expect(message.mentions.self).toBe(true)
    expect(message.content.type).toBe('message')
    expect(toText(message.content)).toContain('bold')
    const tags: string[] = []
    const visit = (node: unknown): void => {
      if (typeof node === 'string') return
      const element = node as { type: string; children: unknown[] }
      tags.push(element.type)
      for (const child of element.children ?? []) visit(child)
    }
    visit(message.content)
    expect(tags).toContain('at')
    expect(tags).toContain('b')
    await ctx.fiber.dispose()
  })

  it('decodes media, quotes and forum topics', async () => {
    const { ctx, bot } = await mountTelegram()
    bot.selfId = '42'
    const message = decodeMessage(bot, [
      {
        message_id: 11,
        message_thread_id: 9,
        is_topic_message: true,
        date: 1_700_000_001,
        chat: { id: -100, type: 'supergroup', title: 'Chat', is_forum: true },
        from: { id: 7, is_bot: false, first_name: 'Ann' },
        caption: 'screenshot',
        photo: [
          { file_id: 'small', file_unique_id: 'u1', width: 10, height: 10 },
          { file_id: 'large', file_unique_id: 'u2', width: 100, height: 100 },
        ],
        reply_to_message: {
          message_id: 3,
          date: 1,
          chat: { id: -100, type: 'supergroup' },
        },
      },
    ])
    expect(message.chat).toEqual({
      id: '-100#9',
      type: 'thread',
      parent: { id: '-100', type: 'group', name: 'Chat' },
      rootMessageId: '9',
    })
    expect(message).not.toHaveProperty('thread')
    expect(message.quote).toEqual({ id: '3' })
    expect(toText(message.content)).toContain('screenshot')
    const img = message.content.children.find(
      (child) => typeof child !== 'string' && child.type === 'img',
    )
    expect(img).toBeDefined()
    if (img !== undefined && typeof img !== 'string') {
      expect(img.attrs.src).toBe(bot.getInternalUrl('/files/large'))
    }
    await ctx.fiber.dispose()
  })

  it('decodes a callback query into a button session', async () => {
    const { ctx, bot } = await mountTelegram()
    bot.selfId = '42'
    const session = decodeUpdate(bot, {
      update_id: 1,
      callback_query: {
        id: 'cb',
        from: { id: 7, is_bot: false, first_name: 'Ann' },
        chat_instance: 'x',
        data: 'ok',
        message: {
          message_id: 12,
          date: 1_700_000_002,
          chat: { id: 5, type: 'private', first_name: 'Ann' },
        },
      },
    })
    expect(session?.type).toBe('interaction/button')
    expect(session?.button?.id).toBe('ok')
    expect(session?.button?.chat).toEqual({
      id: '5',
      type: 'direct',
      name: 'Ann',
    })
    await ctx.fiber.dispose()
  })

  it('keeps forum topics as thread chats in chat mode', async () => {
    const { ctx, bot } = await mountTelegram({ threadScope: 'chat' })
    const message = decodeMessage(bot, [
      {
        message_id: 13,
        message_thread_id: 9,
        is_topic_message: true,
        date: 1_700_000_003,
        chat: { id: -100, type: 'supergroup', title: 'Chat', is_forum: true },
        from: { id: 7, is_bot: false, first_name: 'Ann' },
        text: 'topic message',
      },
    ])
    expect(message.chat).toEqual({
      id: '-100#9',
      type: 'thread',
      parent: { id: '-100', type: 'group', name: 'Chat' },
      rootMessageId: '9',
    })
    await ctx.fiber.dispose()
  })

  it('splits private-chat topics only in thread mode', async () => {
    const thread = await mountTelegram({ threadScope: 'thread' })
    const threaded = decodeMessage(thread.bot, [
      {
        message_id: 14,
        message_thread_id: 55,
        is_topic_message: true,
        date: 1_700_000_004,
        chat: { id: 5, type: 'private', first_name: 'Ann' },
        from: { id: 5, is_bot: false, first_name: 'Ann' },
        text: 'private topic',
      },
    ])
    expect(threaded.chat).toEqual({
      id: '5#55',
      type: 'thread',
      parent: { id: '5', type: 'direct', name: 'Ann' },
      rootMessageId: '55',
    })
    await thread.ctx.fiber.dispose()

    const chat = await mountTelegram({ threadScope: 'chat' })
    const merged = decodeMessage(chat.bot, [
      {
        message_id: 15,
        message_thread_id: 55,
        is_topic_message: true,
        date: 1_700_000_005,
        chat: { id: 5, type: 'private', first_name: 'Ann' },
        from: { id: 5, is_bot: false, first_name: 'Ann' },
        text: 'private topic',
      },
    ])
    expect(merged.chat).toEqual({ id: '5', type: 'direct', name: 'Ann' })
    await chat.ctx.fiber.dispose()
  })
})
