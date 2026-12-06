import { h, ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { PrepareContext, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { mediaTypeOf, uploadMedia } from '../src/adapter.ts'
import {
  answering,
  hookApi,
  jsonAnswer,
  mountDingtalk,
  renderMarkdown,
} from './mount.ts'

const target: Target = { chat: { id: 'cid-1', type: 'group' } }

/** A prepare context that hands back fixed bytes the platform never sees. */
function prepareContext(mime: string, name = 'a.bin'): PrepareContext {
  return {
    target,
    signal: new AbortController().signal,
    cache: { get: () => undefined, set: () => undefined },
    fetch: async () => ({
      data: new Uint8Array([1, 2, 3, 4]),
      mime,
      name,
    }),
  }
}

describe('mime to upload type', () => {
  it('maps each family onto the platform type', () => {
    expect(mediaTypeOf('image/png')).toBe('image')
    expect(mediaTypeOf('video/mp4')).toBe('video')
    expect(mediaTypeOf('audio/ogg')).toBe('voice')
    expect(mediaTypeOf('application/pdf')).toBe('file')
    expect(mediaTypeOf(undefined)).toBe('file')
  })
})

describe('media upload', () => {
  it('posts a multipart body with type and media', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/media/upload': () =>
          jsonAnswer({ errcode: 0, errmsg: 'ok', media_id: 'media-1' }),
      }),
    )
    const resolved = await uploadMedia(
      bot,
      new ResourceRef('image', 'https://example.com/pic.png'),
      prepareContext('image/png', 'pic.png'),
    )
    expect(resolved).toEqual({
      key: 'media-1',
      extra: { name: 'pic.png', mime: 'image/png' },
    })
    const call = calls[1]!
    expect(call.path).toBe('/media/upload')
    expect(call.query.get('access_token')).toBe('token-1')
    // The http service rebuilds the body in undici's own FormData class, so the fields are read structurally.
    const form = call.body as { get(name: string): unknown }
    expect(form.get('type')).toBe('image')
    const media = form.get('media') as { name?: string; size?: number }
    expect(media.name).toBe('pic.png')
    expect(media.size).toBe(4)
    await ctx.fiber.dispose()
  })

  it('classifies a refused upload type as invalid', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        '/media/upload': () =>
          jsonAnswer({ errcode: 40004, errmsg: 'invalid media type' }),
      }),
    )
    const failure = await uploadMedia(
      bot,
      new ResourceRef('file', 'https://example.com/a.bin'),
      prepareContext('application/octet-stream'),
    ).catch((error: unknown) => error)
    expect(bot.classify(failure)).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    await ctx.fiber.dispose()
  })

  it('reports a missing media id as an unknown outcome', async () => {
    const { ctx, bot } = await mountDingtalk()
    hookApi(
      ctx,
      answering({
        '/media/upload': () => jsonAnswer({ errcode: 0, errmsg: 'ok' }),
      }),
    )
    const failure = await uploadMedia(
      bot,
      new ResourceRef('image', 'https://example.com/pic.png'),
      prepareContext('image/png'),
    ).catch((error: unknown) => error)
    expect(bot.classify(failure)).toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
    await ctx.fiber.dispose()
  })

  it('uploads a repeated source once per send pipeline', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(
      ctx,
      answering({
        '/one.png': () => new Response(new Uint8Array([1, 2, 3])),
        '/media/upload': () => jsonAnswer({ errcode: 0, media_id: 'media-1' }),
        '/v1.0/robot/groupMessages/send': () =>
          jsonAnswer({ processQueryKey: 'pq-1' }),
      }),
    )
    Reflect.set(
      bot,
      'upload',
      (ref: ResourceRef, _scope: string, ctx: PrepareContext) =>
        uploadMedia(bot, ref, ctx),
    )
    await bot.send(target, [
      h('img', { src: 'https://example.com/one.png' }),
      h('img', { src: 'https://example.com/one.png' }),
    ])
    expect(calls.filter((call) => call.path === '/media/upload')).toHaveLength(
      1,
    )
    await ctx.fiber.dispose()
  })
})

describe('resource scope', () => {
  it('scopes a media id to the bot, because the platform reuses it across chats', async () => {
    const { ctx, bot } = await mountDingtalk()
    expect(bot.resourceScope(target, 'image')).toBe('dingtalk:dingtest')
    expect(
      bot.resourceScope({ chat: { id: 'staff-1', type: 'direct' } }, 'file'),
    ).toBe('dingtalk:dingtest')
    await ctx.fiber.dispose()
  })
})

describe('serialized media payloads', () => {
  it('uses the dry-run key as an opaque media id', async () => {
    const { ctx, bot } = await mountDingtalk()
    const rendered = await bot.render(
      target,
      h('img', { src: 'https://example.com/pic.png' }),
    )
    expect(rendered.payloads).toEqual([
      {
        kind: 'image',
        msgKey: 'sampleImageMsg',
        msgParam: { photoURL: 'dryrun:image:https://example.com/pic.png' },
      },
    ])
    await ctx.fiber.dispose()
  })

  it('fills the file name and its extension type', async () => {
    const rendered = await renderMarkdown(
      h('file', {
        src: 'https://example.com/report.pdf',
        name: 'quarterly.pdf',
      }),
    )
    expect(rendered.payloads[0]).toMatchObject({
      msgKey: 'sampleFile',
      msgParam: {
        fileName: 'quarterly.pdf',
        fileType: 'pdf',
        mediaId: 'dingtalk-media:file:https://example.com/report.pdf',
      },
    })
  })

  it('falls back to `file` when there is neither a name nor a type', async () => {
    const rendered = await renderMarkdown(
      h('file', { src: 'https://example.com/download' }),
    )
    expect(rendered.payloads[0]).toMatchObject({
      msgParam: { fileName: 'file', fileType: 'file' },
    })
  })

  it('carries the duration in milliseconds as a string and the mp4 video type', async () => {
    const rendered = await renderMarkdown([
      h('audio', { src: 'https://example.com/voice.opus', duration: 3000 }),
      h('video', { src: 'https://example.com/clip.mp4', duration: 12_000 }),
    ])
    expect(rendered.payloads).toMatchObject([
      { msgKey: 'sampleAudio', msgParam: { duration: '3000' } },
      {
        msgKey: 'sampleVideo',
        msgParam: { duration: '12000', videoType: 'mp4' },
      },
    ])
  })
})
