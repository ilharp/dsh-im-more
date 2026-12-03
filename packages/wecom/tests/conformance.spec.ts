import type { Context } from '@deepseek-ai/cordis'
import { runConformance } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { mountWecom, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('mode conformance', () => {
  it('markdown mode renders every registered element natively', async () => {
    const { ctx, bot } = await mountWecom()
    contexts.push(ctx)
    const result = await runConformance(bot, 'markdown', { target: TARGET })
    expect(result.problems).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.cases).toBeGreaterThan(0)
  })
})
