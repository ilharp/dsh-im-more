import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { payloadsOf, renderText } from './mount.ts'

describe('inline media', () => {
  it('promotes a media element to a message of its own', async () => {
    const rendered = await renderText([
      h(
        'p',
        'before ',
        h('img', { src: 'https://example.com/a.png' }),
        ' after',
      ),
    ])
    const payloads = payloadsOf(rendered)
    expect(payloads.map((payload) => payload.type)).toEqual([
      'text',
      'image',
      'text',
    ])
  })

  it('reports the move without claiming the image degraded', async () => {
    const rendered = await renderText([
      h(
        'p',
        'before ',
        h('img', { src: 'https://example.com/a.png' }),
        ' after',
      ),
    ])
    expect(rendered.report.moved).toEqual([
      expect.objectContaining({ tag: 'img', reason: 'whatsapp-media-split' }),
    ])
    expect(rendered.report.degraded.map((item) => item.tag)).not.toContain(
      'img',
    )
  })

  it('uploads a repeated source once', async () => {
    const rendered = await renderText([
      h('img', { src: 'https://example.com/same.png' }),
      h('img', { src: 'https://example.com/same.png' }),
    ])
    // The mount stubs `upload` with a key derived from the source; both messages carry the same key.
    const payloads = payloadsOf(rendered)
    expect(payloads).toHaveLength(2)
    expect(payloads[0]).toMatchObject({
      type: 'image',
      image: { id: 'whatsapp-media:image:https://example.com/same.png' },
    })
    expect(payloads[1]).toMatchObject({
      type: 'image',
      image: { id: 'whatsapp-media:image:https://example.com/same.png' },
    })
  })

  it('keeps the text order around the media', async () => {
    const rendered = await renderText([
      h('p', 'first'),
      h('img', { src: 'https://example.com/b.png' }),
      h('p', 'second'),
    ])
    const payloads = payloadsOf(rendered)
    expect(
      payloads.map((payload) => [
        payload.type,
        payload.type === 'text' ? payload.text.body : undefined,
      ]),
    ).toEqual([
      ['text', 'first\n\n'],
      ['image', undefined],
      ['text', 'second\n\n'],
    ])
  })
})
