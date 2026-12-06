import { describe, expect, it } from 'vitest'
import {
  escapeKMarkdown,
  parseKMarkdown,
  splitKMarkdown,
  unescapeKMarkdown,
  visibleLength,
} from '../src/adapter.ts'

describe('kmarkdown escaping', () => {
  it('escapes the six metacharacters and nothing else', () => {
    expect(escapeKMarkdown('a\\b*c`d~e(f)g')).toBe('a\\\\b\\*c\\`d\\~e\\(f\\)g')
  })

  it('leaves brackets and ordinary text alone', () => {
    expect(escapeKMarkdown('see [the docs](https://example.com) 你好')).toBe(
      'see [the docs]\\(https://example.com\\) 你好',
    )
  })

  it('round-trips through unescaping', () => {
    const source = 'a\\b*c`d~e(f)g [x] 你好 😀'
    expect(unescapeKMarkdown(escapeKMarkdown(source))).toBe(source)
  })

  it('unescapes an escaped character one at a time', () => {
    expect(unescapeKMarkdown('\\*not bold\\* and \\\\')).toBe(
      '*not bold* and \\',
    )
  })
})

describe('kmarkdown parsing', () => {
  it('decodes a user mention and fills its name from the mention list', () => {
    const nodes = parseKMarkdown('(met)u-1(met) hi', {
      users: [{ id: 'u-1', username: 'Alice' }],
    })
    expect(nodes[0]).toMatchObject({
      type: 'at',
      attrs: { type: 'user', id: 'u-1', name: 'Alice' },
    })
    expect(nodes[1]).toMatchObject({ type: 'text', attrs: { content: ' hi' } })
  })

  it('decodes all and here mentions without a name lookup', () => {
    const nodes = parseKMarkdown('(met)all(met)(met)here(met)')
    expect(nodes).toMatchObject([
      { type: 'at', attrs: { type: 'all' } },
      { type: 'at', attrs: { type: 'here' } },
    ])
  })

  it('decodes a role mention with the role name', () => {
    const nodes = parseKMarkdown('(rol)17(rol)', {
      roles: [{ role_id: 17, name: 'Admins' }],
    })
    expect(nodes[0]).toMatchObject({
      type: 'at',
      attrs: { type: 'role', id: '17', name: 'Admins' },
    })
  })

  it('decodes a channel reference', () => {
    const nodes = parseKMarkdown('(chn)c-1(chn)')
    expect(nodes[0]).toMatchObject({ type: 'channel', attrs: { id: 'c-1' } })
  })

  it('turns escaped control characters into literal text', () => {
    const nodes = parseKMarkdown('\\*not bold\\* \\(met)user(met)')
    expect(nodes).toMatchObject([
      { type: 'text', attrs: { content: '*not bold* (met)user(met)' } },
    ])
  })

  it('keeps markdown syntax in the text as the platform sent it', () => {
    const nodes = parseKMarkdown('**bold** *italic* ~~strike~~')
    expect(nodes).toMatchObject([
      { type: 'text', attrs: { content: '**bold** *italic* ~~strike~~' } },
    ])
  })
})

describe('kmarkdown splitting', () => {
  it('counts escape pairs and control sequences as one visible character', () => {
    expect(visibleLength('a\\*b')).toBe(3)
    expect(visibleLength('(met)123(met)')).toBe(1)
    expect(visibleLength('(emj)party(emj)[e-1]')).toBe(1)
  })

  it('cuts at the limit without losing a character', () => {
    const source = 'a'.repeat(19) + 'b'
    const chunks = splitKMarkdown(source, 10)
    expect(chunks.join('')).toBe(source)
    expect(chunks.map((chunk) => chunk.length)).toEqual([10, 10])
  })

  it('prefers a line break, then a space, over a hard cut', () => {
    const byLine = splitKMarkdown('abc\ndefghijklm', 6)
    expect(byLine[0]).toBe('abc\n')
    const bySpace = splitKMarkdown('abc defghijklm', 6)
    expect(bySpace[0]).toBe('abc ')
  })

  it('never cuts inside a control sequence or an escape pair', () => {
    const control = '(met)1(met)(met)2(met)'
    expect(splitKMarkdown(control, 1)).toEqual(['(met)1(met)', '(met)2(met)'])
    const escape = 'a\\*b'
    expect(splitKMarkdown(escape, 2)).toEqual(['a\\*', 'b'])
  })
})
