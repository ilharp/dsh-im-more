import type { Context } from '@deepseek-ai/cordis'
import {
  expectGolden,
  renderCorpus,
} from '@deepseek-ai/cordis-plugin-im-core/testing'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { mountMail } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const dir = fileURLToPath(new URL('./goldens', import.meta.url))

/** One direct chat, so the golden shows a real address instead of the testkit's generic chat id. */
const target = {
  chat: { id: 'private:alice@example.org', type: 'direct' as const },
}

describe('payload goldens', () => {
  it('html mode payloads match the recorded goldens', async () => {
    const { ctx, bot } = await mountMail()
    contexts.push(ctx)
    const rendered = await renderCorpus(bot, 'html', { target })
    expectGolden('html', rendered, { dir })
    expect(rendered.length).toBeGreaterThan(0)
  })
})
