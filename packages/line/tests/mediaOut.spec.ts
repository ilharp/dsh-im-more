import type { Context } from '@deepseek-ai/cordis'
import { h } from '@deepseek-ai/satori-element'
import { afterEach, describe, expect, it } from 'vitest'
import { LineMediaRoute, MediaStaging } from '../src/adapter.ts'
import type { PushMessageRequest } from '../src/types/index.ts'
import type { FakeWebServer } from './mount.ts'
import { mountLine, PUBLIC_URL, TARGET } from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Answer every push with a fresh message id and record the body. */
function stubPush(bot: Awaited<ReturnType<typeof mountLine>>['bot']) {
  const pushes: PushMessageRequest[] = []
  bot.internal.pushMessage = async (body) => {
    pushes.push(body)
    return { sentMessages: [{ id: `sent-${pushes.length}` }] }
  }
  return pushes
}

/** The first message object of one push body. */
function firstMessage(pushes: PushMessageRequest[]) {
  return pushes[0]?.messages[0] as
    { type: string; originalContentUrl?: string } | undefined
}

/** The staged URL of one push body. */
function stagedUrl(pushes: PushMessageRequest[]): string {
  const url = firstMessage(pushes)?.originalContentUrl
  if (url === undefined) throw new Error('the push carried no media URL')
  return url
}

describe('outbound media', () => {
  it('stages a data: source and sends its public URL', async () => {
    const { ctx, bot } = await mountLine({}, { realUpload: true })
    contexts.push(ctx)
    // `data:` carries its own bytes, so no HTTP request is made for it.
    ctx.on('http/fetch', () => {
      throw new Error('a data: source must not be fetched over HTTP')
    })
    const pushes = stubPush(bot)
    await bot.send(
      TARGET,
      h('img', { src: 'data:image/png;base64,iVBORw0KGgo=' }),
    )
    expect(bot.staging.size).toBe(1)
    expect(stagedUrl(pushes)).toMatch(
      /^https:\/\/bot\.example\.com\/line-media\/[A-Za-z0-9_-]{22}$/,
    )
  })

  it('stages a satori: source read through the internal route', async () => {
    const { ctx, bot } = await mountLine({}, { realUpload: true })
    contexts.push(ctx)
    bot.defineInternalRoute(
      '/screenshot',
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'content-type': 'image/png' },
        }),
    )
    const pushes = stubPush(bot)
    await bot.send(TARGET, h('img', { src: bot.getInternalUrl('/screenshot') }))
    expect(bot.staging.size).toBe(1)
    expect(stagedUrl(pushes)).toContain(`${PUBLIC_URL}/line-media/`)
  })

  it('passes a public HTTPS source through without fetching it', async () => {
    const { ctx, bot } = await mountLine({}, { realUpload: true })
    contexts.push(ctx)
    let requests = 0
    ctx.on('http/fetch', () => {
      requests += 1
      throw new Error('an https source must not be fetched')
    })
    const pushes = stubPush(bot)
    await bot.send(
      TARGET,
      h('img', { src: 'https://example.com/already-public.png' }),
    )
    expect(requests).toBe(0)
    expect(bot.staging.size).toBe(0)
    expect(firstMessage(pushes)?.originalContentUrl).toBe(
      'https://example.com/already-public.png',
    )
  })

  it('stages under an unguessable 128-bit token', () => {
    const staging = new MediaStaging(PUBLIC_URL, '/line-media')
    const first = staging.stage({ data: new Uint8Array([1]) })
    const second = staging.stage({ data: new Uint8Array([2]) })
    const token = (url: string) => url.slice(url.lastIndexOf('/') + 1)
    expect(token(first)).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(token(first)).not.toBe(token(second))
    expect(staging.size).toBe(2)
  })

  it('serves staged bytes with their content type', async () => {
    const { ctx, bot } = await mountLine(
      {},
      { webServer: true, realUpload: true },
    )
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    const route = new LineMediaRoute(bot, webServer)
    route.start()
    const url = bot.staging.stage({
      data: new Uint8Array([7, 8, 9]),
      mime: 'image/png',
    })
    const resource = webServer.at('/line-media')?.resource
    if (resource === undefined)
      throw new Error('the media route is not registered')
    const response = await resource(new Request(url))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([7, 8, 9]),
    )
    route.stop()
  })

  it('answers 404 for a token it never staged', async () => {
    const { ctx, bot } = await mountLine(
      {},
      { webServer: true, realUpload: true },
    )
    contexts.push(ctx)
    const webServer = ctx.get('webServer') as FakeWebServer
    const route = new LineMediaRoute(bot, webServer)
    route.start()
    const resource = webServer.at('/line-media')?.resource
    if (resource === undefined)
      throw new Error('the media route is not registered')
    const response = await resource(
      new Request(`${PUBLIC_URL}/line-media/not-a-token`),
    )
    expect(response.status).toBe(404)
    route.stop()
  })

  it('stages one resource once when the same media is sent twice', async () => {
    const { ctx, bot } = await mountLine({}, { realUpload: true })
    contexts.push(ctx)
    stubPush(bot)
    const content = h('img', { src: 'data:image/png;base64,iVBORw0KGgo=' })
    await bot.send(TARGET, content)
    await bot.send(TARGET, content)
    expect(bot.staging.size).toBe(1)
  })

  it('classifies an unreadable source as unpublished', async () => {
    const { ctx, bot } = await mountLine({}, { realUpload: true })
    contexts.push(ctx)
    ctx.on('http/fetch', () => {
      throw new Error('network down')
    })
    await expect(
      bot.send(TARGET, h('img', { src: 'http://example.com/x.png' })),
    ).rejects.toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('normalizes a trailing slash in the public base', async () => {
    const { ctx, bot } = await mountLine(
      { publicUrl: 'https://bot.example.com/' },
      { realUpload: true },
    )
    contexts.push(ctx)
    const pushes = stubPush(bot)
    await bot.send(
      TARGET,
      h('img', { src: 'data:image/png;base64,iVBORw0KGgo=' }),
    )
    expect(stagedUrl(pushes)).toMatch(
      /^https:\/\/bot\.example\.com\/line-media\//,
    )
  })
})
