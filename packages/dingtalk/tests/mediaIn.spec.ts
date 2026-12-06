import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { decodeMessage } from '../src/adapter.ts'
import type { DingtalkBot } from '../src/adapter.ts'
import {
  answering,
  groupBody,
  hookApi,
  jsonAnswer,
  mountDingtalk,
  wire,
} from './mount.ts'

/** Every `satori:` source of one decoded message, in content order. */
function sourcesOf(bot: DingtalkBot, body: Record<string, unknown>): string[] {
  const session = decodeMessage(bot, wire(body))
  const sources: string[] = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value !== 'object' || value === null) return
    if (
      'attrs' in value &&
      typeof value.attrs === 'object' &&
      value.attrs !== null
    ) {
      const src = 'src' in value.attrs ? value.attrs.src : undefined
      if (typeof src === 'string' && src.startsWith('satori:'))
        sources.push(src)
    }
    if ('children' in value) walk(value.children)
  }
  walk(session?.message?.content)
  return sources
}

/** Resolve one stored `satori:` source the way the host does. */
async function route(ctx: Context, source: string): Promise<Response> {
  return await ctx.satori.handleInternalRoute(new Request(source))
}

describe('inbound elements', () => {
  it('names the bot route instead of a signed platform URL', async () => {
    const { ctx, bot } = await mountDingtalk()
    const [source] = sourcesOf(
      bot,
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code-pic' },
      }),
    )
    expect(source).toBe(
      'satori:dingtalk/dingtest/messages/msg-1/resources/0?code=code-pic',
    )
    expect(source).not.toContain('http')
    await ctx.fiber.dispose()
  })

  it('keeps the rich text order of text and pictures', async () => {
    const { ctx, bot } = await mountDingtalk()
    const sources = sourcesOf(
      bot,
      groupBody({
        msgtype: 'richText',
        content: {
          richText: [
            { text: 'first' },
            { downloadCode: 'code-a', type: 'picture' },
            { text: 'second' },
            { downloadCode: 'code-b', type: 'picture' },
            { text: 'third' },
          ],
        },
      }),
    )
    expect(sources).toEqual([
      'satori:dingtalk/dingtest/messages/msg-1/resources/0?code=code-a',
      'satori:dingtalk/dingtest/messages/msg-1/resources/1?code=code-b',
    ])
    await ctx.fiber.dispose()
  })

  it('types each media element by msgtype rather than by a response header', async () => {
    const { ctx, bot } = await mountDingtalk()
    const types = ['picture', 'file', 'audio', 'video'] as const
    const expected = {
      picture: 'img',
      file: 'file',
      audio: 'audio',
      video: 'video',
    }
    for (const msgtype of types) {
      const session = decodeMessage(
        bot,
        wire(
          groupBody({
            msgtype,
            content: { downloadCode: 'code', fileName: 'a.bin' },
          }),
        ),
      )
      expect(JSON.stringify(session?.message?.content)).toContain(
        `"type":"${expected[msgtype]}"`,
      )
    }
    await ctx.fiber.dispose()
  })
})

