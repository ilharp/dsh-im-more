import type { Context } from '@deepseek-ai/cordis'
import { runConformance } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { mountOneBot } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('mode conformance', () => {
  it('segment mode renders every registered element natively', async () => {
    const { ctx, bot } = await mountOneBot()
    contexts.push(ctx)
    const result = await runConformance(bot, 'segment')
    expect(result.problems).toEqual([])
    expect(result.ok).toBe(true)
  })
})
