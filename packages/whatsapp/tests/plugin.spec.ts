import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import { Config, WhatsappBot } from '../src/adapter.ts'
import type { WhatsappConfig } from '../src/adapter.ts'
import { FakeWebServer, PHONE_NUMBER_ID, whatsappConfig } from './mount.ts'

/** One recorded platform call. */
interface Call {
  method: string
  path: string
  query: URLSearchParams
}

/**
 * Answer the phone-number read `connect` makes, and nothing else.
 * @param ctx - the context whose `http` service makes the calls.
 * @param id - the Graph id the platform answers with.
 * @returns the recorded calls.
 */
function hookPlatform(ctx: Context, id = PHONE_NUMBER_ID): Call[] {
  const calls: Call[] = []
  ctx.on('http/fetch', async (url, init) => {
    const method = init.method ?? 'GET'
    calls.push({ method, path: url.pathname, query: url.searchParams })
    if (url.pathname === `/${PHONE_NUMBER_ID}` && method === 'GET') {
      return Response.json({
        id,
        display_phone_number: '+1 555 0100',
        verified_name: 'DSH bot',
      })
    }
    throw new Error(`unexpected request ${method} ${url.pathname}`)
  })
  return calls
}

/** Load the adapter as a service on a fresh context. */
async function loadPlugin(
  options: {
    id?: string
    config?: Partial<WhatsappConfig>
    webServer?: boolean
    raw?: boolean
  } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer !== false) await ctx.plugin(FakeWebServer)
  const calls = hookPlatform(ctx, options.id)
  const config =
    options.raw === true
      ? ({
          phoneNumberId: PHONE_NUMBER_ID,
          systemToken: 'system-token',
          verifyToken: 'verify-token',
          secret: 'app-secret',
          ...options.config,
        } as WhatsappConfig)
      : whatsappConfig(options.config)
  await ctx.plugin(WhatsappBot, config)
  const bot = ctx.bots.find(
    (candidate) => candidate.id === `whatsapp:${PHONE_NUMBER_ID}`,
  ) as WhatsappBot | undefined
  return { ctx, bot, calls }
}

describe('plugin lifecycle', () => {
  it('loads as one bot per configured phone number', async () => {
    const { ctx, bot } = await loadPlugin()
    expect(bot).toBeInstanceOf(WhatsappBot)
    expect(bot?.id).toBe(`whatsapp:${PHONE_NUMBER_ID}`)
    expect(bot?.selfId).toBe(PHONE_NUMBER_ID)
    expect(bot?.config.webhook.path).toBe('/whatsapp')
    await ctx.fiber.dispose()
  })

  it('verifies the number, fills the user and comes online', async () => {
    const { ctx, bot, calls } = await loadPlugin()
    expect(calls).toEqual([
      {
        method: 'GET',
        path: `/${PHONE_NUMBER_ID}`,
        query: expect.anything(),
      },
    ])
    expect(calls[0]!.query.get('fields')).toBe(
      'display_phone_number,verified_name',
    )
    expect(bot?.user).toEqual({
      id: PHONE_NUMBER_ID,
      name: '+1 555 0100',
      isBot: true,
    })
    expect(bot?.status).toBe(Status.ONLINE)
    await ctx.fiber.dispose()
  })

  it('refuses a number the token does not reach', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    await ctx.plugin(FakeWebServer)
    hookPlatform(ctx, '999999999999999')
    const errors = vi.spyOn(ctx.logger, 'error')
    await ctx.plugin(
      WhatsappBot,
      Config({
        phoneNumberId: PHONE_NUMBER_ID,
        systemToken: 'system-token',
        verifyToken: 'verify-token',
        secret: 'app-secret',
      } as WhatsappConfig),
    )
    const bot = ctx.bots.find(
      (candidate) => candidate.id === `whatsapp:${PHONE_NUMBER_ID}`,
    )
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(errors).toHaveBeenCalledWith(
      'whatsapp: connect failed: %s',
      `whatsapp: phoneNumberId is ${PHONE_NUMBER_ID} but GET /${PHONE_NUMBER_ID} returned 999999999999999`,
    )
    await ctx.fiber.dispose()
  })

  it('fails connect without a web server, saying what is missing', async () => {
    const { ctx, bot } = await loadPlugin({ webServer: false })
    const errors = vi.spyOn(ctx.logger, 'error')
    await expect(bot!.connect()).rejects.toThrow(/profile-provided webServer/)
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining('profile-provided webServer'),
    )
    await ctx.fiber.dispose()
  })

  it('registers the callback route and releases it on disconnect', async () => {
    const { ctx, bot } = await loadPlugin()
    const webServer = ctx.get('webServer') as FakeWebServer
    expect(webServer.routes.map((route) => [route.kind, route.path])).toEqual([
      ['exact', '/whatsapp'],
    ])
    await bot?.stop()
    expect(webServer.routes).toHaveLength(0)
    expect(bot?.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })

  it('passes an error through its classifier', async () => {
    const { ctx, bot } = await loadPlugin()
    expect(
      bot?.classify(new DOMException('aborted', 'AbortError')),
    ).toMatchObject({ kind: 'fatal', published: 'unknown' })
    await ctx.fiber.dispose()
  })
})
