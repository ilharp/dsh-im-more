import { h } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { mountOneBot, recordActions } from './mount.ts'

/** A group target. */
const group = { chat: { id: 'group:200', type: 'group' as const } }
/** A direct target. */
const direct = { chat: { id: 'private:300', type: 'direct' as const } }

describe('outbound messages', () => {
  it('sends to a group with send_group_msg', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    const result = await bot.send(group, h('p', 'hello'))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.action).toBe('send_group_msg')
    expect(calls[0]?.params).toEqual({
      group_id: 200,
      message: [{ type: 'text', data: { text: 'hello' } }],
    })
    expect(result.handle.parts[0]).toMatchObject({ id: '42', kind: 'message' })
    await ctx.fiber.dispose()
  })

  it('sends to a private chat with send_private_msg', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(direct, 'hello')
    expect(calls[0]?.action).toBe('send_private_msg')
    expect(calls[0]?.params).toMatchObject({ user_id: 300 })
    await ctx.fiber.dispose()
  })

  it('renders user and all mentions as at segments', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(
      group,
      h(
        'p',
        h('at', { type: 'user', id: '300', name: 'Ann' }),
        h('at', { type: 'all' }),
      ),
    )
    expect(calls[0]?.params.message).toEqual([
      { type: 'at', data: { qq: '300', name: 'Ann' } },
      { type: 'at', data: { qq: 'all' } },
    ])
    await ctx.fiber.dispose()
  })

  it('renders a numeric emoji id as a face segment', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(group, h('p', h('emoji', { id: '14', name: 'smile' })))
    expect(calls[0]?.params.message).toEqual([
      { type: 'face', data: { id: '14' } },
    ])
    await ctx.fiber.dispose()
  })

  it('renders a non-numeric emoji as its name text', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(group, h('p', h('emoji', { id: 'e-party', name: 'party' })))
    expect(calls[0]?.params.message).toEqual([
      { type: 'text', data: { text: 'party' } },
    ])
    await ctx.fiber.dispose()
  })

  it('renders a channel reference as its id text', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(
      group,
      h('p', h('channel', { id: 'c-general', name: 'general' })),
    )
    expect(calls[0]?.params.message).toEqual([
      { type: 'text', data: { text: 'c-general' } },
    ])
    await ctx.fiber.dispose()
  })

  it('appends the URL of a link, as the upstream adapter does', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(
      group,
      h('p', h('a', { href: 'https://example.com' }, 'docs')),
    )
    expect(calls[0]?.params.message).toEqual([
      { type: 'text', data: { text: 'docs（https://example.com）' } },
    ])
    await ctx.fiber.dispose()
  })

  it('sends an inline image as base64 with cache disabled', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(group, h('img', { src: 'data:image/png;base64,QUJD' }))
    expect(calls[0]?.params.message).toEqual([
      { type: 'image', data: { file: 'base64://QUJD', cache: 0 } },
    ])
    await ctx.fiber.dispose()
  })

  it('sends audio as a record segment', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(group, h('audio', { src: 'https://example.com/a.opus' }))
    expect(calls[0]?.params.message).toEqual([
      {
        type: 'record',
        data: { file: 'https://example.com/a.opus', cache: 0 },
      },
    ])
    await ctx.fiber.dispose()
  })

  it('puts the quote on the first part only', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(group, [
      h('quote', { id: '99' }),
      h('p', 'first'),
      h('audio', { src: 'https://example.com/a.opus' }),
      h('p', 'second'),
    ])
    expect(calls).toHaveLength(2)
    expect(calls[0]?.params.message).toEqual([
      { type: 'reply', data: { id: '99' } },
      { type: 'text', data: { text: 'first' } },
    ])
    expect(calls[1]?.params.message).toEqual([
      {
        type: 'record',
        data: { file: 'https://example.com/a.opus', cache: 0 },
      },
      // The paragraph after the record opens a line, as the upstream encoder does.
      { type: 'text', data: { text: '\nsecond' } },
    ])
    await ctx.fiber.dispose()
  })

  it('reports an unknown outcome when the answer has no message id', async () => {
    const { ctx, bot } = await mountOneBot()
    recordActions(bot, () => ({}))
    const error = await bot.send(group, 'hello').catch((reason) => reason)
    expect(error).toMatchObject({ kind: 'invalid', published: 'unknown' })
    await ctx.fiber.dispose()
  })

  it('trims the ends of the message', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(group, h('p', '   padded   '))
    expect(calls[0]?.params.message).toEqual([
      { type: 'text', data: { text: 'padded' } },
    ])
    await ctx.fiber.dispose()
  })

  it('separates paragraphs with a single newline', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(group, [h('p', 'one'), h('p', 'two')])
    expect(calls[0]?.params.message).toEqual([
      { type: 'text', data: { text: 'one\ntwo' } },
    ])
    await ctx.fiber.dispose()
  })

  it('pads text around an inline image', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await bot.send(
      group,
      h('p', 'before', h('img', { src: 'https://example.com/i.png' }), 'after'),
    )
    expect(calls[0]?.params.message).toEqual([
      { type: 'text', data: { text: 'before ' } },
      { type: 'image', data: { file: 'https://example.com/i.png', cache: 0 } },
      { type: 'text', data: { text: ' after' } },
    ])
    await ctx.fiber.dispose()
  })

  it('refuses a thread-chat target before any action', async () => {
    const { ctx, bot } = await mountOneBot()
    const calls = recordActions(bot)
    await expect(
      bot.send({ chat: { id: 'group:200', type: 'thread' } }, 'hello'),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
    expect(calls).toHaveLength(0)
    expect(bot.threadChat).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
