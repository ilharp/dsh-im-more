import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import { Config, KookBot, KookIdentityError } from '../src/adapter.ts'
import type { KookConfig } from '../src/adapter.ts'
import {
  answering,
  envelope,
  FakeWebServer,
  helloFrame,
  hookApi,
  hookWebSocket,
  until,
} from './mount.ts'

/** Mount one adapter as a service, as the Loader does. */
async function mountPlugin(
  overrides: Partial<KookConfig> = {},
  options: { webServer?: boolean; identity?: Record<string, unknown> } = {},
) {
  const ctx = new Context()
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  if (options.webServer === true) await ctx.plugin(FakeWebServer)
  const calls = hookApi(
    ctx,
    answering({
      '/api/v3/user/me': () =>
        envelope(
          options.identity ?? { id: 10000, username: 'Bot', avatar: '' },
        ),
      '/api/v3/gateway/index': () => envelope({ url: 'wss://gateway.test/ws' }),
    }),
  )
  const { sockets } = hookWebSocket(ctx)
  await ctx.plugin(
    KookBot,
    Config({
      token: 'kook-token',
      selfId: '10000',
      protocol: 'ws',
      ...overrides,
    } as KookConfig),
  )
  const bot = ctx.bots.find((candidate) => candidate.id === 'kook:10000') as
    KookBot | undefined
  return { ctx, bot, calls, sockets }
}

/** Complete the handshake of the first socket. */
async function hello(
  socket: ReturnType<typeof hookWebSocket>['sockets'][number],
): Promise<void> {
  socket.open()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  socket.receive(helloFrame())
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

describe('plugin lifecycle', () => {
  it('loads as a service, resolves the identity and brings the gateway online', async () => {
    const { ctx, bot, sockets } = await mountPlugin()
    expect(bot).toBeDefined()
    expect(bot?.selfId).toBe('10000')
    expect(bot?.user).toMatchObject({ id: '10000', name: 'Bot', isBot: true })
    expect(bot?.status).toBe(Status.CONNECT)
    await until(() => sockets.length === 1)
    await hello(sockets[0]!)
    await until(() => bot?.status === Status.ONLINE)
    await ctx.fiber.dispose()
  })

  it('logs an identity mismatch and keeps the bot offline', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    const errors = vi.spyOn(ctx.logger, 'error')
    hookApi(
      ctx,
      answering({
        '/api/v3/user/me': () => envelope({ id: 99999, username: 'Other' }),
      }),
    )
    hookWebSocket(ctx)
    await ctx.plugin(
      KookBot,
      Config({
        token: 'kook-token',
        selfId: '10000',
        protocol: 'ws',
      } as KookConfig),
    )
    const bot = ctx.bots.find((candidate) => candidate.id === 'kook:10000')
    expect(bot?.status).toBe(Status.OFFLINE)
    expect(bot?.error).toBeInstanceOf(KookIdentityError)
    expect(errors).toHaveBeenCalledWith(
      'kook: connect failed: %s',
      expect.stringContaining('selfId'),
    )
    await ctx.fiber.dispose()
  })

  it('registers the webhook route for the http protocol', async () => {
    const { ctx, bot } = await mountPlugin(
      { protocol: 'http', verifyToken: 'verify-token' },
      { webServer: true },
    )
    const webServer = ctx.get('webServer') as FakeWebServer
    expect(webServer.routes).toHaveLength(1)
    expect(webServer.routes[0]?.path).toBe('/kook')
    expect(bot?.status).toBe(Status.ONLINE)
    await ctx.fiber.dispose()
    expect(webServer.routes).toHaveLength(0)
  })

  it('returns from start before HELLO arrives', async () => {
    const ctx = new Context()
    await ctx.plugin(Http)
    await ctx.plugin(Satori)
    hookApi(
      ctx,
      answering({
        '/api/v3/user/me': () => envelope({ id: 10000, username: 'Bot' }),
        '/api/v3/gateway/index': () =>
          envelope({ url: 'wss://gateway.test/ws' }),
      }),
    )
    const { sockets } = hookWebSocket(ctx)
    const bot = new KookBot(
      ctx,
      Config({
        token: 'kook-token',
        selfId: '10000',
        protocol: 'ws',
      } as KookConfig),
    )
    await bot.start()
    expect(bot.status).toBe(Status.CONNECT)
    expect(sockets.length).toBeLessThanOrEqual(1)
    await bot.stop()
    await ctx.fiber.dispose()
  })

  it('closes the socket and goes offline on stop', async () => {
    const { ctx, bot, sockets } = await mountPlugin()
    await until(() => sockets.length === 1)
    await hello(sockets[0]!)
    await until(() => bot?.status === Status.ONLINE)
    await bot?.stop()
    expect(sockets[0]?.closed?.code).toBe(1000)
    expect(bot?.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })
})
