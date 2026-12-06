import type { Context } from '@deepseek-ai/cordis'
import type { RenderReport } from '@deepseek-ai/cordis-plugin-im-core'
import { h } from '@deepseek-ai/satori-element'
import type { Fragment } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import type { MailPayload } from '../src/adapter.ts'
import { mountMail, renderWith } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Render one tree through the `html` mode. */
async function renderCase(content: Fragment): Promise<{
  payloads: MailPayload[]
  payload: MailPayload
  report: RenderReport
}> {
  const { ctx, bot } = await mountMail()
  contexts.push(ctx)
  const rendered = await renderWith(bot, content)
  const payloads = rendered.payloads as MailPayload[]
  return { payloads, payload: payloads[0]!, report: rendered.report }
}

describe('html mode rendering', () => {
  it('renders a paragraph', async () => {
    const { payload } = await renderCase(h('p', 'hello'))
    expect(payload.html).toBe('<pre><p>hello</p></pre>')
    expect(payload.text).toBe('hello\n\n')
  })

  it('renders a line break', async () => {
    const { payload } = await renderCase(h('p', 'first', h('br'), 'second'))
    expect(payload.html).toContain('first<br>second')
    expect(payload.text).toContain('first\nsecond')
  })

  it('renders bold, italic, underline and strikethrough', async () => {
    const { payload } = await renderCase([
      h('b', 'b'),
      h('i', 'i'),
      h('u', 'u'),
      h('s', 's'),
    ])
    for (const tag of ['b', 'i', 'u', 's'])
      expect(payload.html).toContain(`<${tag}>${tag}</${tag}>`)
  })

  it('renders inline code without escaping its content twice', async () => {
    const { payload } = await renderCase(h('code', 'a < b'))
    expect(payload.html).toContain('<code>a &lt; b</code>')
    expect(payload.text).toContain('a < b')
  })

  it('renders a code block', async () => {
    const { payload, report } = await renderCase(h('pre', 'line 1\nline 2'))
    expect(payload.html).toContain('<pre>line 1\nline 2</pre>')
    expect(report.degraded).toEqual([])
  })

  it('renders a link with its href', async () => {
    const { payload } = await renderCase(
      h('p', 'see ', h('a', { href: 'https://example.org/docs' }, 'the docs')),
    )
    expect(payload.html).toContain(
      '<a href="https://example.org/docs">the docs</a>',
    )
    expect(payload.text).toContain('the docs (https://example.org/docs)')
  })

  it('renders a user mention as a mailto link when the id is an address', async () => {
    const { payload } = await renderCase(
      h('p', h('at', { type: 'user', id: 'alice@example.org', name: 'Alice' })),
    )
    expect(payload.html).toContain(
      '<a href="mailto:alice@example.org">@alice@example.org</a>',
    )
    expect(payload.text).toContain('@alice@example.org')
  })

  it('renders a user mention as text when the id is not an address', async () => {
    const { payload, report } = await renderCase(
      h('p', h('at', { type: 'user', id: 'u-alice', name: 'Alice' })),
    )
    expect(payload.html).toContain('@Alice')
    expect(payload.html).not.toContain('mailto:')
    expect(report.degraded).toEqual([])
  })

  it('falls back for the non-user mention variants', async () => {
    const { payload, report } = await renderCase(
      h('p', h('at', { type: 'all' })),
    )
    expect(payload.html).toContain('@所有人')
    expect(report.degraded.map((entry) => entry.tag)).toContain('at')
  })

  it('renders a blockquote', async () => {
    const { payload } = await renderCase(h('blockquote', h('p', 'quoted')))
    expect(payload.html).toBe(
      '<pre><blockquote><p>quoted</p></blockquote></pre>',
    )
  })

  it('renders unordered and ordered lists', async () => {
    const unordered = await renderCase(h('ul', h('li', 'one'), h('li', 'two')))
    expect(unordered.payload.html).toContain(
      '<ul><li><p>one</p></li><li><p>two</p></li></ul>',
    )
    const ordered = await renderCase(h('ol', h('li', 'one')))
    expect(ordered.payload.html).toContain('<ol><li><p>one</p></li></ol>')
  })

  it('falls back for a heading', async () => {
    const { payload, report } = await renderCase(h('h1', 'Title'))
    expect(payload.html).toContain('<p><b>Title</b></p>')
    expect(report.degraded.map((entry) => entry.tag)).toContain('h1')
  })

  it('falls back for a table', async () => {
    const { payload, report } = await renderCase(
      h(
        'table',
        h('tr', h('th', 'Name'), h('th', 'Qty')),
        h('tr', h('td', 'apple'), h('td', '3')),
      ),
    )
    expect(report.degraded.map((entry) => entry.tag)).toContain('table')
    expect(payload.html).toContain('<pre>')
    expect(payload.text).toContain('apple')
  })

  it('falls back for a button and records the lost interaction', async () => {
    const { payload, report } = await renderCase(
      h('button', { type: 'action', id: 'b1', data: 'x' }, 'Stop'),
    )
    expect(payload.html).toContain('[Stop]')
    expect(report.degraded.map((entry) => entry.tag)).toContain('button')
    expect(report.dropped).toContainEqual({
      what: 'button:b1',
      reason: 'interaction-dropped',
    })
  })

  it('promotes media inside a paragraph to an attachment and reports the move', async () => {
    const { payload, report } = await renderCase(
      h(
        'p',
        'before ',
        h('img', { src: 'data:image/png;base64,AAAA' }),
        ' after',
      ),
    )
    expect(payload.attachments).toHaveLength(1)
    expect(payload.attachments[0]!.cid).toBeDefined()
    expect(payload.html).toContain(
      `<img src="cid:${payload.attachments[0]!.cid}">`,
    )
    expect(report.moved).toContainEqual(
      expect.objectContaining({ tag: 'img', reason: 'mail-media-split' }),
    )
    expect(report.degraded).toEqual([])
  })

  it('sends a quote as the envelope and not as body text', async () => {
    const { payload } = await renderCase(
      h(
        'message',
        {},
        h('quote', { id: '<orig@example.org>' }),
        h('p', 'answer'),
      ),
    )
    expect(payload.inReplyTo).toBe('<orig@example.org>')
    expect(payload.html).not.toContain('orig@example.org')
  })

  it('returns one empty draft when the content has nothing to say', async () => {
    const { payloads, payload } = await renderCase(h('message'))
    expect(payloads).toHaveLength(1)
    expect(payload.html).toBe('<pre></pre>')
    expect(payload.text).toBe('')
    expect(payload.attachments).toEqual([])
  })

  it('folds any content into exactly one draft', async () => {
    const { payloads, payload } = await renderCase(
      h(
        'message',
        {},
        h('p', 'first'),
        h('p', 'second'),
        h('img', { src: 'data:image/png;base64,AAAA' }),
        h('file', { src: 'data:application/pdf;base64,JVBERi0=' }),
      ),
    )
    expect(payloads).toHaveLength(1)
    expect(payload.attachments).toHaveLength(2)
    expect(payload.html).toContain('first')
    expect(payload.html).toContain('second')
  })
})
