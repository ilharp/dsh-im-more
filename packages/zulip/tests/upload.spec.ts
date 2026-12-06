import type { Context } from '@deepseek-ai/cordis'
import {
  h,
  MemoryResourceCache,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type {
  PrepareContext,
  ResourceKind,
  ResourceMeta,
} from '@deepseek-ai/cordis-plugin-im-core'
import { renderContent } from '@deepseek-ai/cordis-plugin-im-core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyZulipError, mediaLabel, uploadMedia } from '../src/adapter.ts'
import { answering, hookApi, jsonAnswer, mountZulip, TARGET } from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A prepare context whose fetch returns fixed bytes. */
function prepareContext(fetched: {
  data: Uint8Array
  name?: string
  mime?: string
}): PrepareContext {
  const controller = new AbortController()
  return {
    target: TARGET,
    signal: controller.signal,
    fetch: async () => fetched,
    cache: new MemoryResourceCache(),
  }
}

/** Mount and record uploads. */
async function mountUpload() {
  const mounted = await mountZulip()
  contexts.push(mounted.ctx)
  let next = 1
  const calls = hookApi(
    mounted.ctx,
    answering({
      '/api/v1/user_uploads': () =>
        jsonAnswer({
          result: 'success',
          uri: `/user_uploads/1/ab/cd/file-${next++}.png`,
        }),
    }),
  )
  return { ...mounted, calls }
}

/** The uploaded file of one multipart call. */
function uploaded(call: ApiCall): {
  name?: string
  type?: string
  text(): Promise<string>
} {
  const form = call.body as { get(name: string): unknown }
  return form.get('file') as {
    name?: string
    type?: string
    text(): Promise<string>
  }
}

const ref = (
  src: string,
  kind: ResourceKind = 'image',
  meta: ResourceMeta = {},
) => new ResourceRef(kind, src, meta)

describe('outbound uploads', () => {
  it('uploads with the declared name, MIME type and the field name file', async () => {
    const { bot, calls } = await mountUpload()
    const resolved = await uploadMedia(
      { request: bot.request },
      ref('https://example.com/media/a.png', 'image', {
        name: 'shot.png',
        mime: 'image/png',
      }),
      prepareContext({
        data: new TextEncoder().encode('bytes'),
        name: 'fallback.png',
        mime: 'image/jpeg',
      }),
    )
    expect(resolved).toEqual({
      key: '/user_uploads/1/ab/cd/file-1.png',
      extra: { name: 'shot.png', mime: 'image/png' },
    })
    expect(calls[0]!.path).toBe('/api/v1/user_uploads')
    expect(uploaded(calls[0]!).name).toBe('shot.png')
    expect(uploaded(calls[0]!).type).toBe('image/png')
    expect(await uploaded(calls[0]!).text()).toBe('bytes')
  })

  it('falls back to the fetched name and MIME type', async () => {
    const { bot, calls } = await mountUpload()
    await uploadMedia(
      { request: bot.request },
      ref('https://example.com/media/a.png'),
      prepareContext({
        data: new TextEncoder().encode('x'),
        name: 'from-fetch.png',
        mime: 'image/webp',
      }),
    )
    expect(uploaded(calls[0]!).name).toBe('from-fetch.png')
    expect(uploaded(calls[0]!).type).toBe('image/webp')
  })

  it('names an attachment with neither name nor mime after its kind', async () => {
    const { bot, calls } = await mountUpload()
    await uploadMedia(
      { request: bot.request },
      ref('https://example.com/media/a', 'file'),
      prepareContext({ data: new TextEncoder().encode('x') }),
    )
    expect(uploaded(calls[0]!).name).toBe('zulip-file')
  })

  it('links the uploaded uri from the message body', async () => {
    const { bot } = await mountUpload()
    bot.upload = async (reference, _scope, context) =>
      uploadMedia({ request: bot.request }, reference, context)
    const rendered = await renderContent(
      bot,
      h(
        'p',
        'see ',
        h('img', { src: 'https://example.com/media/a.png', alt: 'shot' }),
      ),
      {
        target: TARGET,
        mode: bot.modes.markdown,
        cache: new MemoryResourceCache(),
      },
    )
    const content = (rendered.payloads[0] as { content: string }).content
    expect(content).toBe('see [shot](/user_uploads/1/ab/cd/file-1.png)')
  })

  it('classifies an upload refusal as a certain failure', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    hookApi(
      ctx,
      answering({
        '/api/v1/user_uploads': () =>
          jsonAnswer(
            { result: 'error', msg: 'File too large', code: 'BAD_REQUEST' },
            { status: 400 },
          ),
      }),
    )
    const error = await uploadMedia(
      { request: bot.request },
      ref('https://example.com/media/a.png'),
      prepareContext({ data: new TextEncoder().encode('x') }),
    ).catch((failure: unknown) => failure)
    expect(classifyZulipError(error)).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('scopes uploads to the bot and uploads a repeated source once', async () => {
    const { bot, calls } = await mountUpload()
    bot.upload = async (reference, _scope, context) =>
      uploadMedia({ request: bot.request }, reference, context)
    expect(bot.resourceScope(TARGET, 'image')).toBe(bot.id)
    await renderContent(
      bot,
      h(
        'p',
        h('img', { src: 'https://example.com/media/same.png' }),
        h('img', { src: 'https://example.com/media/same.png' }),
      ),
      {
        target: TARGET,
        mode: bot.modes.markdown,
        cache: new MemoryResourceCache(),
      },
    )
    expect(calls.length).toBe(1)
  })
})

describe('attachment labels', () => {
  it('prefers the declared name, then the alt text, then the source file name', () => {
    expect(
      mediaLabel(
        h('file', {
          src: 'https://example.com/a/report.pdf',
          name: 'report.pdf',
        }),
      ),
    ).toBe('report.pdf')
    expect(
      mediaLabel(
        h('img', { src: 'https://example.com/a/pic.png', alt: 'a picture' }),
      ),
    ).toBe('a picture')
    expect(
      mediaLabel(h('file', { src: 'https://example.com/a/data.bin' })),
    ).toBe('data.bin')
  })
})
