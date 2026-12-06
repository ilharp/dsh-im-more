import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assembleDraft,
  escape,
  fenceFor,
  textNode,
  unescape,
} from '../src/adapter.ts'
import { mountZulip, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Render one fragment through the markdown mode with the default target. */
async function render(
  content: Parameters<typeof renderContent>[1],
  limit?: number,
) {
  const mounted = await mountZulip({}, limit === undefined ? {} : { limit })
  contexts.push(mounted.ctx)
  return {
    ...(await renderContent(mounted.bot, content, {
      target: TARGET,
      mode: mounted.bot.modes.markdown,
    })),
    ...mounted,
  }
}

/** The `content` field of one payload. */
function body(payload: unknown): string {
  return (payload as { content: string }).content
}

describe('markdown escaping', () => {
  it('prefixes markdown metacharacters with a zero-width escape, idempotently', () => {
    const escaped = escape('*bold* _it_ `code` #tag!')
    expect(escaped).toBe(
      '\u200b*bold\u200b* \u200b_it\u200b_ \u200b`code\u200b` \u200b#tag\u200b!',
    )
    expect(escape(escaped)).toBe(escaped)
  })

  it('escapes a line-leading dash but leaves a dash inside a word alone', () => {
    expect(escape('link-text')).toBe('link-text')
    expect(escape('- item')).toBe('\u200b- item')
    expect(escape('  - nested')).toBe('&nbsp;&nbsp;\u200b- nested')
  })

  it('turns the leading whitespace of every line into non-breaking spaces', () => {
    expect(escape('  first\n    second')).toBe(
      '&nbsp;&nbsp;first\n&nbsp;&nbsp;&nbsp;&nbsp;second',
    )
  })

  it('can be undone', () => {
    const text = '  *hello* _world_ link-text\n- item'
    expect(unescape(escape(text))).toBe(text)
  })
})

describe('block layout', () => {
  it('separates paragraphs with one blank line', async () => {
    const { payloads } = await render([h('p', 'first'), h('p', 'second')])
    expect(body(payloads[0])).toBe('first\n\nsecond')
  })

  it('indents a nested list by two spaces per level', async () => {
    const { payloads } = await render(
      h('ul', h('li', 'parent', h('ul', h('li', 'child')))),
    )
    expect(body(payloads[0])).toBe('- parent\n\n  - child')
  })

  it('renders a task list with checkbox markers', async () => {
    const { payloads } = await render(
      h(
        'ul',
        h('li', { checked: true }, 'done'),
        h('li', { checked: false }, 'open'),
      ),
    )
    expect(body(payloads[0])).toBe('- [x] done\n- [ ] open')
  })
})

describe('code fences', () => {
  it('grows an inline-code fence past the content backticks', async () => {
    const { payloads } = await render(h('p', 'a ', h('code', 'x ` y')))
    expect(body(payloads[0])).toBe('a ``x ` y``')
    expect(fenceFor('x ` y', 1)).toBe('``')
  })

  it('grows a code block fence past the content backticks and keeps the language', async () => {
    const { payloads } = await render(h('pre', { lang: 'ts' }, 'a ``` b'))
    expect(body(payloads[0])).toBe('````ts\na ``` b\n````')
  })

  it('does not escape the content of a code block', async () => {
    const { payloads } = await render(h('pre', 'const x = a * b'))
    expect(body(payloads[0])).not.toContain('\u200b')
    expect(body(payloads[0])).toBe('```\nconst x = a * b\n```')
  })
})

describe('media and splitting', () => {
  it('renders a media-only message as one message carrying its link', async () => {
    const { payloads } = await render(
      h('img', { src: 'https://example.com/media/a.png', alt: 'shot' }),
    )
    expect(payloads.length).toBe(1)
    expect(body(payloads[0])).toBe('[shot](/user_uploads/1/test/a.png)')
  })

  it('splits at rendered length without losing a character', () => {
    const text = 'abcdefghij'.repeat(10)
    const drafts = assembleDraft([textNode(text)], 25)
    expect(drafts.length).toBeGreaterThan(1)
    expect(
      drafts
        .map((draft) =>
          draft.units
            .map((unit) => (unit.type === 'char' ? unit.char : ''))
            .join(''),
        )
        .join(''),
    ).toBe(text)
  })

  it('prefers a paragraph boundary when one is inside the window', () => {
    const text = `${'a'.repeat(20)}\n${'b'.repeat(20)}`
    const drafts = assembleDraft([textNode(text)], 25)
    expect(
      drafts[0]!.units
        .map((unit) => (unit.type === 'char' ? unit.char : ''))
        .join(''),
    ).toBe(`${'a'.repeat(20)}\n`)
  })

  it('falls back to a space when the window holds no line break', () => {
    const text = `${'a'.repeat(20)} ${'b'.repeat(20)}`
    const drafts = assembleDraft([textNode(text)], 25)
    expect(
      drafts[0]!.units
        .map((unit) => (unit.type === 'char' ? unit.char : ''))
        .join(''),
    ).toBe(`${'a'.repeat(20)} `)
  })

  it('drops a whitespace-only draft instead of publishing it', () => {
    const drafts = assembleDraft(
      [textNode('   '), { type: 'break' }, textNode('  ')],
      100,
    )
    expect(drafts).toHaveLength(1)
    expect(drafts[0]!.units).toHaveLength(0)
  })

  it('splits a rendered message at max_message_length', async () => {
    const { payloads } = await render(h('p', 'word '.repeat(30)), 60)
    expect(payloads.length).toBeGreaterThan(1)
    for (const payload of payloads)
      expect([...body(payload)].length).toBeLessThanOrEqual(60)
  })

  it('does not split or length-check when the server reported no bound', async () => {
    const { payloads } = await render(h('p', 'word '.repeat(30)), undefined)
    expect(payloads.length).toBe(1)
  })
})
