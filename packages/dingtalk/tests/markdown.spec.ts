import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Fragment } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { escape, titleOf, unescape, ZERO_WIDTH } from '../src/adapter.ts'
import { msgParamsOf, renderMarkdown } from './mount.ts'

/** The single text body of a rendered tree. */
async function body(content: Fragment): Promise<string> {
  const rendered = await renderMarkdown(content)
  return String(msgParamsOf(rendered)[0]!.text)
}

describe('escape', () => {
  it('puts a zero-width space in front of a markup character', () => {
    expect(escape('*')).toBe('\u200B\\*')
    expect(escape('_')).toBe('\u200B\\_')
    expect(escape('`')).toBe('\u200B\\`')
    // `~` is not in the backslash rule, so it keeps only the zero-width space.
    expect(escape('~')).toBe('\u200B~')
  })

  it('does not add a second zero-width space', () => {
    expect(escape('\u200B*')).toBe('\u200B\\*')
  })

  it('backslash-escapes markdown punctuation', () => {
    expect(escape('#!>(')).toBe('\\#\\!\\>\\(')
    expect(escape('[]{}')).toBe('\\[\\]\\{\\}')
    expect(escape('\\')).toBe('\\\\')
  })

  it('breaks up a list marker that follows a space', () => {
    // The zero-width space goes in front of the whole matched marker.
    expect(escape('1. x')).toBe('\u200B1. x')
    expect(escape('a - b')).toBe('a \\\u200B- b')
  })

  it('replaces four leading spaces so they cannot start a code block', () => {
    expect(escape('    code')).toBe('\u200B&nbsp;&nbsp;&nbsp;&nbsp;code')
  })

  it('unescape restores the markup characters', () => {
    expect(unescape('a\u200B*b\u200B_c\u200B~d\u200B`e')).toBe('a*b_c~d`e')
  })
})

describe('paragraph newlines', () => {
  it('doubles the paragraph newlines exactly once', async () => {
    const text = await body([h('p', 'first'), h('p', 'second')])
    expect(text).toBe('first\n\nsecond')
    expect(text.match(/\n/g)).toHaveLength(2)
  })
})

describe('title', () => {
  it('takes the first non-empty line', async () => {
    const rendered = await renderMarkdown([
      h('p', ''),
      h('p', 'Release notes', h('br'), 'second line'),
    ])
    expect(msgParamsOf(rendered)[0]!.title).toBe('Release notes')
  })

  it('strips the markdown notation of that line', async () => {
    const rendered = await renderMarkdown([
      h(
        'p',
        h('b', 'bold'),
        ' and ',
        h('a', { href: 'https://example.com' }, 'a link'),
      ),
    ])
    expect(msgParamsOf(rendered)[0]!.title).toBe('bold and a link')
  })

  it('cuts the title to forty characters', () => {
    expect(titleOf('x'.repeat(100))).toBe('x'.repeat(40))
    expect([...titleOf('😀'.repeat(100))]).toHaveLength(40)
  })

  it('uses a zero-width body for content without text', async () => {
    const rendered = await renderMarkdown([h('p', '')])
    expect(msgParamsOf(rendered)[0]).toEqual({
      title: ZERO_WIDTH,
      text: ZERO_WIDTH,
    })
  })
})

describe('element bodies', () => {
  it('renders bold, italic, links and mentions', async () => {
    expect(await body(h('p', h('b', 'bold'), h('i', 'italic')))).toBe(
      '**bold***italic*',
    )
    expect(
      await body(
        h('p', 'see ', h('a', { href: 'https://example.com/d' }, 'docs')),
      ),
    ).toBe('see [docs](https://example.com/d)')
    expect(
      await body(
        h(
          'p',
          h('at', { type: 'user', id: 'u-alice', name: 'Alice' }),
          ' please',
        ),
      ),
    ).toBe('@u-alice please')
  })

  it('renders all six heading levels', async () => {
    const text = await body([
      h('h1', 'one'),
      h('h2', 'two'),
      h('h3', 'three'),
      h('h4', 'four'),
      h('h5', 'five'),
      h('h6', 'six'),
    ])
    expect(text).toBe(
      '# one\n\n## two\n\n### three\n\n#### four\n\n##### five\n\n###### six',
    )
  })

  it('renders inline code and a code block as written', async () => {
    expect(await body(h('p', h('code', 'const x = 1')))).toBe('`const x = 1`')
    expect(
      await body(h('pre', { lang: 'ts' }, 'const x = 1\nconsole.log(x)')),
    ).toBe('```ts\n\nconst x = 1\n\nconsole.log(x)\n\n```')
  })

  it('renders unordered and ordered list items', async () => {
    expect(await body(h('ul', h('li', 'one'), h('li', 'two')))).toBe(
      '- one\n\n- two',
    )
    // DingTalk numbers an ordered list itself, so every item is written as `1. `.
    expect(await body(h('ol', h('li', 'one'), h('li', 'two')))).toBe(
      '1. one\n\n1. two',
    )
  })

  it('prefixes every line of a quote block', async () => {
    expect(await body(h('blockquote', h('p', 'one'), h('p', 'two')))).toBe(
      '> one\n\n> two',
    )
  })

  it('sends a media element as its own message and reports the move', async () => {
    const rendered = await renderMarkdown(
      h(
        'p',
        'before ',
        h('img', { src: 'https://example.com/pic.png' }),
        ' after',
      ),
    )
    expect(
      rendered.payloads.map((payload) => (payload as { kind: string }).kind),
    ).toEqual(['text', 'image', 'text'])
    expect(rendered.report.moved.map((item) => item.tag)).toEqual(['img'])
  })

  it('degrades underline, strike, table and buttons with a report entry', async () => {
    const rendered = await renderMarkdown([
      h('p', h('u', 'under'), ' ', h('s', 'strike')),
      h(
        'table',
        h('tr', h('th', 'Name'), h('th', 'Qty')),
        h('tr', h('td', 'apple'), h('td', '3')),
      ),
      h(
        'button-group',
        h('button', { type: 'link', href: 'https://example.com' }, 'Open'),
      ),
    ])
    const degraded = rendered.report.degraded.map((item) => item.tag)
    expect(degraded).toContain('u')
    expect(degraded).toContain('s')
    expect(degraded).toContain('table')
    expect(degraded).toContain('button')
    // The text of every degraded element survives.
    const text = String(msgParamsOf(rendered)[0]!.text)
    expect(text).toContain('under strike')
    expect(text).toContain('apple')
  })
})
