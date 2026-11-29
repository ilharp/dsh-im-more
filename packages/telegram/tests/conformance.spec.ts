import type { Context } from '@deepseek-ai/cordis'
import { runConformance } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { mountTelegram } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

describe('mode conformance', () => {
  it('html mode renders every registered element natively', async () => {
    const { ctx, bot } = await mountTelegram()
    contexts.push(ctx)
    const result = await runConformance(bot, 'html')
    expect(result.problems).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('plain mode renders every registered element natively', async () => {
    const { ctx, bot } = await mountTelegram()
    contexts.push(ctx)
    const result = await runConformance(bot, 'plain')
    expect(result.problems).toEqual([])
    expect(result.ok).toBe(true)
  })
})
