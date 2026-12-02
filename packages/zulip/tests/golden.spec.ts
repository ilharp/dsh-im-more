import type { Context } from '@deepseek-ai/cordis'
import {
  expectGolden,
  renderCorpus,
} from '@deepseek-ai/cordis-plugin-im-core/testing'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { mountZulip, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const dir = fileURLToPath(new URL('./goldens', import.meta.url))

describe('payload goldens', () => {
  it('markdown mode payloads match the recorded goldens', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const rendered = await renderCorpus(bot, 'markdown', { target: TARGET })
    expectGolden('markdown', rendered, { dir })
    expect(rendered.length).toBeGreaterThan(0)
  })
})
