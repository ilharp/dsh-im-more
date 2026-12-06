import type { Element } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { decodeHE, htmlToElements, stripPlainFallback } from '../src/html.ts'
import { SELF_ID } from './mount.ts'

/** The internal source of one content URI. */
function mediaSource(mxc: string): string {
  return `satori:matrix/${SELF_ID}/media?mxc=${encodeURIComponent(mxc.slice(6))}`
}

/** Decode one formatted body. */
function parse(html: string): Element[] {
  return htmlToElements(html, { mediaSource })
}

/** The tags of a decoded tree, depth first. */
function tags(elements: readonly Element[]): string[] {
  const out: string[] = []
  const walk = (nodes: readonly Element[]) => {
    for (const node of nodes) {
      out.push(node.type)
      walk(node.children)
    }
  }
  walk(elements)
  return out
}

/** Every text run of a decoded tree. */
function texts(elements: readonly Element[]): string {
  let out = ''
  const walk = (nodes: readonly Element[]) => {
    for (const node of nodes) {
      if (node.type === 'text') out += node.attrs.content
      else walk(node.children)
    }
  }
  walk(elements)
  return out
}

describe('formatted_body decoding', () => {
  it('decodes p, br and hr', () => {
    const elements = parse('<p>first<br/>second</p><hr/>')
    expect(tags(elements)).toEqual(['p', 'text', 'br', 'text', 'hr'])
  })

  it('decodes bold and italic aliases', () => {
    expect(
      tags(parse('<p><strong>b</strong><b>c</b><em>i</em><i>j</i></p>')),
    ).toEqual(['p', 'b', 'text', 'b', 'text', 'i', 'text', 'i', 'text'])
  })

  it('decodes underline and all three strike spellings', () => {
    expect(
      tags(parse('<p><u>u</u><s>a</s><del>b</del><strike>c</strike></p>')),
    ).toEqual(['p', 'u', 'text', 's', 'text', 's', 'text', 's', 'text'])
  })

  it('decodes inline code', () => {
    expect(
      parse('<p><code>const x = 1</code></p>')[0]!.children[0],
    ).toMatchObject({
      type: 'code',
      children: [{ type: 'text', attrs: { content: 'const x = 1' } }],
    })
  })

  it('decodes a pre block and its language class', () => {
    const pre = parse(
      '<pre><code class="language-ts">const x = 1</code></pre>',
    )[0]!
    expect(pre).toMatchObject({ type: 'pre', attrs: { lang: 'ts' } })
    expect(texts([pre])).toBe('const x = 1')
  })

  it('decodes a plain link', () => {
    expect(
      parse('<p><a href="https://example.com">label</a></p>')[0]!.children[0],
    ).toMatchObject({
      type: 'a',
      attrs: { href: 'https://example.com' },
    })
  })

  it('maps a matrix.to user link to an at element', () => {
    expect(
      parse(
        '<p><a href="https://matrix.to/#/@alice:matrix.test">Alice</a></p>',
      )[0]!.children[0],
    ).toMatchObject({
      type: 'at',
      attrs: { type: 'user', id: '@alice:matrix.test' },
    })
  })

  it('maps a matrix.to room link to a channel element', () => {
    expect(
      parse(
        '<p><a href="https://matrix.to/#/#general:matrix.test">general</a></p>',
      )[0]!.children[0],
    ).toMatchObject({
      type: 'channel',
      attrs: { id: '#general:matrix.test' },
    })
  })

  it('keeps an http image and its dimensions', () => {
    expect(
      parse(
        '<img src="https://cdn.test/a.png" alt="a" width="20" height="10"/>',
      )[0],
    ).toMatchObject({
      type: 'img',
      attrs: { src: 'https://cdn.test/a.png', alt: 'a', width: 20, height: 10 },
    })
  })

  it('rewrites an mxc image through the internal source', () => {
    expect(parse('<img src="mxc://matrix.test/media-id"/>')[0]).toMatchObject({
      type: 'img',
      attrs: { src: mediaSource('mxc://matrix.test/media-id') },
    })
  })

  it('keeps the alt text of an image without a source', () => {
    expect(parse('<img alt="missing image"/>')).toEqual([
      { type: 'text', attrs: { content: 'missing image' }, children: [] },
    ])
  })

  it('decodes a blockquote', () => {
    expect(tags(parse('<blockquote><p>quoted</p></blockquote>'))).toEqual([
      'blockquote',
      'p',
      'text',
    ])
  })

  it('drops the whole mx-reply fallback block', () => {
    const elements = parse(
      '<mx-reply><blockquote><p>quoted</p></blockquote></mx-reply><p>answer</p>',
    )
    expect(tags(elements)).toEqual(['p', 'text'])
    expect(texts(elements)).toBe('answer')
  })

  it('decodes a spoiler span', () => {
    expect(
      parse('<p><span data-mx-spoiler>hidden</span></p>')[0]!.children[0],
    ).toMatchObject({
      type: 'spoiler',
      children: [{ type: 'text', attrs: { content: 'hidden' } }],
    })
  })

  it('decodes lists and a checked task item', () => {
    const elements = parse(
      '<ul><li>one</li><li><input type="checkbox" checked="checked"/>two</li></ul><ol start="3"><li>three</li></ol>',
    )
    const ul = elements[0]!
    expect(ul).toMatchObject({ type: 'ul' })
    expect(ul.children[0]).toMatchObject({ type: 'li' })
    expect(ul.children[1]).toMatchObject({
      type: 'li',
      attrs: { checked: true },
    })
    expect(elements[1]).toMatchObject({ type: 'ol', attrs: { start: 3 } })
  })

  it('decodes a table with aligned cells', () => {
    const table = parse(
      '<table><tr><th align="right">H</th></tr><tr><td align="center">C</td></tr></table>',
    )[0]!
    expect(table).toMatchObject({ type: 'table' })
    expect(table.children[0]!.children[0]).toMatchObject({
      type: 'th',
      attrs: { align: 'right' },
    })
    expect(table.children[1]!.children[0]).toMatchObject({
      type: 'td',
      attrs: { align: 'center' },
    })
  })

  it('decodes details, headings and text-only wrappers', () => {
    const elements = parse(
      '<div><h1>Title</h1><sup>2</sup><sub>3</sub><font>F</font>' +
        '<unknown><b>U</b></unknown><caption>C</caption></div>',
    )
    expect(tags(elements)).toEqual([
      'h1',
      'text',
      'text',
      'text',
      'text',
      'b',
      'text',
      'text',
    ])
    expect(texts(elements)).toBe('Title23FUC')
  })

  it('decodes named, decimal and hexadecimal references and keeps unknown ones', () => {
    expect(decodeHE('a &amp; b &#65; &#x41; &unknownent;')).toBe(
      'a & b A A &unknownent;',
    )
    expect(texts(parse('<p>&lt;tag&gt; &quot;x&quot;</p>'))).toBe('<tag> "x"')
  })
})

describe('plain fallback stripping', () => {
  it('removes the leading quote block and one blank line', () => {
    expect(
      stripPlainFallback('> <@alice:matrix.test> old\n> second\n\nanswer'),
    ).toBe('answer')
    expect(stripPlainFallback('answer')).toBe('answer')
  })
})
