import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeMessage, serveMedia, splitUploadPath } from '../src/adapter.ts'
import {
  answering,
  hookApi,
  jsonAnswer,
  mountZulip,
  streamMessage,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Decode one message body with the bot's identity fixed to 31. */
async function decode(content: string, answer = answering({})) {
  const { ctx, bot } = await mountZulip()
  contexts.push(ctx)
  bot.selfId = '31'
  const calls = hookApi(ctx, answer)
  const message = await decodeMessage(bot, streamMessage(1, { content }))
  return { message, calls, ctx, bot }
}

describe('inbound uploads', () => {
  it('rewrites a relative upload source to the bot route and keeps the alt text', async () => {
    const { message, bot } = await decode(
      '![alt text](/user_uploads/1/ab/cd/x.png)',
    )
    const image = message.content.children[0]!.children.find(
      (child) => child.type === 'img',
    )
    expect(image).toMatchObject({
      attrs: {
        src: bot.getInternalUrl('/media', { path: '1/ab/cd/x.png' }),
        alt: 'alt text',
      },
    })
    expect((image!.attrs as { src: string }).src).toContain(
      'satori:zulip/31/media?path=',
    )
  })

  it('rewrites an absolute upload source too', async () => {
    const { message } = await decode(
      '![x](https://org.zulip.test/user_uploads/1/ab/x.png)',
    )
    const image = message.content.children[0]!.children.find(
      (child) => child.type === 'img',
    )
    expect((image!.attrs as { src: string }).src).toBe(
      'satori:zulip/31/media?path=1%2Fab%2Fx.png',
    )
  })

  it('leaves a source that is not an upload alone', async () => {
    const { message } = await decode('![x](https://example.com/x.png)')
    const image = message.content.children[0]!.children.find(
      (child) => child.type === 'img',
    )
    expect(image!.attrs).toMatchObject({ src: 'https://example.com/x.png' })
  })

  it('promotes an image link into an upload image', async () => {
    const { message, bot } = await decode(
      '[shot.png](/user_uploads/1/ab/shot.png)',
    )
    const image = message.content.children[0]!.children.find(
      (child) => child.type === 'img',
    )
    expect(image).toMatchObject({
      attrs: {
        src: bot.getInternalUrl('/media', { path: '1/ab/shot.png' }),
        alt: 'shot.png',
      },
    })
  })

  it('splits the upload path at the first slash', () => {
    expect(splitUploadPath('1/4e/m2A3/zulip.txt')).toEqual({
      realm: '1',
      filename: '4e/m2A3/zulip.txt',
    })
    expect(splitUploadPath('nofile')).toBeUndefined()
    expect(splitUploadPath('1/')).toBeUndefined()
  })

  it('serves a file through a fresh temporary URL without bot credentials', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    bot.selfId = '31'
    const calls = hookApi(
      ctx,
      answering({
        '/api/v1/user_uploads/1/ab/x.png': () =>
          jsonAnswer({
            result: 'success',
            url: '/user_uploads/1/ab/x.png?token=1',
          }),
        '/user_uploads/1/ab/x.png': () =>
          new Response(new TextEncoder().encode('png-bytes'), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
      }),
    )
    const response = await ctx.satori.handleInternalRoute(
      new Request(bot.getInternalUrl('/media', { path: '1/ab/x.png' })),
    )
    expect(response).toBeDefined()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(await response.text()).toBe('png-bytes')
    expect(calls.map((call) => call.path)).toEqual([
      '/api/v1/user_uploads/1/ab/x.png',
      '/user_uploads/1/ab/x.png',
    ])
    expect(calls[1]!.headers.get('authorization')).toBeNull()
  })

  it('answers 502 when the temporary URL cannot be obtained', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    bot.selfId = '31'
    hookApi(
      ctx,
      answering({
        '/api/v1/user_uploads/1/ab/x.png': () =>
          jsonAnswer(
            { result: 'error', msg: 'no such file', code: 'BAD_REQUEST' },
            { status: 400 },
          ),
      }),
    )
    const response = await ctx.satori.handleInternalRoute(
      new Request(bot.getInternalUrl('/media', { path: '1/ab/x.png' })),
    )
    expect(response.status).toBe(502)
  })

  it('answers 404 for a malformed upload path', async () => {
    const { ctx, bot } = await mountZulip()
    contexts.push(ctx)
    const deps = {
      request: bot.request,
      internal: bot.internal,
      baseUrl: 'https://org.zulip.test',
      warn: () => {},
    }
    expect((await serveMedia(deps, 'nofile')).status).toBe(404)
    expect((await serveMedia(deps, null)).status).toBe(404)
  })
})
