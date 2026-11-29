import { describe, expect, it } from 'vitest'
import { splitHtml, visibleLength } from '../src/modes/shared.ts'

describe('HTML text splitting', () => {
  it('counts only visible characters', () => {
    expect(visibleLength('<b>hi</b> &amp; bye')).toBe(8)
  })

  it('closes and reopens inline tags at cuts', () => {
    const text = 'a'.repeat(5_000)
    const chunks = splitHtml(`<b>${text}</b>`, 4_096)
    expect(chunks).toHaveLength(2)
    for (const chunk of chunks) {
      expect(chunk.startsWith('<b>')).toBe(true)
      expect(chunk.endsWith('</b>')).toBe(true)
      expect(visibleLength(chunk)).toBeLessThanOrEqual(4_096)
    }
    expect(chunks.join('').replaceAll('<b>', '').replaceAll('</b>', '')).toBe(
      text,
    )
  })
})
