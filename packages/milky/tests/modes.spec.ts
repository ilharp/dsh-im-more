import type { Context } from '@deepseek-ai/cordis'
import { h, ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { Fragment, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { MilkyDraft } from '../src/modes/text.ts'
import { mountMilky } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const target: Target = { chat: { id: 'group:123456', type: 'group' } }

async function mounted() {
  const mounted = await mountMilky()
  contexts.push(mounted.ctx)
  return mounted
}

async function render(content: Fragment) {
  const { bot } = await mounted()
  const rendered = await renderContent(bot, content, {
    target,
    mode: bot.modes.text,
  })
  return { bot, ...rendered }
}

/** The single segment list of a render that produced one message. */
function segments(rendered: { payloads: unknown[] }): unknown[] {
  expect(rendered.payloads).toHaveLength(1)
  const payload = rendered.payloads[0] as { kind: string; segments: unknown[] }
  expect(payload.kind).toBe('message')
  return payload.segments
}

describe('text mode content', () => {
  it('keeps hard breaks and gives each paragraph one trailing newline', async () => {
    const rendered = await render([
      h('p', 'first line', h('br'), 'second line'),
      h('p', 'third line'),
    ])
    expect(segments(rendered)).toEqual([
      { type: 'text', data: { text: 'first line\nsecond line\nthird line' } },
    ])
  })

  it('sends a numeric mention as a mention segment and a foreign id as text', async () => {
    const rendered = await render([
      h(
        'p',
        h('at', { type: 'user', id: '50005', name: 'Carol' }),
        ' and ',
        h('at', { type: 'user', id: 'u-x', name: 'X' }),
      ),
    ])
    expect(segments(rendered)).toEqual([
      { type: 'mention', data: { user_id: 50005 } },
      { type: 'text', data: { text: ' and @X' } },
    ])
  })

  it('sends @all as mention_all', async () => {
    const rendered = await render([
      h('p', h('at', { type: 'all' }), ' build is green'),
    ])
    expect(segments(rendered)).toEqual([
      { type: 'mention_all', data: {} },
      { type: 'text', data: { text: ' build is green' } },
    ])
  })
})

describe('text mode media', () => {
  it('keeps an inline image between the text runs of one message', async () => {
    const rendered = await render([
      h(
        'p',
        'before ',
        h('img', { src: 'https://example.com/i.png' }),
        ' after',
      ),
    ])
    expect(segments(rendered)).toEqual([
      { type: 'text', data: { text: 'before ' } },
      {
        type: 'image',
        data: { uri: 'https://example.com/i.png', sub_type: 'normal' },
      },
      { type: 'text', data: { text: ' after' } },
    ])
  })

  it('sends voice and video as their own segments', async () => {
    const rendered = await render([
      h('audio', { src: 'https://example.com/v.opus' }),
      h('video', { src: 'https://example.com/c.mp4' }),
    ])
    expect(segments(rendered)).toEqual([
      { type: 'record', data: { uri: 'https://example.com/v.opus' } },
      { type: 'video', data: { uri: 'https://example.com/c.mp4' } },
    ])
  })
})

describe('text mode degradation', () => {
  it('renders a link as its label with the target appended and reports the degradation', async () => {
    const rendered = await render([
      h('p', h('a', { href: 'https://example.com/docs' }, 'the docs')),
    ])
    expect(segments(rendered)).toEqual([
      { type: 'text', data: { text: 'the docs（https://example.com/docs）' } },
    ])
    expect(rendered.report.degraded.map((item) => item.tag)).toEqual(['a'])
  })

  it('renders bold as plain text and reports it', async () => {
    const rendered = await render([h('p', h('b', 'bold'))])
    expect(segments(rendered)).toEqual([
      { type: 'text', data: { text: 'bold' } },
    ])
    expect(rendered.report.degraded.map((item) => item.tag)).toEqual(['b'])
  })
})

describe('text mode files', () => {
  it('makes every file its own draft, in node order', async () => {
    const rendered = await render([
      h('p', 'before'),
      h('file', { src: 'https://example.com/f.pdf', name: 'f.pdf' }),
      h('p', 'after'),
    ])
    expect(rendered.payloads).toHaveLength(2)
    expect(rendered.payloads[0]).toEqual({
      kind: 'message',
      chatId: 'group:123456',
      segments: [{ type: 'text', data: { text: 'before\nafter' } }],
    })
    expect(rendered.payloads[1]).toEqual({
      kind: 'file',
      chatId: 'group:123456',
      uri: 'https://example.com/f.pdf',
      name: 'f.pdf',
    })
  })

  it('rejects an empty segment draft before any request', async () => {
    const { bot } = await mounted()
    const draft: MilkyDraft = { kind: 'message', segments: [] }
    expect(bot.modes.text.check?.(draft)).toEqual([
      {
        kind: 'size',
        key: 'limit.elements',
        limit: 1,
        actual: 0,
        message: 'milky: empty message',
      },
    ])
  })

  it('rejects a send whose content rendered no segment', async () => {
    const { bot } = await mounted()
    await expect(bot.send(target, '')).rejects.toMatchObject({
      kind: 'limit',
      published: 'no',
    })
  })

  it('accepts a file draft and the declared message-parts limit', async () => {
    const { bot } = await mounted()
    expect(bot.modes.text.limits).toEqual({ 'limit.message.parts': 1 })
    const draft: MilkyDraft = {
      kind: 'file',
      ref: new ResourceRef('file', 'https://example.com/f.pdf', {
        name: 'f.pdf',
      }),
      name: 'f.pdf',
    }
    expect(bot.modes.text.check?.(draft)).toEqual([])
  })
})

describe('text mode quotes', () => {
  it('puts the reply segment first', async () => {
    const rendered = await render([
      h('quote', { id: 'g:123456:7000' }),
      h('p', 'answer'),
    ])
    expect(segments(rendered)).toEqual([
      { type: 'reply', data: { message_seq: 7000 } },
      { type: 'text', data: { text: 'answer' } },
    ])
  })

  it('refuses a quote of another conversation', async () => {
    const { bot } = await mounted()
    await expect(
      renderContent(bot, [h('quote', { id: 'f:20002:12' }), h('p', 'answer')], {
        target,
        mode: bot.modes.text,
      }),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('refuses to quote a file part', async () => {
    const { bot } = await mounted()
    await expect(
      renderContent(
        bot,
        [h('quote', { id: 'g:123456:file:file-1' }), h('p', 'answer')],
        { target, mode: bot.modes.text },
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('drops the quote of file-only content and reports it', async () => {
    const rendered = await render([
      h('quote', { id: 'g:123456:7000' }),
      h('file', { src: 'https://example.com/f.pdf', name: 'f.pdf' }),
    ])
    expect(rendered.report.dropped).toEqual([
      { what: 'quote', reason: 'milky-file-only' },
    ])
    expect(rendered.payloads).toHaveLength(1)
  })
})
