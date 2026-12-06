import { h } from '@deepseek-ai/satori-element'
import { describe, expect, it } from 'vitest'
import { splitText, WHATSAPP_LIMITS } from '../src/adapter.ts'
import { mountWhatsapp, payloadsOf, renderText } from './mount.ts'

describe('text splitting', () => {
  it('does not split text that fits', async () => {
    const rendered = await renderText(h('p', 'a'.repeat(4_000)))
    expect(payloadsOf(rendered)).toHaveLength(1)
    expect(rendered.report.split).toBe(0)
  })

  it('cuts at a paragraph boundary first', () => {
    const text = `${'a'.repeat(2_000)}\n\n${'b'.repeat(3_000)}`
    const chunks = splitText(text, WHATSAPP_LIMITS.text)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]!.endsWith('\n\n')).toBe(true)
    expect(chunks.join('')).toBe(text)
  })

  it('cuts at a space when the window holds no line break', () => {
    const text = `${'x'.repeat(4_000)} ${'y'.repeat(500)}`
    const chunks = splitText(text, WHATSAPP_LIMITS.text)
    expect(chunks[0]!.endsWith(' ')).toBe(true)
    expect(chunks.join('')).toBe(text)
  })

  it('never splits a surrogate pair', () => {
    const text = `${'a'.repeat(WHATSAPP_LIMITS.text - 1)}😀${'b'.repeat(10)}`
    const chunks = splitText(text, WHATSAPP_LIMITS.text)
    expect(chunks[0]).toHaveLength(WHATSAPP_LIMITS.text - 1)
    expect(chunks.join('')).toBe(text)
    for (const chunk of chunks) {
      const last = chunk.charCodeAt(chunk.length - 1)
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    }
  })

  it('reports one extra part per cut and declares the character bound', async () => {
    const { ctx, bot } = await mountWhatsapp()
    try {
      expect(bot.modes.text.limits['limit.text.chars']).toBe(
        WHATSAPP_LIMITS.text,
      )
    } finally {
      await ctx.fiber.dispose()
    }
    const rendered = await renderText(h('p', 'a'.repeat(5_000)))
    expect(payloadsOf(rendered)).toHaveLength(2)
    expect(rendered.report.split).toBe(1)
  })
})
