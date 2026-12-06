import type { Context } from '@deepseek-ai/cordis'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { h } from '@deepseek-ai/satori-element'
import type { Element, Fragment } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import { mountTelegram } from './mount.ts'

const target = { chat: { id: '1', type: 'direct' as const } }

interface MediaPart {
  kind: 'media' | 'album'
  caption?: string
  media: { kind: string; key: string }[]
}

interface TextPart {
  kind: 'text'
  text: string
}

type Part = MediaPart | TextPart

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Payloads of one render, typed for assertions on the wire body. */
function parts(payloads: readonly unknown[]): Part[] {
  return payloads as Part[]
}

/** Uploaded keys of every media item of the payloads, in publish order. */
function mediaKeys(payloads: readonly unknown[]): string[] {
  return parts(payloads).flatMap((part) =>
    part.kind === 'text' ? [] : part.media.map((item) => item.key),
  )
}

/** Sources of every media element of a normalized content tree, in document order. */
function mediaSources(root: Element): string[] {
  const out: string[] = []
  const walk = (el: Element) => {
    if (
      el.type === 'img' ||
      el.type === 'audio' ||
      el.type === 'video' ||
      el.type === 'file'
    )
      out.push(el.attrs.src)
    for (const child of el.children) walk(child)
  }
  walk(root)
  return out
}

/** Mount once per test and render `content` through one mode. */
async function render(content: Fragment, mode: 'html' | 'plain') {
  const { ctx, bot } = await mountTelegram()
  contexts.push(ctx)
  return {
    ...(await renderContent(bot, content, { target, mode: bot.modes[mode] })),
    bot,
  }
}

describe('inline media', () => {
  it('publishes an image that stood inside a paragraph', async () => {
    const rendered = await render(
      h(
        'p',
        'text before ',
        h('img', { src: 'https://example.com/media/inline.png' }),
        ' text after',
      ),
      'html',
    )
    expect(parts(rendered.payloads)).toMatchObject([
      {
        kind: 'media',
        caption: 'text before',
        media: [
          {
            kind: 'photo',
            key: expect.stringContaining(
              'https://example.com/media/inline.png',
            ),
          },
        ],
      },
      { kind: 'text', text: 'text after' },
    ])
    // The image is rendered natively (no fallback) — it only moves out of the text run.
    expect(rendered.report.degraded).toEqual([])
    expect(rendered.report.moved).toMatchObject([
      { tag: 'img', reason: 'telegram-media-split' },
    ])
  })

  it('keeps media that stood inside an inline wrapper that carries formatting', async () => {
    const rendered = await render(
      h(
        'p',
        h(
          'b',
          'bold ',
          h('img', { src: 'https://example.com/media/bold.png' }),
        ),
        ' after',
      ),
      'html',
    )
    expect(parts(rendered.payloads)).toMatchObject([
      {
        kind: 'media',
        caption: '<b>bold </b>',
        media: [{ kind: 'photo', key: expect.stringContaining('bold.png') }],
      },
      { kind: 'text', text: 'after' },
    ])
  })

  it('publishes a heading image after its bold line', async () => {
    const rendered = await render(
      [
        h(
          'h2',
          'title ',
          h('img', { src: 'https://example.com/media/heading.png' }),
        ),
        h('p', 'body'),
      ],
      'html',
    )
    expect(parts(rendered.payloads)).toMatchObject([
      {
        kind: 'media',
        caption: '<b>title </b>',
        media: [{ key: expect.stringContaining('heading.png') }],
      },
      { kind: 'text', text: 'body' },
    ])
  })

  it('publishes a list item image', async () => {
    const rendered = await render(
      h(
        'ul',
        h(
          'li',
          'item text ',
          h('img', { src: 'https://example.com/media/item.png' }),
        ),
      ),
      'html',
    )
    expect(parts(rendered.payloads)).toMatchObject([
      {
        kind: 'media',
        caption: '• item text',
        media: [{ key: expect.stringContaining('item.png') }],
      },
    ])
  })

  it('publishes a paragraph that holds only an image', async () => {
    const rendered = await render(
      h('p', h('img', { src: 'https://example.com/media/only.png' })),
      'html',
    )
    expect(parts(rendered.payloads)).toMatchObject([
      { kind: 'media', media: [{ key: expect.stringContaining('only.png') }] },
    ])
    // Nothing visible rode with the image, so the request carries no caption field at all.
    expect(rendered.payloads[0]).not.toHaveProperty('caption')
  })

  it('publishes a blockquote image outside the quote tag', async () => {
    const rendered = await render(
      h(
        'blockquote',
        h('p', 'quoted line'),
        h('img', { src: 'https://example.com/media/quote.png' }),
      ),
      'html',
    )
    const [only] = parts(rendered.payloads)
    expect(only).toMatchObject({
      kind: 'media',
      media: [{ key: expect.stringContaining('quote.png') }],
    })
    expect(only?.kind === 'media' ? only.caption : undefined).toContain(
      '<blockquote>quoted line',
    )
  })

  it('keeps the URL label of a link around nothing but an image', async () => {
    const rendered = await render(
      h(
        'p',
        h(
          'a',
          { href: 'https://example.com/x' },
          h('img', { src: 'https://example.com/media/link.png' }),
        ),
        ' tail',
      ),
      'html',
    )
    expect(parts(rendered.payloads)).toMatchObject([
      {
        kind: 'media',
        caption: '<a href="https://example.com/x">https://example.com/x</a>',
        media: [{ key: expect.stringContaining('link.png') }],
      },
      { kind: 'text', text: 'tail' },
    ])
  })

  it('publishes the same media in the plain mode', async () => {
    const content = h(
      'p',
      'text before ',
      h('img', { src: 'https://example.com/media/plain.png' }),
      ' text after',
    )
    const html = await render(content, 'html')
    const plain = await render(content, 'plain')
    expect(mediaKeys(plain.payloads)).toEqual(mediaKeys(html.payloads))
    // `moved` is what mode selection prices, so both modes have to report it or `plain` would win the tie.
    expect(plain.report.moved.length).toBe(html.report.moved.length)
    expect((await html.bot.render(target, content)).mode).toBe('html')
  })

  it('reports no move for media that stands in flow position', async () => {
    const rendered = await render(
      h('img', { src: 'https://example.com/media/block.png' }),
      'html',
    )
    expect(mediaKeys(rendered.payloads)).toHaveLength(1)
    expect(rendered.report.moved).toEqual([])
  })

  it('sends every media element exactly once, wherever it stood', async () => {
    const rendered = await render(
      [
        h(
          'p',
          'before ',
          h('img', { src: 'https://example.com/media/one.png' }),
        ),
        h('img', { src: 'https://example.com/media/two.png' }),
        h(
          'p',
          h(
            'b',
            'voice ',
            h('audio', { src: 'https://example.com/media/three.opus' }),
          ),
        ),
        h(
          'p',
          h(
            'a',
            { href: 'https://example.com/d' },
            h('file', { src: 'https://example.com/media/four.pdf' }),
          ),
        ),
      ],
      'html',
    )
    const sources = mediaSources(rendered.content)
    expect(sources).toHaveLength(4)
    const keys = mediaKeys(rendered.payloads)
    expect(keys).toHaveLength(4)
    for (const src of sources)
      expect(keys.some((key) => key.includes(src))).toBe(true)
  })
})
