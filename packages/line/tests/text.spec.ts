import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import type { PushMessageRequest } from '../src/types/index.ts'
import { LINE_LIMITS, splitText } from '../src/modes/shared.ts'
import { messagesOf, mountLine, renderText, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Answer every push with one message id and record the body. */
function stubPush(bot: Awaited<ReturnType<typeof mountLine>>['bot']) {
  const pushes: PushMessageRequest[] = []
  bot.internal.pushMessage = async (body) => {
    pushes.push(body)
    return { sentMessages: [{ id: 'sent-1' }] }
  }
  return pushes
}

/** One image of the fixture. */
function image(index: number) {
  return h('img', { src: `https://example.com/${index}.png` })
}

describe('text rendering', () => {
  it('sends text verbatim, without escaping markup characters', async () => {
    const rendered = await renderText(h('p', 'a*b_c~d`e'))
    expect(messagesOf(rendered)[0]).toEqual({
      type: 'text',
      text: 'a*b_c~d`e',
    })
  })

  it('renders a hard line break as a newline', async () => {
    const rendered = await renderText(h('p', 'first', h('br'), 'second'))
    expect(messagesOf(rendered)[0]?.text).toBe('first\nsecond')
  })

  it('separates paragraphs with a blank line', async () => {
    const rendered = await renderText([h('p', 'one'), h('p', 'two')])
    expect(messagesOf(rendered)[0]?.text).toBe('one\n\ntwo')
  })

  it('cuts an over-long text at a paragraph boundary', async () => {
    const body = `${'a'.repeat(4_998)}\n\n${'b'.repeat(10)}`
    const rendered = await renderText(h('p', body))
    const messages = messagesOf(rendered)
    expect(messages).toHaveLength(2)
    expect(String(messages[0]?.text)).toHaveLength(5_000)
    expect(String(messages[0]?.text).endsWith('\n\n')).toBe(true)
    expect(messages[1]?.text).toBe('b'.repeat(10))
  })

  it('cuts at a line break when no paragraph boundary fits', async () => {
    const body = `${'a'.repeat(4_995)}\n${'b'.repeat(20)}`
    const rendered = await renderText(h('p', body))
    const messages = messagesOf(rendered)
    expect(messages).toHaveLength(2)
    expect(String(messages[0]?.text).endsWith('\n')).toBe(true)
  })

  it('cuts at a space when the text has neither paragraphs nor lines', async () => {
    const body = `${'a'.repeat(4_990)} ${'b'.repeat(30)}`
    const rendered = await renderText(h('p', body))
    const messages = messagesOf(rendered)
    expect(messages).toHaveLength(2)
    expect(String(messages[0]?.text).endsWith(' ')).toBe(true)
  })

  it('counts UTF-16 code units and never splits a surrogate pair', async () => {
    const body = `${'a'.repeat(4_999)}${'😀'.repeat(10)}`
    const rendered = await renderText(h('p', body))
    const messages = messagesOf(rendered)
    const chunks = messages.map((message) => String(message.text))
    expect(chunks.join('')).toBe(body)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(LINE_LIMITS.text)
      const last = chunk.charCodeAt(chunk.length - 1)
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    }
  })

  it('keeps a text of exactly the platform limit in one message', async () => {
    const rendered = await renderText(h('p', 'a'.repeat(5_000)))
    expect(messagesOf(rendered)).toHaveLength(1)
  })

  it('splits one over-long text into several message objects', async () => {
    const rendered = await renderText(h('p', 'a'.repeat(5_001)))
    const messages = messagesOf(rendered)
    expect(messages).toHaveLength(2)
    expect(messages[0]?.text).toBe('a'.repeat(5_000))
    expect(messages[1]?.text).toBe('a')
  })

  it('sends at most five message objects per request', async () => {
    const rendered = await renderText([1, 2, 3, 4, 5, 6].map(image))
    expect(rendered.payloads).toHaveLength(2)
    expect(messagesOf(rendered)).toHaveLength(6)
    expect(
      rendered.payloads.map(
        (payload) => (payload as { messages: unknown[] }).messages.length,
      ),
    ).toEqual([5, 1])
  })

  it('turns more than two requests of media into more parts', async () => {
    const rendered = await renderText(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(image),
    )
    expect(rendered.payloads).toHaveLength(3)
    expect(
      rendered.payloads.map(
        (payload) => (payload as { messages: unknown[] }).messages.length,
      ),
    ).toEqual([5, 5, 1])
  })

  it('cuts text without losing a character', () => {
    const samples = [
      'x'.repeat(12_000),
      'word '.repeat(3_000),
      `para\n\n${'y'.repeat(50)}\n`.repeat(400),
      '😀'.repeat(6_000),
    ]
    for (const sample of samples) {
      const chunks = splitText(sample, LINE_LIMITS.text)
      expect(chunks.join('')).toBe(sample)
      expect(chunks.every((chunk) => chunk.length <= LINE_LIMITS.text)).toBe(
        true,
      )
    }
  })

  it('leaves text inside the limit alone', () => {
    expect(splitText('short', 5_000)).toEqual(['short'])
  })

  it('splits a text run around media and reports the media as moved', async () => {
    const rendered = await renderText(
      h('p', 'before', h('img', { src: 'https://example.com/a.png' }), 'after'),
    )
    const messages = messagesOf(rendered)
    expect(messages.map((message) => message.type)).toEqual([
      'text',
      'image',
      'text',
    ])
    expect(messages[0]?.text).toBe('before')
    expect(messages[2]?.text).toBe('after')
    expect(rendered.report.moved).toEqual([
      expect.objectContaining({ tag: 'img', reason: 'line-media-split' }),
    ])
  })

  it('refuses more quick reply items than the platform accepts', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    ctx.on('http/fetch', () => {
      throw new Error('a refused draft must not be sent')
    })
    const buttons = Array.from({ length: 14 }, (_, index) =>
      h('button', { type: 'action', id: `btn-${index}` }, `Button ${index}`),
    )
    await expect(
      bot.send(TARGET, [h('p', 'choose'), h('button-group', ...buttons)]),
    ).rejects.toMatchObject({ kind: 'limit', published: 'no' })
  })

  it('refuses a request body over the platform limit before sending', async () => {
    const { ctx, bot } = await mountLine()
    contexts.push(ctx)
    ctx.on('http/fetch', () => {
      throw new Error('a refused draft must not be sent')
    })
    const src = `https://example.com/${'a'.repeat(2 * 1024 * 1024)}`
    await expect(bot.send(TARGET, h('img', { src }))).rejects.toMatchObject({
      kind: 'limit',
      published: 'no',
    })
  })

  it('does not count a staged source as request body', async () => {
    const { ctx, bot } = await mountLine({}, { realUpload: true })
    contexts.push(ctx)
    const pushes = stubPush(bot)
    // The request carries the short public URL, so the megabytes of the source must not trip the body limit.
    const src = `data:image/png;base64,${'A'.repeat(3 * 1024 * 1024)}`
    await bot.send(TARGET, h('img', { src }))
    expect(pushes).toHaveLength(1)
  })
})
