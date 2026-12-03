import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import type { WecomPayload } from '../src/index.ts'
import { bodiesOf, payloadsOf, renderMarkdown } from './mount.ts'

/** The single markdown body of one render. */
async function body(
  content: Parameters<typeof renderMarkdown>[0],
): Promise<string> {
  const rendered = await renderMarkdown(content)
  const bodies = bodiesOf(rendered)
  expect(bodies).toHaveLength(1)
  return bodies[0]!
}

describe('headings', () => {
  it('renders levels one to six with one hash each and on their own lines', async () => {
    const text = await body([
      h('h1', 'one'),
      h('h2', 'two'),
      h('h3', 'three'),
      h('h4', 'four'),
      h('h5', 'five'),
      h('h6', 'six'),
    ])
    expect(text).toBe(
      '# one\n## two\n### three\n#### four\n##### five\n###### six',
    )
  })
})

describe('inline formatting', () => {
  it('wraps bold text in double asterisks', async () => {
    expect(await body(h('p', 'a ', h('b', 'bold'), ' b'))).toBe('a **bold** b')
  })

  it('turns a link into a markdown link with its label', async () => {
    expect(
      await body(h('p', h('a', { href: 'https://example.com/docs' }, 'docs'))),
    ).toBe('[docs](https://example.com/docs)')
  })

  it('keeps inline code on one line because the platform has no multiline code span', async () => {
    expect(await body(h('p', h('code', 'const a = 1\nconst b = 2')))).toBe(
      '`const a = 1 const b = 2`',
    )
  })

  it('prefixes every quoted line with a greater-than sign', async () => {
    expect(
      await body(h('blockquote', h('p', 'first', h('br'), 'second'))),
    ).toBe('> first\n> second')
  })
})

describe('font colours', () => {
  it('maps the vocabulary colours onto the three the platform paints', async () => {
    const text = await body(
      h(
        'p',
        h('span', { color: 'muted' }, 'm'),
        ' ',
        h('span', { color: 'info' }, 'i'),
        ' ',
        h('span', { color: 'success' }, 's'),
        ' ',
        h('span', { color: 'warning' }, 'w'),
        ' ',
        h('span', { color: 'danger' }, 'd'),
        ' ',
        h('span', { color: 'default' }, 'plain'),
      ),
    )
    expect(text).toBe(
      '<font color="comment">m</font> <font color="info">i</font> <font color="info">s</font> ' +
        '<font color="warning">w</font> <font color="warning">d</font> plain',
    )
  })
})

describe('paragraphs and breaks', () => {
  it('leaves a blank line between paragraphs and a single line break for br', async () => {
    const text = await body([h('p', 'first'), h('p', 'a', h('br'), 'b')])
    expect(text).toBe('first\n\na\nb')
  })
})

describe('mentions', () => {
  it('renders a user mention as plain text and falls back for the other kinds', async () => {
    const text = await body(
      h(
        'p',
        h('at', { type: 'user', id: 'u-alice', name: 'Alice' }),
        ' and ',
        h('at', { type: 'all' }),
      ),
    )
    expect(text).toBe('@Alice and @所有人')
  })
})

describe('lists', () => {
  it('renders an unordered list one dash per item', async () => {
    expect(await body(h('ul', h('li', 'a'), h('li', 'b')))).toBe('- a\n- b')
  })

  it('renders an ordered list from its start offset', async () => {
    expect(await body(h('ol', { start: 3 }, h('li', 'a'), h('li', 'b')))).toBe(
      '3. a\n4. b',
    )
  })
})

describe('degradation', () => {
  it('keeps the text of every element without a native form and records it', async () => {
    const rendered = await renderMarkdown([
      h('pre', { lang: 'ts' }, 'const answer = 42'),
      h(
        'p',
        h('i', 'italic'),
        ' ',
        h('u', 'under'),
        ' ',
        h('s', 'strike'),
        ' ',
        h('spoiler', 'secret'),
      ),
      h(
        'table',
        h('tr', h('th', 'Name'), h('th', 'Qty')),
        h('tr', h('td', 'apple'), h('td', '3')),
      ),
    ])
    const text = bodiesOf(rendered).join('\n')
    for (const expected of [
      'const answer = 42',
      'italic',
      'under',
      'strike',
      'secret',
      'Name',
      'apple',
    ]) {
      expect(text).toContain(expected)
    }
    const degraded = rendered.report.degraded.map((entry) => entry.tag)
    for (const tag of ['pre', 'i', 'u', 's', 'spoiler', 'table']) {
      expect(degraded).toContain(tag)
    }
  })
})

describe('no escaping', () => {
  it('sends the text verbatim, so the platform decides what is markup', async () => {
    const raw = '2*3*4 #hashtag [not](a link) `tick`'
    expect(await body(h('p', raw))).toBe(raw)
  })
})

describe('byte splitting', () => {
  it('splits a CJK body at the 2,048-byte bound without losing a character', async () => {
    const source = '汉'.repeat(700)
    expect(Buffer.byteLength(source, 'utf8')).toBeGreaterThan(2_048)
    const rendered = await renderMarkdown(h('p', source))
    const bodies = bodiesOf(rendered)
    expect(bodies).toHaveLength(2)
    for (const chunk of bodies)
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(2_048)
    expect(bodies.join('')).toBe(source)
    expect(rendered.report.split).toBe(1)
  })

  it('hard-cuts a single line and never splits a surrogate pair', async () => {
    const source = '🚀'.repeat(600)
    const rendered = await renderMarkdown(h('p', source))
    const bodies = bodiesOf(rendered)
    expect(bodies.length).toBeGreaterThan(1)
    for (const chunk of bodies) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(2_048)
      // A chunk may not end on the high half of a surrogate pair.
      expect(/[\uD800-\uDBFF]$/.test(chunk)).toBe(false)
    }
    expect(bodies.join('')).toBe(source)
  })

  it('counts a card message in report.split', async () => {
    const rendered = await renderMarkdown([
      h('p', 'choose one'),
      h('button', { type: 'action', id: 'btn-a' }, 'A'),
    ])
    const payloads = payloadsOf(rendered)
    expect(payloads.map((payload) => payload.msgtype)).toEqual([
      'markdown',
      'template_card',
    ])
    expect(rendered.report.split).toBe(1)
  })
})
