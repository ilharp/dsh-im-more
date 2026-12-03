import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { answering, callsTo, hookApi, jsonAnswer, mountWecom } from './mount.ts'
import type { ApiCall } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const GET_TOKEN = '/cgi-bin/gettoken'
const MEDIA_GET = '/cgi-bin/media/get'

/** Mount an adapter whose media download answers with one response. */
async function serve(answer: (call: ApiCall) => Response | Promise<Response>) {
  const mounted = await mountWecom()
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({
      [GET_TOKEN]: () =>
        jsonAnswer({ errcode: 0, access_token: 'token-1', expires_in: 7_200 }),
      [MEDIA_GET]: answer,
    }),
  )
  const route = async (mediaId = 'media-1') =>
    await mounted.ctx.satori.handleInternalRoute(
      new Request(mounted.bot.getInternalUrl(`/assets/${mediaId}`)),
    )
  return { ...mounted, calls, route }
}

describe('the inbound media route', () => {
  it('is registered under /assets/:mediaId', async () => {
    const { bot } = await serve(() => new Response(null, { status: 404 }))
    const names = bot._internalRouter.routes.map((entry) =>
      entry.keys.map((key) => key.name),
    )
    expect(names).toEqual([['mediaId']])
  })

  it('downloads with the access token and passes the bytes and their content type through', async () => {
    const { calls, route } = await serve(
      () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: {
            'content-type': 'image/jpeg',
            'content-disposition': 'attachment; filename="photo.jpg"',
          },
        }),
    )
    const response = await route('media-1')
    expect(calls[1]!.path).toBe(MEDIA_GET)
    expect(calls[1]!.query.get('access_token')).toBe('token-1')
    expect(calls[1]!.query.get('media_id')).toBe('media-1')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="photo.jpg"',
    )
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    )
  })

  it('answers 502 once the platform has dropped the media id', async () => {
    const { route, ctx } = await serve(() =>
      jsonAnswer({ errcode: 40007, errmsg: 'invalid media_id' }),
    )
    const warnings = []
    ctx.logger.warn = (...args: unknown[]) => {
      warnings.push(args)
    }
    const response = await route('media-1')
    expect(response.status).toBe(502)
    expect(warnings.length).toBeGreaterThan(0)
  })

  it('answers 502 for an HTTP error', async () => {
    const { route } = await serve(() => new Response(null, { status: 500 }))
    expect((await route('media-1')).status).toBe(502)
  })

  it('answers 502 when the platform cannot be reached', async () => {
    const { route } = await serve(() => {
      throw new Error('socket hang up')
    })
    expect((await route('media-1')).status).toBe(502)
  })

  it('re-mints the token when the download is refused for it', async () => {
    const mounted = await mountWecom()
    contexts.push(mounted.ctx)
    let mints = 0
    let downloads = 0
    const calls = hookApi(mounted.ctx, (call) => {
      if (call.path === GET_TOKEN) {
        return jsonAnswer({
          errcode: 0,
          access_token: `token-${++mints}`,
          expires_in: 7_200,
        })
      }
      downloads += 1
      return downloads === 1
        ? jsonAnswer({ errcode: 40014, errmsg: 'invalid access_token' })
        : new Response(new Uint8Array([1]), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })
    })
    const response = await mounted.ctx.satori.handleInternalRoute(
      new Request(mounted.bot.getInternalUrl('/assets/media-1')),
    )
    expect(response.status).toBe(200)
    expect(callsTo(calls, MEDIA_GET)).toHaveLength(2)
    expect(callsTo(calls, MEDIA_GET)[1]!.query.get('access_token')).toBe(
      'token-2',
    )
  })

  it('decodes the media id of the route back to the platform value', async () => {
    const { calls, route } = await serve(
      () =>
        new Response(new Uint8Array([1]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
    )
    // A platform id may carry characters a path reserves, so the decoder percent-encodes it on the way in.
    expect((await route('media+1')).status).toBe(200)
    expect(callsTo(calls, MEDIA_GET)[0]!.query.get('media_id')).toBe('media+1')
  })

  it('addresses its route through the satori: URL of this bot only', async () => {
    const { ctx, bot } = await serve(() => new Response(null, { status: 404 }))
    expect(bot.getInternalUrl('/assets/media-1')).toBe(
      'satori:wecom/218/assets/media-1',
    )
    // The host only ever resolves `satori:` URLs of the receiving bot; a plain URL names no route of this bot.
    const foreign = await ctx.satori.handleInternalRoute(
      new Request('https://example.com/assets/media-1'),
    )
    expect(foreign?.status).toBe(404)
  })
})
