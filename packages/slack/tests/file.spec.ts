import { h, ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { PrepareContext, Target } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { classifySlackError, SlackApiError } from '../src/adapter.ts'
import { answering, bodyOf, hookApi, jsonAnswer, mountSlack } from './mount.ts'
import type { ApiAnswer } from './mount.ts'

const target: Target = { chat: { id: 'C1', type: 'group' } }

/** Mount a bot whose uploads really go through the file API. */
async function mountUploading(answer: ApiAnswer) {
  const mounted = await mountSlack()
  // Drop the deterministic stand-in so `bot.upload` reaches the two-step file API.
  Reflect.deleteProperty(mounted.bot, 'upload')
  const calls = hookApi(mounted.ctx, answer)
  return { ...mounted, calls }
}

/** A prepare context that hands back fixed bytes. */
function prepareContext(): PrepareContext {
  const controller = new AbortController()
  return {
    target,
    signal: controller.signal,
    cache: { get: () => undefined, set: () => undefined },
    fetch: async () => ({
      data: new Uint8Array([1, 2, 3, 4]),
      mime: 'image/png',
      name: 'a.png',
    }),
  }
}

/** The three answers of a successful upload, in call order. */
function uploadAnswers() {
  return answering({
    '/media/a.png': () => new Response(new Uint8Array([1, 2, 3, 4])),
    '/api/files.getUploadURLExternal': () =>
      jsonAnswer({
        ok: true,
        upload_url: 'https://files.slack.com/upload/v1/abc',
        file_id: 'F1',
      }),
    '/upload/v1/abc': () => new Response('OK - 4'),
    '/api/files.completeUploadExternal': () =>
      jsonAnswer({
        ok: true,
        files: [
          {
            id: 'F1',
            created: 1_700_000_000,
            shares: { public: { C1: [{ ts: '1750000000.000200' }] } },
          },
        ],
      }),
  })
}

describe('two-step upload', () => {
  it('asks for a URL, posts the bytes, then shares the file', async () => {
    const { ctx, bot, calls } = await mountUploading(uploadAnswers())
    await bot.send(target, h('img', { src: 'https://example.com/media/a.png' }))
    // The source fetch is not a Slack call; the three that follow are the upload's steps.
    const slack = calls.filter((call) => !call.path.startsWith('/media/'))
    expect(slack.map((call) => call.path)).toEqual([
      '/api/files.getUploadURLExternal',
      '/upload/v1/abc',
      '/api/files.completeUploadExternal',
    ])
    expect(bodyOf(slack[0]!)).toEqual({ filename: 'a.png', length: '4' })
    expect(slack[1]!.method).toBe('POST')
    expect(slack[1]!.headers.get('authorization')).toBeNull()
    await ctx.fiber.dispose()
  })

  it('reports the ticket with the file id the platform issued', async () => {
    const { ctx, bot } = await mountUploading(uploadAnswers())
    const resolved = await bot.upload(
      new ResourceRef('image', 'https://example.com/media/a.png', {
        name: 'a.png',
      }),
      bot.id,
      prepareContext(),
    )
    expect(resolved.key).toBe('F1')
    await ctx.fiber.dispose()
  })

  it('classifies a failed byte upload as retryable with an unknown outcome', async () => {
    const { ctx, bot } = await mountUploading(
      answering({
        '/api/files.getUploadURLExternal': () =>
          jsonAnswer({
            ok: true,
            upload_url: 'https://files.slack.com/upload/v1/abc',
            file_id: 'F1',
          }),
        '/upload/v1/abc': () => new Response('nope', { status: 502 }),
      }),
    )
    let failure: unknown
    try {
      await bot.upload(
        new ResourceRef('image', 'https://example.com/media/a.png', {}),
        bot.id,
        prepareContext(),
      )
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(SlackApiError)
    expect(classifySlackError(failure)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    await ctx.fiber.dispose()
  })

  it('uploads one resource once across two sends', async () => {
    const { ctx, bot, calls } = await mountUploading(uploadAnswers())
    await bot.send(target, h('img', { src: 'https://example.com/media/a.png' }))
    await bot.send(target, h('img', { src: 'https://example.com/media/a.png' }))
    const tickets = calls.filter(
      (call) => call.path === '/api/files.getUploadURLExternal',
    )
    expect(tickets).toHaveLength(1)
    expect(
      calls.filter((call) => call.path === '/api/files.completeUploadExternal'),
    ).toHaveLength(2)
    await ctx.fiber.dispose()
  })
})

describe('file message timestamps', () => {
  it('reads the timestamp from the private share bucket', async () => {
    const { ctx, bot } = await mountSlack()
    hookApi(ctx, () =>
      jsonAnswer({
        ok: true,
        files: [
          {
            id: 'F1',
            created: 1_700_000_000,
            shares: { private: { C1: [{ ts: '1750000000.000300' }] } },
          },
        ],
      }),
    )
    const part = await bot.sendPayload(
      { kind: 'file', channel: 'C1', fileId: 'F1', name: 'x.png' },
      target,
      { index: 0, options: {}, previous: [] },
    )
    expect(part.id).toBe('1750000000.000300')
    await ctx.fiber.dispose()
  })

  it('reads the timestamp from the direct-message bucket', async () => {
    const { ctx, bot } = await mountSlack()
    hookApi(ctx, () =>
      jsonAnswer({
        ok: true,
        files: [
          {
            id: 'F1',
            created: 1_700_000_000,
            shares: { ims: { D1: [{ ts: '1750000000.000400' }] } },
          },
        ],
      }),
    )
    const part = await bot.sendPayload(
      { kind: 'file', channel: 'D1', fileId: 'F1', name: 'x.png' },
      target,
      { index: 0, options: {}, previous: [] },
    )
    expect(part.id).toBe('1750000000.000400')
    await ctx.fiber.dispose()
  })

  it('refuses to guess a message id when the answer carries no share', async () => {
    const { ctx, bot } = await mountSlack()
    hookApi(ctx, () => jsonAnswer({ ok: true, files: [{ id: 'F1' }] }))
    await expect(
      bot.sendPayload(
        { kind: 'file', channel: 'C1', fileId: 'F1', name: 'x.png' },
        target,
        { index: 0, options: {}, previous: [] },
      ),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'unknown' })
    await ctx.fiber.dispose()
  })
})
