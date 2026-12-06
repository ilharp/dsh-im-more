import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeChange, serveMedia } from '../src/adapter.ts'
import {
  changeOf,
  hookApi,
  jsonAnswer,
  mediaMessage,
  mountWhatsapp,
  PHONE_NUMBER_ID,
  SYSTEM_TOKEN,
  valueOf,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** The address the media lookup answers with. */
const MEDIA_URL = 'https://lookaside.example.com/media/abc'

/** Mount an adapter whose media lookup and download answer as a real one would. */
async function mounted(
  answerBytes: (call: { path: string }) => Response | Promise<Response> = () =>
    new Response('bytes'),
) {
  const mounted = await mountWhatsapp()
  contexts.push(mounted.ctx)
  const calls = hookApi(mounted.ctx, async (call) => {
    if (call.path === '/media-1')
      return jsonAnswer({ url: MEDIA_URL, mime_type: 'image/jpeg' })
    if (call.href === MEDIA_URL) return await answerBytes(call)
    throw new Error(`unexpected call ${call.method} ${call.href}`)
  })
  return { ...mounted, calls }
}

describe('inbound media', () => {
  it('resolves the media id before downloading the bytes', async () => {
    const { bot, calls } = await mounted(() => new Response('bytes'))
    const response = await serveMedia(bot, 'media-1')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('bytes')
    expect(calls.map((call) => [call.method, call.href])).toEqual([
      ['GET', 'https://graph.facebook.com/media-1'],
      ['GET', MEDIA_URL],
    ])
  })

  it('carries the bearer token on both requests', async () => {
    const { bot, calls } = await mounted(() => new Response('bytes'))
    await serveMedia(bot, 'media-1')
    for (const call of calls) {
      expect(call.headers.get('authorization')).toBe(`Bearer ${SYSTEM_TOKEN}`)
    }
  })

  it('passes the status and content headers through', async () => {
    const { bot } = await mounted(
      () =>
        new Response('bytes', {
          headers: { 'content-type': 'image/jpeg', 'content-length': '5' },
        }),
    )
    const found = await serveMedia(bot, 'media-1')
    expect(found.status).toBe(200)
    expect(found.headers.get('content-type')).toBe('image/jpeg')
    expect(found.headers.get('content-length')).toBe('5')

    const missing = await mounted(() => new Response(null, { status: 404 }))
    expect((await serveMedia(missing.bot, 'media-1')).status).toBe(404)
  })

  it('answers 502 when the media id cannot be resolved', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    hookApi(ctx, () =>
      jsonAnswer(
        { error: { message: 'unknown media', code: 100 } },
        { status: 400 },
      ),
    )
    const response = await serveMedia(bot, 'media-1')
    expect(response.status).toBe(502)
  })

  it('answers 502 when the download fails', async () => {
    const { bot } = await mounted(() => {
      throw new Error('connection reset')
    })
    const response = await serveMedia(bot, 'media-1')
    expect(response.status).toBe(502)
  })

  it('addresses inbound media through this bot', async () => {
    const { ctx, bot } = await mountWhatsapp()
    contexts.push(ctx)
    const sessions = decodeChange(
      bot,
      changeOf(valueOf([mediaMessage('image')])),
    )
    const content = sessions[0]!.message!.content.children[0]!
    expect(content.type === 'img' ? content.attrs.src : undefined).toBe(
      `satori:whatsapp/${PHONE_NUMBER_ID}/assets/media-1`,
    )
  })
})
