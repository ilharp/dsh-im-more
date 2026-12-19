import { createThreadChat } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { mountTelegram } from './mount.ts'

const target = { chat: { id: '1', type: 'direct' as const } }

describe('rendering', () => {
  it('renders text and inline formatting as HTML', async () => {
    const { ctx, bot } = await mountTelegram()
    const rendered = await bot.render(
      target,
      h('p', 'hello ', h('b', {}, 'bold')),
    )
    expect(rendered.mode).toBe('html')
    expect(rendered.payloads[0]).toMatchObject({
      kind: 'text',
      chatId: '1',
      parseMode: 'HTML',
      text: 'hello <b>bold</b>',
    })
    await ctx.fiber.dispose()
  })

  it('collects buttons into the last message', async () => {
    const { ctx, bot } = await mountTelegram()
    const rendered = await bot.render(target, [
      h('p', 'pick one'),
      h('button', { type: 'action', id: 'go' }, 'Go'),
      h('button', { type: 'link', href: 'https://example.com' }, 'Open'),
    ])
    expect(rendered.payloads).toHaveLength(1)
    expect(rendered.payloads[0]).toMatchObject({
      kind: 'text',
      text: 'pick one',
      buttons: [
        [
          { text: 'Go', callback_data: 'go' },
          { text: 'Open', url: 'https://example.com' },
        ],
      ],
    })
    await ctx.fiber.dispose()
  })

  it('attaches buttons to the last part of a split text message', async () => {
    const { ctx, bot } = await mountTelegram()
    const rendered = await bot.render(target, [
      h('p', 'x'.repeat(5_000)),
      h('button', { type: 'action', id: 'go' }, 'Go'),
    ])
    expect(rendered.payloads).toHaveLength(2)
    expect(rendered.payloads[0]).not.toHaveProperty('buttons')
    expect(rendered.payloads[1]).toMatchObject({
      kind: 'text',
      buttons: [[{ text: 'Go', callback_data: 'go' }]],
    })
    await ctx.fiber.dispose()
  })

  it('turns consecutive media into an album and keeps a text caption', async () => {
    const { ctx, bot } = await mountTelegram()
    const rendered = await bot.render(target, [
      h('p', 'two pictures'),
      h('img', { src: 'https://example.com/a.png' }),
      h('img', { src: 'https://example.com/b.png' }),
    ])
    expect(rendered.payloads).toHaveLength(1)
    const payload = rendered.payloads[0] as {
      kind: string
      caption?: string
      media?: { kind: string; key: string }[]
    }
    expect(payload.kind).toBe('album')
    expect(payload.caption).toBe('two pictures')
    expect(payload.media).toHaveLength(2)
    expect(
      payload.media?.every((item) => item.key.startsWith('dryrun:image:')),
    ).toBe(true)
    await ctx.fiber.dispose()
  })

  it('keeps the plain mode free of markup', async () => {
    const { ctx, bot } = await mountTelegram()
    const rendered = await bot.render(
      target,
      h('p', 'hello ', h('b', {}, 'bold')),
      { strict: false },
    )
    expect(rendered.mode).toBe('html')
    const plain = await bot.modes.plain.serialize(
      {
        draft: { text: 'hello bold', media: [], buttons: [] },
        resolved: new Map(),
      },
      {
        bot,
        target,
        mode: 'plain',
        index: 0,
        count: 1,
        options: {},
      },
    )
    expect(plain).toMatchObject({ kind: 'text', text: 'hello bold' })
    expect(plain.parseMode).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('answers the quoted message from the first part only', async () => {
    const { ctx, bot } = await mountTelegram()
    const rendered = await bot.render(target, [
      h('quote', { id: '42' }),
      h('p', 'x'.repeat(5_000)),
    ])
    expect(rendered.payloads).toHaveLength(2)
    expect(rendered.payloads[0]).toMatchObject({ kind: 'text', replyTo: 42 })
    for (const part of rendered.payloads.slice(1))
      expect(part).not.toHaveProperty('replyTo')
    await ctx.fiber.dispose()
  })

  it('keeps the quote on a message that fits one part', async () => {
    const { ctx, bot } = await mountTelegram()
    const quoted = await bot.render(target, [
      h('quote', { id: '42' }),
      h('p', 'short'),
    ])
    expect(quoted.payloads).toMatchObject([
      { kind: 'text', text: 'short', replyTo: 42 },
    ])
    // A quote id is a platform message id; a non-numeric one names nothing on this platform.
    const unrelated = await bot.render(target, [
      h('quote', { id: 'quote-elsewhere' }),
      h('p', 'short'),
    ])
    expect(unrelated.payloads[0]).not.toHaveProperty('replyTo')
    await ctx.fiber.dispose()
  })

  it('addresses a group thread chat by its parent peer and topic id in both modes', async () => {
    for (const threadScope of ['chat', 'thread'] as const) {
      const { ctx, bot } = await mountTelegram({ threadScope })
      const chat = createThreadChat({ id: '-100', type: 'group' }, '9')
      const rendered = await bot.render({ chat }, [h('p', 'hi')])
      expect(rendered.payloads[0]).toMatchObject({
        kind: 'text',
        chatId: '-100',
        threadId: 9,
      })
      await ctx.fiber.dispose()
    }
  })

  it('rejects direct thread chats in chat mode and addresses them in thread mode', async () => {
    const chat = createThreadChat({ id: '5', type: 'direct' }, '55')
    const merged = await mountTelegram({ threadScope: 'chat' })
    await expect(merged.bot.render({ chat }, [h('p', 'hi')])).rejects.toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    await merged.ctx.fiber.dispose()

    const threaded = await mountTelegram({ threadScope: 'thread' })
    const rendered = await threaded.bot.render({ chat }, [h('p', 'hi')])
    expect(rendered.payloads[0]).toMatchObject({
      kind: 'text',
      chatId: '5',
      threadId: 55,
    })
    await threaded.ctx.fiber.dispose()
  })

  it('keeps non-thread targets free of message_thread_id', async () => {
    const { ctx, bot } = await mountTelegram()
    const rendered = await bot.render(target, [h('p', 'hi')])
    expect(rendered.payloads[0]).not.toHaveProperty('threadId')
    await ctx.fiber.dispose()
  })
})
