import { toText } from '@deepseek-ai/satori-element'
import type { Element } from '@deepseek-ai/satori-element'
import { describe, expect, it, vi } from 'vitest'
import { decodeHE, htmlToElements } from '../src/html.ts'

/** Tags of a list of elements. */
function tags(elements: Element[]): string[] {
  return elements.map((element) => element.type)
}

/** The single element of a one-element body. */
function only(html: string): Element {
  const elements = htmlToElements(html)
  expect(elements).toHaveLength(1)
  return elements[0]!
}

describe('HTML body traversal', () => {
  it('maps <strong> and <b> to bold', () => {
    expect(tags(htmlToElements('<strong>a</strong><b>b</b>'))).toEqual([
      'b',
      'b',
    ])
  })

  it('maps <em> and <i> to italic', () => {
    expect(tags(htmlToElements('<em>a</em><i>b</i>'))).toEqual(['i', 'i'])
  })

  it('maps <s> and <del> to strikethrough', () => {
    expect(tags(htmlToElements('<s>a</s><del>b</del>'))).toEqual(['s', 's'])
  })

  it('maps <a href> to a link', () => {
    const element = only('<a href="https://example.org/">site</a>')
    expect(element.type).toBe('a')
    if (element.type !== 'a') throw new Error('unreachable')
    expect(element.attrs.href).toBe('https://example.org/')
    expect(toText(element.children)).toBe('site')
  })

  it('defaults a missing href to #', () => {
    const element = only('<a>site</a>')
    expect(element.type).toBe('a')
    if (element.type !== 'a') throw new Error('unreachable')
    expect(element.attrs.href).toBe('#')
  })

  it('maps <u>, <p>, <code> and <br>', () => {
    const elements = htmlToElements('<p>a<u>b</u><code>c</code><br>d</p>')
    expect(tags(elements)).toEqual(['p'])
    const paragraph = elements[0]!
    expect(tags(paragraph.children)).toEqual([
      'text',
      'u',
      'code',
      'br',
      'text',
    ])
  })

  it('drops the position of <sub> but keeps its text', () => {
    const onSubscript = vi.fn()
    const elements = htmlToElements('<p>H<sub>2</sub>O</p>', { onSubscript })
    expect(onSubscript).toHaveBeenCalledTimes(1)
    expect(toText(elements[0])).toBe('H2O')
  })

  it('keeps an image with a data: source', () => {
    const element = only('<img src="data:image/png;base64,AAAA">')
    expect(element.type).toBe('img')
  })

  it('keeps an image with an http(s) source', () => {
    const elements = htmlToElements(
      '<img src="https://example.org/a.png"><img src="http://example.org/b.png">',
    )
    expect(tags(elements)).toEqual(['img', 'img'])
  })

  it('drops an image with a cid: source', () => {
    expect(htmlToElements('<img src="cid:chart1">')).toEqual([])
  })

  it('drops head, script, style and meta subtrees', () => {
    const elements = htmlToElements(
      '<head><title>x</title></head><script>y</script><style>z</style><meta charset="utf-8"><p>body</p>',
    )
    expect(tags(elements)).toEqual(['p'])
    expect(toText(elements[0])).toBe('body')
  })

  it('passes unknown tags through to their children', () => {
    const elements = htmlToElements('<div><span>inside</span></div>')
    expect(tags(elements)).toEqual(['text'])
    expect(toText(elements[0])).toBe('inside')
  })

  it('reads the alt text of an image from the alt attribute', () => {
    const element = only(
      '<img src="https://example.org/a.png" alt="a picture">',
    )
    expect(element.type).toBe('img')
    if (element.type !== 'img') throw new Error('unreachable')
    expect(element.attrs.alt).toBe('a picture')
  })
})

describe('character reference decoding', () => {
  it('decodes the named references of the table', () => {
    expect(decodeHE('a &amp; b &lt; c &gt; d &nbsp; e &copy;')).toBe(
      'a & b < c > d   e ©',
    )
  })

  it('decodes decimal and hexadecimal references', () => {
    expect(decodeHE('&#65;&#x42;&#x2713;')).toBe('AB✓')
  })

  it('keeps an unknown named reference literally', () => {
    expect(decodeHE('a &foo; b')).toBe('a &foo; b')
  })
})
