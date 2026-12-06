import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeEvent } from '../src/adapter.ts'
import { hookApi, imageMessage, messageEvent, mountLine } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount an adapter whose content API answers with one response. */
async function serve(answer: () => Response | Promise<Response>) {
  const mounted = await mountLine()
  contexts.push(mounted.ctx)
  const calls = hookApi(mounted.ctx, answer)
  const route = async (messageId = 'msg-1') =>
    await mounted.ctx.satori.handleInternalRoute(
      new Request(mounted.bot.getInternalUrl(`/assets/${messageId}`)),
    )
  return { ...mounted, calls, route }
}

describe('inbound media route', () => {
  it('downloads from the content API of the data origin with the channel token', async () => {
    const { calls, route } = await serve(
      () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    )
    await route()
    expect(calls[0]!.href).toBe(
      'https://api-data.line.me/v2/bot/message/msg-1/content',
    )
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer channel-token')
  })

  it('returns the bytes with their content type and cache control', async () => {
    const { route } = await serve(
      () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: {
            'content-type': 'image/jpeg',
            'cache-control': 'no-cache',
          },
        }),
    )
    const response = await route()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    )
  })

  it('answers 503 while the platform is still transcoding', async () => {
    const { route, ctx } = await serve(
      () => new Response(null, { status: 202 }),
    )
    const warnings = vi.spyOn(ctx.logger, 'warn')
    expect((await route()).status).toBe(503)
    expect(warnings).toHaveBeenCalledWith(
      'line: media %s is still being transcoded',
      'msg-1',
    )
  })

  it('answers 404 for an unknown message', async () => {
    const { route } = await serve(() => new Response(null, { status: 404 }))
    expect((await route()).status).toBe(404)
  })

  it('answers 404 for a message the user unsent', async () => {
    const { route } = await serve(() => new Response(null, { status: 410 }))
    expect((await route()).status).toBe(404)
  })

  it('answers 502 for any other refusal', async () => {
    const { route } = await serve(() => new Response(null, { status: 500 }))
    expect((await route()).status).toBe(502)
  })

  it('answers 502 when the content API cannot be reached', async () => {
    const { route, ctx } = await serve(() => {
      throw new Error('socket hang up')
    })
    const warnings = vi.spyOn(ctx.logger, 'warn')
    expect((await route()).status).toBe(502)
    expect(warnings).toHaveBeenCalledWith(
      'line: media %s could not be downloaded: %s',
      'msg-1',
      expect.any(String),
    )
  })

  it('never routes an externally hosted source', async () => {
    const { calls, bot } = await serve(
      () => new Response(null, { status: 200 }),
    )
    const session = decodeEvent(
      bot,
      messageEvent(imageMessage('msg-1', 'https://example.com/external.png')),
    )
    expect(session?.message?.content.children[0]).toMatchObject({
      attrs: { src: 'https://example.com/external.png' },
    })
    expect(calls).toHaveLength(0)
  })
})
