import type { Context } from '@deepseek-ai/cordis'
import {
  expectGolden,
  renderCorpus,
} from '@deepseek-ai/cordis-plugin-im-core/testing'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { GROUP_TARGET, mountMatrix } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const dir = fileURLToPath(new URL('./goldens', import.meta.url))

describe('payload goldens', () => {
  it('html mode payloads match the recorded goldens', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const rendered = await renderCorpus(bot, 'html', { target: GROUP_TARGET })
    expectGolden('html', rendered, { dir })
    expect(rendered.length).toBeGreaterThan(0)
  })
})
