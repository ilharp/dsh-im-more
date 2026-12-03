import type { Context } from '@deepseek-ai/cordis'
import { ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { PrepareContext } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { GROUP_TARGET, hookApi, jsonAnswer, mountMatrix } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A prepare context with deterministic bytes and no cache. */
function prepare(fetch: PrepareContext['fetch']): PrepareContext {
  return {
    target: GROUP_TARGET,
    signal: new AbortController().signal,
    fetch,
    cache: { get: () => undefined, set: () => {} },
  }
}

const bytes = new Uint8Array([1, 2, 3, 4])

describe('upload', () => {
  it('encodes the filename in the upload query', async () => {
    const { ctx, bot } = await mountMatrix({}, { deterministicUpload: false })
    contexts.push(ctx)
    const calls = hookApi(ctx, () =>
      jsonAnswer({ content_uri: 'mxc://matrix.test/m1' }),
    )
    await bot.upload(
      new ResourceRef('file', 'data:x', { name: 'a b&c.txt' }),
      bot.id,
      prepare(async () => ({
        data: bytes,
      })),
    )
    expect(calls[0]!.path).toBe('/_matrix/media/v3/upload')
    expect(calls[0]!.query.get('filename')).toBe('a b&c.txt')
  })

  it('sends the bytes with the resource content type', async () => {
    const { ctx, bot } = await mountMatrix({}, { deterministicUpload: false })
    contexts.push(ctx)
    const calls = hookApi(ctx, () =>
      jsonAnswer({ content_uri: 'mxc://matrix.test/m2' }),
    )
    await bot.upload(
      new ResourceRef('image', 'data:x', { name: 'a.png', mime: 'image/png' }),
      bot.id,
      prepare(async () => ({
        data: bytes,
      })),
    )
    expect(calls[0]!.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(calls[0]!.body as Uint8Array)).toEqual(bytes)
  })

  it('falls back to the fetched name and MIME type', async () => {
    const { ctx, bot } = await mountMatrix({}, { deterministicUpload: false })
    contexts.push(ctx)
    const calls = hookApi(ctx, () =>
      jsonAnswer({ content_uri: 'mxc://matrix.test/m3' }),
    )
    await bot.upload(
      new ResourceRef('file', 'data:x'),
      bot.id,
      prepare(async () => ({
        data: bytes,
        name: 'fetched.bin',
        mime: 'application/octet-stream',
      })),
    )
    expect(calls[0]!.query.get('filename')).toBe('fetched.bin')
    expect(calls[0]!.headers.get('content-type')).toBe(
      'application/octet-stream',
    )
  })

  it('returns the content_uri as key with name, MIME and size in extra', async () => {
    const { ctx, bot } = await mountMatrix({}, { deterministicUpload: false })
    contexts.push(ctx)
    hookApi(ctx, () => jsonAnswer({ content_uri: 'mxc://matrix.test/m4' }))
    const resolved = await bot.upload(
      new ResourceRef('file', 'data:x', {
        name: 'r.pdf',
        mime: 'application/pdf',
      }),
      bot.id,
      prepare(async () => ({ data: bytes })),
    )
    expect(resolved.key).toBe('mxc://matrix.test/m4')
    expect(resolved.extra).toEqual({
      name: 'r.pdf',
      mime: 'application/pdf',
      size: 4,
    })
  })

  it('classifies a 413 as a limit and scopes uploads to the bot', async () => {
    const { ctx, bot } = await mountMatrix({}, { deterministicUpload: false })
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer({ errcode: 'M_TOO_LARGE', error: 'too big' }, { status: 413 }),
    )
    const error = await bot
      .upload(
        new ResourceRef('file', 'data:x'),
        bot.id,
        prepare(async () => ({ data: bytes })),
      )
      .catch((reason: unknown) => reason)
    expect(bot.classify(error)).toMatchObject({
      kind: 'limit',
      published: 'no',
    })
    expect(bot.resourceScope(GROUP_TARGET, 'file')).toBe(bot.id)
  })
})
