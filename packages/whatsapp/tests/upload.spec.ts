import type { Context } from '@deepseek-ai/cordis'
import {
  MemoryResourceCache,
  ResourceRef as Ref,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { PrepareContext } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it } from 'vitest'
import { WhatsappApiError } from '../src/adapter.ts'
import { mountWhatsapp, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** One prepare context whose bytes, MIME and name are fixed. */
function prepareContext(
  options: { mime?: string; name?: string } = {},
): PrepareContext {
  return {
    target: TARGET,
    signal: new AbortController().signal,
    fetch: async () => ({
      data: new Uint8Array([1, 2, 3]),
      ...(options.mime === undefined ? {} : { mime: options.mime }),
      ...(options.name === undefined ? {} : { name: options.name }),
    }),
    cache: new MemoryResourceCache(),
  }
}

/** Replace the upload endpoint with a recorder answering one media id. */
function stubUpload(bot: Awaited<ReturnType<typeof mountWhatsapp>>['bot']) {
  const forms: FormData[] = []
  bot.internal.uploadMedia = async (_selfId, form) => {
    forms.push(form)
    return { id: 'media-9' }
  }
  return forms
}

describe('media upload', () => {
  it('posts the three documented form fields', async () => {
    const { ctx, bot } = await mountWhatsapp({}, { realUpload: true })
    contexts.push(ctx)
    const forms = stubUpload(bot)
    await bot.upload(
      new Ref('image', 'https://example.com/a.png'),
      bot.id,
      prepareContext({ mime: 'image/png', name: 'a.png' }),
    )
    const form = forms[0]!
    expect(form.get('type')).toBe('image/png')
    expect(form.get('messaging_product')).toBe('whatsapp')
    const file = form.get('file')
    expect(file).toBeInstanceOf(Blob)
    expect((file as File).name).toBe('a.png')
  })

  it('falls back to the name "file" when the source names none', async () => {
    const { ctx, bot } = await mountWhatsapp({}, { realUpload: true })
    contexts.push(ctx)
    const forms = stubUpload(bot)
    await bot.upload(
      new Ref('file', 'data:application/pdf;base64,AA=='),
      bot.id,
      prepareContext({ mime: 'application/pdf' }),
    )
    expect((forms[0]!.get('file') as File).name).toBe('file')
  })

  it('returns the media id as the key with its metadata', async () => {
    const { ctx, bot } = await mountWhatsapp({}, { realUpload: true })
    contexts.push(ctx)
    stubUpload(bot)
    const resolved = await bot.upload(
      new Ref('video', 'https://example.com/clip.mp4'),
      bot.id,
      prepareContext({ mime: 'video/mp4', name: 'clip.mp4' }),
    )
    expect(resolved).toEqual({
      key: 'media-9',
      extra: { name: 'clip.mp4', mime: 'video/mp4', size: 3 },
    })
  })

  it('refuses a MIME the platform does not accept', async () => {
    const { ctx, bot } = await mountWhatsapp({}, { realUpload: true })
    contexts.push(ctx)
    stubUpload(bot)
    const error = await bot
      .upload(
        new Ref('video', 'https://example.com/clip.webm'),
        bot.id,
        prepareContext({ mime: 'video/webm' }),
      )
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(bot.classify(error)).toMatchObject({
      kind: 'invalid',
      published: 'no',
      code: 'whatsapp-unsupported-media-type',
    })
  })

  it('scopes an uploaded media id to the adapter', async () => {
    const { ctx, bot } = await mountWhatsapp({}, { realUpload: true })
    contexts.push(ctx)
    expect(bot.resourceScope(TARGET, 'image')).toBe(`whatsapp:${bot.selfId}`)
  })
})

describe('upload failures', () => {
  /** Upload one image whose endpoint fails with the given error. */
  async function uploadFailure(error: Error) {
    const { ctx, bot } = await mountWhatsapp({}, { realUpload: true })
    contexts.push(ctx)
    bot.internal.uploadMedia = async () => {
      throw error
    }
    const caught = await bot
      .upload(
        new Ref('image', 'https://example.com/a.png'),
        bot.id,
        prepareContext({ mime: 'image/png' }),
      )
      .catch((failure: unknown) => failure)
    return bot.classify(caught)
  }

  it('classifies a rejected upload as unpublished', async () => {
    expect(
      await uploadFailure(
        new WhatsappApiError('whatsapp: answered 400', {
          status: 400,
          code: 100,
        }),
      ),
    ).toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('classifies a platform failure as an unknown outcome', async () => {
    expect(
      await uploadFailure(
        new WhatsappApiError('whatsapp: answered 503', { status: 503 }),
      ),
    ).toMatchObject({ kind: 'retryable', published: 'unknown' })
  })
})
