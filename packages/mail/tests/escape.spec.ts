import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/satori-element'
import type { Fragment } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import type { MailPayload } from '../src/adapter.ts'
import { mountMail, renderWith } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Render one tree and return its single payload. */
async function payloadOf(content: Fragment): Promise<MailPayload> {
  const { ctx, bot } = await mountMail()
  contexts.push(ctx)
  const rendered = await renderWith(bot, content)
  expect(rendered.payloads).toHaveLength(1)
  return rendered.payloads[0] as MailPayload
}

describe('HTML escaping', () => {
  it('escapes & before < and >', async () => {
    const payload = await payloadOf('A & B < C > D')
    expect(payload.html).toBe('<pre><p>A &amp; B &lt; C &gt; D</p></pre>')
  })

  it('escapes a double quote in an href', async () => {
    const payload = await payloadOf(
      h('a', { href: 'https://e.test/?q="x"' }, 'label'),
    )
    expect(payload.html).toContain('href="https://e.test/?q=&quot;x&quot;"')
  })

  it('quotes the href attribute', async () => {
    const payload = await payloadOf(
      h('a', { href: 'https://e.test/x' }, 'label'),
    )
    expect(payload.html).toContain('<a href="https://e.test/x">label</a>')
  })

  it('leaves the plain-text part unescaped', async () => {
    const payload = await payloadOf('a < b & c')
    expect(payload.text).toContain('a < b & c')
    expect(payload.text).not.toContain('&lt;')
  })

  it('escapes a text node exactly once', async () => {
    const payload = await payloadOf('AT&T')
    expect(payload.html).toContain('AT&amp;T')
    expect(payload.html).not.toContain('AT&amp;amp;T')
  })

  it('keeps an already escaped entity escaped', async () => {
    const payload = await payloadOf('&amp;')
    expect(payload.html).toContain('&amp;amp;')
    expect(payload.text).toContain('&amp;')
  })

  it('escapes both parts of a mailto mention', async () => {
    const payload = await payloadOf(
      h('at', { type: 'user', id: 'a&b@example.org' }),
    )
    expect(payload.html).toContain('href="mailto:a&amp;b@example.org"')
    expect(payload.html).toContain('@a&amp;b@example.org')
    expect(payload.text).toBe('@a&b@example.org\n\n')
  })
})
