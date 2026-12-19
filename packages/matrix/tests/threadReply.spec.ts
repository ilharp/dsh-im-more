import type { Context } from '@deepseek-ai/cordis'
import { createThreadChat, h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { Fragment } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import { GROUP_TARGET, mountMatrix, ROOM_ID, textEvent } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Render one body through the html mode with an explicit target. */
async function render(target: Target, content: Fragment) {
  const { ctx, bot } = await mountMatrix()
  contexts.push(ctx)
  return await renderContent(bot, content, { target, mode: bot.modes.html })
}

describe('threads and replies', () => {
  it('decodes an m.thread relation into a thread chat', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const session = await bot.decode(
      textEvent('in thread', {
        'm.relates_to': { rel_type: 'm.thread', event_id: '$root' },
      }),
    )
    expect(session!.message!.chat).toEqual({
      id: `${ROOM_ID}#$root`,
      type: 'thread',
      parent: { id: ROOM_ID, type: 'group' },
      rootMessageId: '$root',
    })
    expect(
      (session!.message!.referrer as { threadRoot?: string }).threadRoot,
    ).toBe('$root')
  })

  it('decodes m.in_reply_to as the quote id and strips the plain fallback', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const session = await bot.decode(
      textEvent('> <@alice:matrix.test> old text\n> second line\n\nanswer', {
        'm.relates_to': { 'm.in_reply_to': { event_id: '$q' } },
      }),
    )
    expect(session!.message!.quote).toEqual({ id: '$q' })
    expect(session!.message!.content.children[0]).toMatchObject({
      attrs: { content: 'answer' },
    })
  })

  it('keeps a thread and a quote together', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const session = await bot.decode(
      textEvent('answer', {
        'm.relates_to': {
          rel_type: 'm.thread',
          event_id: '$root',
          'm.in_reply_to': { event_id: '$q' },
        },
      }),
    )
    expect(session!.message!.chat.type).toBe('thread')
    expect(session!.message!.chat.rootMessageId).toBe('$root')
    expect(session!.message!.quote?.id).toBe('$q')
  })

  it('drops the mx-reply fallback block of a formatted body', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const session = await bot.decode(
      textEvent('fallback', {
        format: 'org.matrix.custom.html',
        formatted_body:
          '<mx-reply><blockquote><p>quoted text</p></blockquote></mx-reply><p>answer</p>',
      }),
    )
    expect(session!.message!.content.children).toHaveLength(1)
    expect(session!.message!.content.children[0]).toMatchObject({ type: 'p' })
  })

  it('writes m.in_reply_to for an outbound quote', async () => {
    const rendered = await render({ chat: GROUP_TARGET.chat }, [
      h('quote', { id: '$q' }),
      h('p', 'answer'),
    ])
    expect(rendered.payloads[0]).toMatchObject({
      relates: { 'm.in_reply_to': { event_id: '$q' } },
    })
  })

  it('writes an m.thread relation with the falling-back reply', async () => {
    const rendered = await render(
      {
        chat: createThreadChat(GROUP_TARGET.chat, '$root'),
        referrer: {
          roomId: ROOM_ID,
          eventId: '$trigger',
          sender: '@alice:matrix.test',
        },
      },
      h('p', 'thread answer'),
    )
    expect(rendered.payloads[0]).toMatchObject({
      roomId: ROOM_ID,
      relates: {
        rel_type: 'm.thread',
        event_id: '$root',
        is_falling_back: true,
        'm.in_reply_to': { event_id: '$trigger' },
      },
    })
  })

  it('omits m.relates_to when there is neither a quote nor a thread target', async () => {
    const rendered = await render(
      {
        chat: GROUP_TARGET.chat,
        referrer: {
          roomId: ROOM_ID,
          eventId: '$trigger',
          sender: '@alice:matrix.test',
          threadRoot: '$root',
        },
      },
      h('p', 'plain answer'),
    )
    expect(
      (rendered.payloads[0] as { relates?: unknown }).relates,
    ).toBeUndefined()
  })
})
