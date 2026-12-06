import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import type { Fragment } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import { GROUP_TARGET, mountMatrix } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Render one tree through the html mode and return its payloads and report. */
async function render(content: Fragment, target: Target = GROUP_TARGET) {
  const { ctx, bot } = await mountMatrix()
  contexts.push(ctx)
  const rendered = await renderContent(bot, content, {
    target,
    mode: bot.modes.html,
  })
  return {
    payloads: rendered.payloads as {
      kind: string
      body: string
      html?: string
      mentions?: Record<string, unknown>
    }[],
    report: rendered.report,
  }
}

describe('html mode output', () => {
  it('pairs every inline tag with its plain-text body', async () => {
    const { payloads } = await render(
      h(
        'p',
        'plain ',
        h('b', 'bold'),
        ' ',
        h('i', 'italic'),
        ' ',
        h('u', 'under'),
        ' ',
        h('s', 'strike'),
        ' ',
        h('code', 'x = 1'),
      ),
    )
    expect(payloads[0]!.html).toBe(
      '<p>plain <strong>bold</strong> <em>italic</em> <u>under</u> <del>strike</del> <code>x = 1</code></p>',
    )
    expect(payloads[0]!.body).toBe('plain bold italic under strike x = 1')
  })

  it('escapes only the HTML metacharacters', async () => {
    const { payloads } = await render(h('p', 'a & b < c > d'))
    expect(payloads[0]!.html).toBe('<p>a &amp; b &lt; c &gt; d</p>')
    expect(payloads[0]!.body).toBe('a & b < c > d')
  })

  it('writes the language class into a pre block', async () => {
    const { payloads } = await render(h('pre', { lang: 'ts' }, 'const x = 1'))
    expect(payloads[0]!.html).toBe(
      '<pre><code class="language-ts">const x = 1</code></pre>',
    )
  })

  it('writes a table with thead/tbody and the cell alignment', async () => {
    const { payloads } = await render(
      h(
        'table',
        h('tr', h('th', 'Name'), h('th', { align: 'right' }, 'Qty')),
        h('tr', h('td', 'apple'), h('td', '3')),
      ),
    )
    expect(payloads[0]!.html).toContain('<table><thead>')
    expect(payloads[0]!.html).toContain('<tbody>')
    expect(payloads[0]!.html).toContain('<th align="right">')
    expect(payloads[0]!.body).toContain('Name: apple | Qty: 3')
  })

  it('writes the spoiler as data-mx-spoiler and keeps the hidden text out of body', async () => {
    const { payloads } = await render(
      h('p', 'before ', h('spoiler', 'hidden text'), ' after'),
    )
    expect(payloads[0]!.html).toBe(
      '<p>before <span data-mx-spoiler>hidden text</span> after</p>',
    )
    expect(payloads[0]!.body).toBe('before [剧透] after')
    expect(payloads[0]!.body).not.toContain('hidden text')
  })

  it('writes ordered and unordered list markers and the ordered start offset', async () => {
    const { payloads } = await render([
      h('ul', h('li', 'first'), h('li', 'second')),
      h('ol', { start: 3 }, h('li', 'third')),
    ])
    expect(payloads[0]!.html).toContain('<ul><li><p>first</p></li>')
    expect(payloads[0]!.html).toContain('<ol start="3">')
    expect(payloads[0]!.body).toContain('- first')
    expect(payloads[0]!.body).toContain('3. third')
  })

  it('writes task-list boxes', async () => {
    const { payloads } = await render(
      h(
        'ul',
        h('li', { checked: true }, 'done'),
        h('li', { checked: false }, 'open'),
      ),
    )
    expect(payloads[0]!.html).toContain('<li>[x] <p>done</p></li>')
    expect(payloads[0]!.html).toContain('<li>[ ] <p>open</p></li>')
    expect(payloads[0]!.body).toContain('- [x] done')
  })

  it('writes a horizontal rule with a text projection', async () => {
    const { payloads } = await render([
      h('p', 'above'),
      h('hr'),
      h('p', 'below'),
    ])
    expect(payloads[0]!.html).toContain('<hr/>')
    expect(payloads[0]!.body).toContain('---')
  })

  it('writes all six heading levels', async () => {
    const { payloads } = await render([
      h('h1', 'one'),
      h('h2', 'two'),
      h('h3', 'three'),
      h('h4', 'four'),
      h('h5', 'five'),
      h('h6', 'six'),
    ])
    for (const level of [1, 2, 3, 4, 5, 6])
      expect(payloads[0]!.html).toContain(`<h${level}>`)
  })

  it('writes details and summary with a text marker', async () => {
    const { payloads } = await render(
      h('details', h('summary', 'More'), h('p', 'hidden body')),
    )
    expect(payloads[0]!.html).toBe(
      '<details><summary>More</summary><p>hidden body</p></details>',
    )
    expect(payloads[0]!.body).toContain('▸ More')
    expect(payloads[0]!.body).toContain('hidden body')
  })

  it('links channels and renders emoji shortcodes', async () => {
    const { payloads } = await render(
      h(
        'p',
        h('channel', { id: '#general:matrix.test', name: 'general' }),
        ' ',
        h('emoji', { id: 'e-party', name: 'party' }),
      ),
    )
    expect(payloads[0]!.html).toContain(
      '<a href="https://matrix.to/#/#general:matrix.test">general</a>',
    )
    expect(payloads[0]!.body).toContain('general')
    expect(payloads[0]!.body).toContain(':party:')
  })

  it('links a user mention and collects it into m.mentions', async () => {
    const { payloads } = await render(
      h(
        'p',
        h('at', { type: 'user', id: '@alice:matrix.test', name: 'Alice' }),
      ),
    )
    expect(payloads[0]!.html).toContain(
      '<a href="https://matrix.to/#/@alice:matrix.test">Alice</a>',
    )
    expect(payloads[0]!.mentions).toEqual({ user_ids: ['@alice:matrix.test'] })
  })

  it('renders the room mention as @room and sets m.mentions.room', async () => {
    const { payloads } = await render(h('p', h('at', { type: 'all' })))
    expect(payloads[0]!.html).toBe('<p>@room</p>')
    expect(payloads[0]!.mentions).toEqual({ room: true })
  })

  it('passes small print through without a tag', async () => {
    const { payloads } = await render(h('small', 'fine print'))
    expect(payloads[0]!.html).toBe('fine print')
    expect(payloads[0]!.body).toBe('fine print')
  })

  it('reports elements Matrix cannot express as degraded', async () => {
    const { payloads, report } = await render([
      h('p', h('span', { color: 'danger' }, 'colored')),
      h('button', { type: 'action', id: 'btn', onClick: () => {} }, 'Stop'),
      h(
        'button-group',
        h('button', { type: 'link', href: 'https://example.com' }, 'Open'),
      ),
    ])
    expect(report.degraded.map((entry) => entry.tag)).toContain('span')
    expect(report.degraded.map((entry) => entry.tag)).toContain('button')
    expect(report.degraded.map((entry) => entry.tag)).toContain('button-group')
    expect(payloads[0]!.body).toContain('colored')
    expect(payloads[0]!.body).toContain('Stop')
  })
})
