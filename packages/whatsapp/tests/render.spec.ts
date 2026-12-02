import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { bodiesOf, renderText } from './mount.ts'

describe('rendering the native tags', () => {
  it('sends text verbatim, with no escaping', async () => {
    const rendered = await renderText(
      h('p', 'hello *not bold* and _not italic_'),
    )
    expect(bodiesOf(rendered)).toEqual([
      'hello *not bold* and _not italic_\n\n',
    ])
  })

  it('marks bold with asterisks', async () => {
    const rendered = await renderText(h('p', h('b', 'bold')))
    expect(bodiesOf(rendered)).toEqual(['*bold*\n\n'])
  })

  it('marks italic with underscores', async () => {
    const rendered = await renderText(h('p', h('i', 'italic')))
    expect(bodiesOf(rendered)).toEqual(['_italic_\n\n'])
  })

  it('marks strike-through with tildes', async () => {
    const rendered = await renderText(h('p', h('s', 'gone')))
    expect(bodiesOf(rendered)).toEqual(['~gone~\n\n'])
  })

  it('marks inline code with triple backticks', async () => {
    const rendered = await renderText(h('p', h('code', 'const x = 1')))
    expect(bodiesOf(rendered)).toEqual(['```const x = 1```\n\n'])
  })

  it('fences a code block and drops its language', async () => {
    const rendered = await renderText([
      h('pre', { lang: 'ts' }, 'const answer = 42'),
    ])
    expect(bodiesOf(rendered)).toEqual(['```\nconst answer = 42\n```'])
  })

  it('keeps a link target visible in the body', async () => {
    const rendered = await renderText(
      h('p', h('a', { href: 'https://example.com/docs' }, 'the docs')),
    )
    expect(bodiesOf(rendered)).toEqual([
      'the docs (https://example.com/docs)\n\n',
    ])
  })

  it('prefixes every line of a block quote', async () => {
    const rendered = await renderText([h('blockquote', 'first\nsecond')])
    expect(bodiesOf(rendered)).toEqual(['> first\n> second'])
  })

  it('separates paragraphs with a blank line', async () => {
    const rendered = await renderText([h('p', 'one'), h('p', 'two')])
    expect(bodiesOf(rendered)).toEqual(['one\n\ntwo\n\n'])
  })

  it('degrades a mention to its text and reports it', async () => {
    const rendered = await renderText(
      h('p', h('at', { type: 'user', id: 'u1', name: 'Alice' })),
    )
    expect(bodiesOf(rendered)[0]).toContain('@Alice')
    expect(rendered.report.degraded.map((item) => item.tag)).toContain('at')
  })

  it('degrades underline and reports it', async () => {
    const rendered = await renderText(h('p', h('u', 'underlined')))
    expect(bodiesOf(rendered)[0]).toContain('underlined')
    expect(rendered.report.degraded.map((item) => item.tag)).toContain('u')
  })

  it('degrades a spoiler and reports it', async () => {
    const rendered = await renderText(h('p', h('spoiler', 'hidden')))
    expect(bodiesOf(rendered)[0]).toContain('hidden')
    expect(rendered.report.degraded.map((item) => item.tag)).toContain(
      'spoiler',
    )
  })

  it('degrades a heading and a list, keeping their text', async () => {
    const rendered = await renderText([
      h('h1', 'Title'),
      h('ul', h('li', 'item')),
    ])
    const body = bodiesOf(rendered)[0]!
    expect(body).toContain('Title')
    expect(body).toContain('item')
    const degraded = rendered.report.degraded.map((item) => item.tag)
    // The container is lowered as a whole, so its items never reach the registry.
    expect(degraded).toContain('h1')
    expect(degraded).toContain('ul')
  })

  it('passes small text and the message title through the fallback', async () => {
    const rendered = await renderText([
      h('title', 'Release notes'),
      h('small', 'fine print'),
    ])
    const body = bodiesOf(rendered)[0]!
    expect(body).toContain('*Release notes*')
    expect(body).toContain('fine print')
    const degraded = rendered.report.degraded.map((item) => item.tag)
    expect(degraded).toContain('title')
    expect(degraded).toContain('small')
  })
})
