import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import {
  hookApi,
  jsonAnswer,
  messageEvent,
  mountMatrix,
  SELF_ID,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const DOWNLOAD = '/_matrix/client/v1/media/download/srv/media-id'

describe('inbound media', () => {
  it('rewrites an mxc image source to the internal route', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const session = await bot.decode(
      messageEvent({
        msgtype: 'm.image',
        body: 'photo.png',
        url: 'mxc://srv/media-id',
      }),
    )
    const image = session!.message!.content.children[0]!
    expect(image).toMatchObject({
      type: 'img',
      attrs: {
        src: bot.getInternalUrl('/media', { mxc: 'srv/media-id' }),
        alt: 'photo.png',
      },
    })
  })

  it('serves the route through the authenticated download endpoint', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    bot.request.setToken('user-token')
    const calls = hookApi(
      ctx,
      () =>
        new Response(new Uint8Array([7, 8, 9]), {
          headers: {
            'content-type': 'image/png',
            'content-disposition': 'inline; filename="a.png"',
          },
        }),
    )
    const response = await ctx.satori.handleInternalRoute(
      new Request(bot.getInternalUrl('/media', { mxc: 'srv/media-id' })),
    )
    expect(calls[0]!.path).toBe(DOWNLOAD)
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer user-token')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('content-disposition')).toContain('a.png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([7, 8, 9]),
    )
  })

  it('splits the server name and media id of the query', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const calls = hookApi(ctx, () => new Response('x'))
    await ctx.satori.handleInternalRoute(
      new Request(
        bot.getInternalUrl('/media', { mxc: 'matrix.example/media-id' }),
      ),
    )
    expect(calls[0]!.path).toBe(
      '/_matrix/client/v1/media/download/matrix.example/media-id',
    )
  })

  it('answers 502 when the homeserver refuses the media', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    hookApi(ctx, () => jsonAnswer({ errcode: 'M_NOT_FOUND' }, { status: 404 }))
    const response = await ctx.satori.handleInternalRoute(
      new Request(bot.getInternalUrl('/media', { mxc: 'srv/gone' })),
    )
    expect(response.status).toBe(502)
  })

  it('keeps an http source unchanged', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const session = await bot.decode(
      messageEvent({
        msgtype: 'm.image',
        body: 'x',
        url: 'https://cdn.test/x.png',
      }),
    )
    expect(session!.message!.content.children[0]).toMatchObject({
      attrs: { src: 'https://cdn.test/x.png' },
    })
  })

  it('names this bot in the internal source prefix', async () => {
    const { ctx, bot } = await mountMatrix()
    contexts.push(ctx)
    const session = await bot.decode(
      messageEvent({ msgtype: 'm.file', body: 'r.pdf', url: 'mxc://srv/f1' }),
    )
    const source = (
      session!.message!.content.children[0] as { attrs: { src: string } }
    ).attrs.src
    expect(source.startsWith(`satori:matrix/${SELF_ID}/media?mxc=`)).toBe(true)
  })
})