describe('the satori media route', () => {
  it('exchanges the code from the source for a URL and streams the bytes', async () => {
    const { ctx, bot } = await mountDingtalk()
    const [source] = sourcesOf(
      bot,
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code-pic' },
      }),
    )
    const calls = hookApi(
      ctx,
      answering({
        '/v1.0/robot/messageFiles/download': () =>
          jsonAnswer({
            downloadUrl: 'https://files.example.com/signed/pic.png',
          }),
        '/signed/pic.png': () =>
          new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'content-type': 'image/png' },
          }),
      }),
    )
    const response = await route(ctx, source!)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    expect(calls.slice(1).map((call) => call.path)).toEqual([
      '/v1.0/robot/messageFiles/download',
      '/signed/pic.png',
    ])
    expect(JSON.parse(String(calls[1]!.body))).toEqual({
      downloadCode: 'code-pic',
      robotCode: 'dingtest',
    })
    await ctx.fiber.dispose()
  })

  it('resolves a stored source in a fresh process, because the source carries the code', async () => {
    // The first bot only decodes; it is gone before the read, as after a harness restart.
    const first = await mountDingtalk()
    const [source] = sourcesOf(
      first.bot,
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code-restart' },
      }),
    )
    await first.ctx.fiber.dispose()

    const second = await mountDingtalk()
    const calls = hookApi(
      second.ctx,
      answering({
        '/v1.0/robot/messageFiles/download': () =>
          jsonAnswer({
            downloadUrl: 'https://files.example.com/signed/pic.png',
          }),
        '/signed/pic.png': () => new Response(new Uint8Array([7])),
      }),
    )
    const response = await route(second.ctx, source!)
    expect(response.status).toBe(200)
    expect(JSON.parse(String(calls[1]!.body)).downloadCode).toBe('code-restart')
    await second.ctx.fiber.dispose()
  })

  it('exchanges the code again on every read', async () => {
    const { ctx, bot } = await mountDingtalk()
    const [source] = sourcesOf(
      bot,
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code-pic' },
      }),
    )
    const calls = hookApi(
      ctx,
      answering({
        '/v1.0/robot/messageFiles/download': () =>
          jsonAnswer({
            downloadUrl: 'https://files.example.com/signed/pic.png',
          }),
        '/signed/pic.png': () => new Response(new Uint8Array([1])),
      }),
    )
    await route(ctx, source!)
    await route(ctx, source!)
    expect(
      calls.filter((call) => call.path.endsWith('/download')),
    ).toHaveLength(2)
    await ctx.fiber.dispose()
  })

  it('answers 502 when the platform no longer accepts the code', async () => {
    const { ctx, bot } = await mountDingtalk()
    const [source] = sourcesOf(
      bot,
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code-pic' },
      }),
    )
    hookApi(
      ctx,
      answering({
        '/v1.0/robot/messageFiles/download': () =>
          jsonAnswer(
            {
              code: 'invalidParameter.robotCode.downloadCode',
              message: '下载码有误或者已经过期',
            },
            { status: 400 },
          ),
      }),
    )
    const response = await route(ctx, source!)
    expect(response.status).toBe(502)
    await ctx.fiber.dispose()
  })

  it('answers 502 when the signed URL expired', async () => {
    const { ctx, bot } = await mountDingtalk()
    const [source] = sourcesOf(
      bot,
      groupBody({
        msgtype: 'picture',
        content: { downloadCode: 'code-pic' },
      }),
    )
    hookApi(
      ctx,
      answering({
        '/v1.0/robot/messageFiles/download': () =>
          jsonAnswer({
            downloadUrl: 'https://files.example.com/signed/expired.png',
          }),
        '/signed/expired.png': () => new Response(null, { status: 403 }),
      }),
    )
    const response = await route(ctx, source!)
    expect(response.status).toBe(502)
    await ctx.fiber.dispose()
  })

  it('answers 404 to a source without a code, so nothing is exchanged', async () => {
    const { ctx, bot } = await mountDingtalk()
    const calls = hookApi(ctx, answering({}))
    const response = await route(
      ctx,
      bot.getInternalUrl('/messages/msg-1/resources/0'),
    )
    expect(response.status).toBe(404)
    expect(calls).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('round-trips a message id and code the path and query have to encode', async () => {
    const { ctx, bot } = await mountDingtalk()
    const [source] = sourcesOf(
      bot,
      groupBody({
        msgId: 'msg/a+b=',
        msgtype: 'picture',
        content: { downloadCode: 'code/a+b=' },
      }),
    )
    expect(source).toContain('?code=code%2Fa%2Bb%3D')
    const calls = hookApi(
      ctx,
      answering({
        '/v1.0/robot/messageFiles/download': () =>
          jsonAnswer({
            downloadUrl: 'https://files.example.com/signed/pic.png',
          }),
        '/signed/pic.png': () => new Response(new Uint8Array([1])),
      }),
    )
    const response = await route(ctx, source!)
    expect(response.status).toBe(200)
    expect(JSON.parse(String(calls[1]!.body)).downloadCode).toBe('code/a+b=')
    await ctx.fiber.dispose()
  })
})
