import type { Context } from '@deepseek-ai/cordis'
import { ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { PrepareContext, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { mountMilky } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mounted() {
  const mounted = await mountMilky()
  contexts.push(mounted.ctx)
  return mounted
}

const target: Target = { chat: { id: 'group:123456', type: 'group' } }

/** A prepare context whose byte fetch records what it was asked for. */
function prepareContext(fetched: string[]): PrepareContext {
  return {
    target,
    signal: new AbortController().signal,
    cache: { get: () => undefined, set: () => {} },
    fetch: async (src) => {
      fetched.push(src)
      return {
        data: new TextEncoder().encode('bytes'),
        name: 'fetched.bin',
        mime: 'application/octet-stream',
      }
    },
  }
}

describe('media source normalization', () => {
  it('passes an http(s) source through without fetching it', async () => {
    const { bot } = await mounted()
    const fetched: string[] = []
    const resolved = await bot.upload(
      new ResourceRef('image', 'https://example.com/i.png'),
      bot.id,
      prepareContext(fetched),
    )
    expect(resolved.key).toBe('https://example.com/i.png')
    expect(fetched).toEqual([])
  })

  it('passes a file: source through untouched', async () => {
    const { bot } = await mounted()
    const fetched: string[] = []
    const resolved = await bot.upload(
      new ResourceRef('file', 'file:///tmp/report.pdf', { name: 'report.pdf' }),
      bot.id,
      prepareContext(fetched),
    )
    expect(resolved.key).toBe('file:///tmp/report.pdf')
    expect(fetched).toEqual([])
  })

  it('passes a base64: source through untouched', async () => {
    const { bot } = await mounted()
    const fetched: string[] = []
    const resolved = await bot.upload(
      new ResourceRef('image', 'base64://aGVsbG8='),
      bot.id,
      prepareContext(fetched),
    )
    expect(resolved.key).toBe('base64://aGVsbG8=')
    expect(fetched).toEqual([])
  })

  it('rewrites a base64 data: URL without decoding or fetching it', async () => {
    const { bot } = await mounted()
    const fetched: string[] = []
    const resolved = await bot.upload(
      new ResourceRef('image', 'data:image/png;base64,aGVsbG8='),
      bot.id,
      prepareContext(fetched),
    )
    expect(resolved.key).toBe('base64://aGVsbG8=')
    expect(fetched).toEqual([])
  })

  it('fetches a non-base64 data: URL and encodes its bytes', async () => {
    const { bot } = await mounted()
    const fetched: string[] = []
    const resolved = await bot.upload(
      new ResourceRef('image', 'data:text/plain,hello'),
      bot.id,
      prepareContext(fetched),
    )
    expect(fetched).toEqual(['data:text/plain,hello'])
    expect(resolved.key).toBe(
      `base64://${Buffer.from('bytes').toString('base64')}`,
    )
  })

  it('fetches a satori: source and keeps the fetched name', async () => {
    const { bot } = await mounted()
    const fetched: string[] = []
    const resolved = await bot.upload(
      new ResourceRef('audio', 'satori:milky/10001/resources/abc'),
      bot.id,
      prepareContext(fetched),
    )
    expect(fetched).toEqual(['satori:milky/10001/resources/abc'])
    expect(resolved.key).toBe(
      `base64://${Buffer.from('bytes').toString('base64')}`,
    )
    expect(resolved.extra).toEqual({ name: 'fetched.bin' })
  })

  it('refuses a source the protocol cannot read', async () => {
    const { bot } = await mounted()
    await expect(
      bot.upload(
        new ResourceRef('image', 'ftp://example.com/i.png'),
        bot.id,
        prepareContext([]),
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('applies no inline size limit', async () => {
    const { bot } = await mounted()
    const payload = 'A'.repeat(2 * 1024 * 1024)
    const resolved = await bot.upload(
      new ResourceRef('image', `data:image/png;base64,${payload}`),
      bot.id,
      prepareContext([]),
    )
    expect(resolved.key).toBe(`base64://${payload}`)
  })

  it('scopes the prepare cache per bot', async () => {
    const { bot } = await mounted()
    expect(bot.resourceScope(target, 'image')).toBe(bot.id)
    expect(bot.resourceScope(target, 'file')).toBe(bot.id)
  })
})
