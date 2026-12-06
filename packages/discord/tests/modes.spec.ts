import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/cordis-plugin-im-core'
import type { Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { mountDiscord } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

type Mounted = Awaited<ReturnType<typeof mountDiscord>>

async function mounted(
  overrides: Parameters<typeof mountDiscord>[0] = {},
): Promise<Mounted> {
  const result = await mountDiscord(overrides)
  contexts.push(result.ctx)
  return result
}

function target(): Target {
  return { chat: { id: '200', type: 'group' } }
}

/** The content of one rendered payload. */
function contentOf(payload: unknown): string {
  const content = (payload as { content?: unknown }).content
  return typeof content === 'string' ? content : ''
}

describe('markdown rendering', () => {
  it('escapes the markdown metacharacters and the mass mentions of plain text', async () => {
    const { bot } = await mounted()
    const result = await bot.render(
      target(),
      h('p', '*a* _b_ ~c~ |d| [e] (f) `g` @everyone @here'),
    )
    expect(contentOf(result.payloads[0])).toBe(
      '\\*a\\* \\_b\\_ \\~c\\~ \\|d\\| \\[e\\] \\(f\\) \\`g\\` \\@everyone \\@here',
    )
  })

  it('separates paragraphs, line breaks, quotes and list items', async () => {
    const { bot } = await mounted()
    const result = await bot.render(target(), [
      h('p', 'first', h('br'), 'second line'),
      h('p', 'next paragraph'),
      h('blockquote', h('p', 'quoted')),
      h('ul', h('li', 'one'), h('li', 'two')),
      h('ol', h('li', 'three')),
    ])
    expect(contentOf(result.payloads[0])).toBe(
      'first\nsecond line\nnext paragraph\n> quoted\n- one\n- two\n0. three',
    )
  })

  it('renders a link with and without the preview suppression', async () => {
    const preview = await mounted()
    const withPreview = await preview.bot.render(
      target(),
      h('p', h('a', { href: 'https://example.com/a' }, 'label')),
    )
    expect(contentOf(withPreview.payloads[0])).toBe(
      '[label](https://example.com/a)',
    )
    const suppressed = await mounted({ linkPreview: false })
    const withoutPreview = await suppressed.bot.render(
      target(),
      h('p', h('a', { href: 'https://example.com/a' }, 'label')),
    )
    expect(contentOf(withoutPreview.payloads[0])).toBe(
      '[label](<https://example.com/a>)',
    )
  })

  it('renders channel references and custom emoji in the native markup', async () => {
    const { bot } = await mounted()
    const result = await bot.render(
      target(),
      h(
        'p',
        h('channel', { id: '200' }),
        ' ',
        h('emoji', { id: '600', name: 'party' }),
      ),
    )
    expect(contentOf(result.payloads[0])).toBe('<#200> <:party:600>')
  })

  it('renders inline code and a fenced block with its language', async () => {
    const { bot } = await mounted()
    const result = await bot.render(target(), [
      h('p', h('code', 'const x = 1')),
      h('pre', { lang: 'ts' }, 'const y = 2'),
    ])
    expect(contentOf(result.payloads[0])).toBe(
      '``const x = 1``\n```ts\nconst y = 2\n```',
    )
  })

  it('degrades headings and tables instead of dropping them', async () => {
    const { bot } = await mounted()
    const result = await bot.render(target(), [
      h('h1', 'Title'),
      h(
        'table',
        h('tr', h('th', 'Name'), h('th', 'Qty')),
        h('tr', h('td', 'apple'), h('td', '3')),
      ),
    ])
    const content = contentOf(result.payloads[0])
    expect(content).toContain('**Title**')
    expect(content).toContain('apple')
    expect(result.report.degraded.some((entry) => entry.tag === 'h1')).toBe(
      true,
    )
    expect(result.report.degraded.some((entry) => entry.tag === 'table')).toBe(
      true,
    )
  })

  it('refuses a draft with no content, no attachment and no component', async () => {
    const { bot } = await mounted()
    const error = await bot
      .render(target(), [])
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('limit')
    expect((error as { message?: string }).message).toContain('needs content')
  })

  it('refuses a component id the platform cannot carry instead of truncating it', async () => {
    const { bot } = await mounted()
    const error = await bot
      .render(target(), [
        h(
          'button',
          { type: 'action', id: 'b'.repeat(101), onClick: () => {} },
          'Too long',
        ),
      ])
      .catch((reason: unknown) => reason)
    expect((error as { kind?: string }).kind).toBe('limit')
    expect((error as { message?: string }).message).toContain(
      '1–100 characters',
    )
  })

  it('keeps the themed button style', async () => {
    const { bot } = await mounted()
    const result = await bot.render(
      target(),
      h(
        'button',
        { type: 'action', id: 'btn', theme: 'danger', onClick: () => {} },
        'Delete',
      ),
    )
    const rows = (
      result.payloads[0] as {
        components?: { components: { style: number }[] }[]
      }
    ).components!
    // DANGER is style 4.
    expect(rows[0]!.components[0]!.style).toBe(4)
  })

  it('degrades a multiple select to text and reports the lost interaction', async () => {
    const { bot } = await mounted()
    const result = await bot.render(
      target(),
      h(
        'select',
        { id: 'sel-tags', multiple: true, onSelect: () => {} },
        h('option', { value: 'a' }, 'Alpha'),
        h('option', { value: 'b' }, 'Beta'),
      ),
    )
    expect(contentOf(result.payloads[0])).toContain('Alpha')
    expect(
      result.report.degraded.some(
        (entry) => entry.tag === 'select' && entry.variant === 'multiple',
      ),
    ).toBe(true)
    expect(
      result.report.dropped.some((entry) => entry.what.startsWith('select:')),
    ).toBe(true)
  })

  it('splits a long body into messages and keeps the components on the last one', async () => {
    const { bot } = await mounted()
    const result = await bot.render(target(), [
      h('p', 'a'.repeat(2_500)),
      h('button', { type: 'action', id: 'btn', onClick: () => {} }, 'Press'),
    ])
    expect(result.payloads).toHaveLength(2)
    expect(
      (result.payloads[0] as { components?: unknown }).components,
    ).toBeUndefined()
    expect(
      (result.payloads[1] as { components?: unknown }).components,
    ).toBeDefined()
  })

  it('carries the quote of the first part only', async () => {
    const { bot } = await mounted()
    const result = await bot.render(target(), [
      h('quote', { id: '900' }),
      h('p', 'a'.repeat(2_500)),
    ])
    expect((result.payloads[0] as { replyTo?: string }).replyTo).toBe('900')
    expect((result.payloads[1] as { replyTo?: string }).replyTo).toBeUndefined()
  })
})
