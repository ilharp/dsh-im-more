import { describe, expect, it } from 'vitest'
import { parseCqCode } from '../src/cqcode.ts'

describe('CQ code parsing', () => {
  it('reads a plain string as one text segment', () => {
    expect(parseCqCode('hello world')).toEqual([
      { type: 'text', data: { text: 'hello world' } },
    ])
  })

  it('parses the standard share example, whose value contains an equals sign', () => {
    const segments = parseCqCode(
      '[CQ:share,title=标题中有=等号,url=https://example.com/a?b=c]',
    )
    expect(segments).toEqual([
      {
        type: 'share',
        data: { title: '标题中有=等号', url: 'https://example.com/a?b=c' },
      },
    ])
  })

  it('restores an escaped ampersand in text', () => {
    expect(parseCqCode('a &amp; b')[0]?.data.text).toBe('a & b')
  })

  it('restores escaped brackets in text', () => {
    expect(parseCqCode('&#91;not a segment&#93;')[0]?.data.text).toBe(
      '[not a segment]',
    )
  })

  it('restores an escaped comma inside a parameter value', () => {
    const segments = parseCqCode('[CQ:share,title=a&#44;b]')
    expect(segments[0]?.data.title).toBe('a,b')
  })

  it('keeps the text before and after a segment, in order', () => {
    const segments = parseCqCode('hi [CQ:at,qq=123] there')
    expect(segments).toEqual([
      { type: 'text', data: { text: 'hi ' } },
      { type: 'at', data: { qq: '123' } },
      { type: 'text', data: { text: ' there' } },
    ])
  })

  it('leaves text without any segment alone', () => {
    expect(parseCqCode('no codes here')).toHaveLength(1)
  })

  it('keeps a malformed segment as literal text', () => {
    expect(parseCqCode('a [CQ:] b')).toEqual([
      { type: 'text', data: { text: 'a [CQ:] b' } },
    ])
    expect(parseCqCode('unclosed [CQ:at,qq=1')).toEqual([
      { type: 'text', data: { text: 'unclosed [CQ:at,qq=1' } },
    ])
  })

  it('returns no segments for an empty string', () => {
    expect(parseCqCode('')).toEqual([])
  })

  it('parses a segment with no parameters', () => {
    expect(parseCqCode('[CQ:poke]')).toEqual([{ type: 'poke', data: {} }])
  })

  it('keeps an empty parameter value', () => {
    expect(parseCqCode('[CQ:image,file=,url=]')[0]?.data).toEqual({
      file: '',
      url: '',
    })
  })

  it('accepts several segments in a row', () => {
    const segments = parseCqCode('[CQ:face,id=1][CQ:face,id=2]')
    expect(segments.map((segment) => segment.data.id)).toEqual(['1', '2'])
  })
})
