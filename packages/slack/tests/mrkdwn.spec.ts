import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { escape, parseMrkdwn, unescape } from '../src/adapter.ts'
import type { SlackRun } from '../src/adapter.ts'
import {
  assembleDraft,
  renderRuns,
  splitRuns,
  visibleLength,
} from '../src/modes/shared.ts'
import { hookApi, jsonAnswer, mountSlack } from './mount.ts'
import type { ApiCall } from './mount.ts'

const BOLD: SlackRun['marks'] = [{ kind: 'bold' }]

/** Answer every Web API call with an accepted text message and record the calls. */
function hookText(ctx: Context): ApiCall[] {
  return hookApi(ctx, () =>
    jsonAnswer({ ok: true, channel: 'C1', ts: '1750000000.000100' }),
  )
}

describe('mrkdwn escaping', () => {
  it('puts an invisible separator before every markup character', () => {
    expect(escape('*bold* _italic_ ~strike~ `code`')).toBe(
      '\u200B*bold\u200B* \u200B_italic\u200B_ \u200B~strike\u200B~ \u200B`code\u200B`',
    )
    expect(escape('plain text stays plain')).toBe('plain text stays plain')
  })

  it('does not escape a character twice', () => {
    const once = escape('a *b* c')
    expect(once).toBe('a \u200B*b\u200B* c')
    expect(escape(once)).toBe(once)
  })

  it('breaks up @everyone and @here so they cannot notify', () => {
    expect(escape('@everyone and @here')).toBe(
      '@\u200Beveryone and @\u200Bhere',
    )
  })

  it('stops a leading > from starting a quoted block', () => {
    expect(escape('> quoted')).toBe('\u200A&gt; quoted')
    // Only the start of the text is a quote marker, so an inner `>` is left alone.
    expect(escape('a > b')).toBe('a > b')
  })

  it('neutralizes angle brackets so text cannot become a control sequence', () => {
    expect(escape('<@U123> and <https://example.com|x>')).toBe(
      '&lt;@U123&gt; and &lt;https://example.com|x&gt;',
    )
  })

  it('restores what escape changed', () => {
    const source = '> *bold* _i_ ~s~ `c` @everyone @here'
    expect(unescape(escape(source))).toBe(source)
  })
})

describe('mrkdwn parsing', () => {
  it('decodes a user mention and a channel reference', () => {
    expect(parseMrkdwn('hi <@U123> in <#C456>')).toMatchObject([
      { type: 'text', attrs: { content: 'hi ' } },
      { type: 'at', attrs: { type: 'user', id: 'U123' } },
      { type: 'text', attrs: { content: ' in ' } },
      { type: 'channel', attrs: { id: 'C456' } },
    ])
  })

  it('decodes broadcast mentions', () => {
    expect(parseMrkdwn('<!here> <!channel> <!everyone>')).toMatchObject([
      { type: 'at', attrs: { type: 'here' } },
      { type: 'text', attrs: { content: ' ' } },
      { type: 'at', attrs: { type: 'all' } },
      { type: 'text', attrs: { content: ' ' } },
      { type: 'at', attrs: { type: 'all' } },
    ])
  })

  it('decodes an emoji name', () => {
    expect(parseMrkdwn('done :tada:')).toMatchObject([
      { type: 'text', attrs: { content: 'done ' } },
      { type: 'emoji', attrs: { id: 'tada', name: 'tada' } },
    ])
  })

  it('decodes a labeled link and a bare URL', () => {
    expect(
      parseMrkdwn('<https://example.com|the docs> and <https://example.com/x>'),
    ).toMatchObject([
      {
        type: 'a',
        attrs: { href: 'https://example.com' },
        children: [{ type: 'text', attrs: { content: 'the docs' } }],
      },
      { type: 'text', attrs: { content: ' and ' } },
      { type: 'a', attrs: { href: 'https://example.com/x' } },
    ])
  })

  it('keeps an unknown control sequence as text', () => {
    expect(parseMrkdwn('a <!subteam^S123> b')).toMatchObject([
      { type: 'text', attrs: { content: 'a ' } },
      { type: 'text', attrs: { content: '<!subteam^S123>' } },
      { type: 'text', attrs: { content: ' b' } },
    ])
  })
})

describe('message splitting', () => {
  it('keeps every chunk within the visible character limit', () => {
    const runs: SlackRun[] = [{ text: 'x'.repeat(25), marks: [] }]
    const chunks = splitRuns(runs, 10)
    expect(chunks).toHaveLength(3)
    expect(chunks.map(visibleLength)).toEqual([10, 10, 5])
  })

  it('closes a mark at the cut and reopens it in the next chunk', () => {
    const runs: SlackRun[] = [
      { text: 'a'.repeat(10) + 'b'.repeat(10), marks: BOLD },
    ]
    const chunks = splitRuns(runs, 8)
    expect(chunks.map(renderRuns)).toEqual([
      `*${'a'.repeat(8)}*`,
      '*aabbbbbb*',
      '*bbbb*',
    ])
  })

  it('prefers a line break and loses no character', () => {
    const source = `${'word '.repeat(10)}\n${'long'.repeat(500)}`
    const runs: SlackRun[] = [{ text: source, marks: [] }]
    const chunks = splitRuns(runs, 100)
    expect(chunks.map(renderRuns).join('')).toBe(source)
    expect(
      chunks[0]!
        .map((run) => run.text)
        .join('')
        .endsWith('\n'),
    ).toBe(true)
    for (const chunk of chunks) {
      expect(visibleLength(chunk)).toBeLessThanOrEqual(100)
    }
  })
})

describe('body assembly', () => {
  it('renders a zero-width body when the content is empty', async () => {
    const { ctx, bot } = await mountSlack()
    const calls = hookText(ctx)
    await bot.send({ chat: { id: 'C1', type: 'group' } }, [])
    expect(JSON.parse(calls[0]!.body as string)).toMatchObject({
      text: '\u2060',
    })
    await ctx.fiber.dispose()
  })

  it('splits a long paragraph into several messages', () => {
    const drafts = assembleDraft([
      { type: 'text', run: { text: 'y'.repeat(4_500), marks: [] } },
    ])
    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({ type: 'text' })
  })
})
