import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import type { WebSocket as ServerSocket } from 'ws'
import { OneBotWsServer } from '../src/transport/wsReverse.ts'
import {
  FakeServerSocket,
  FakeSocket,
  FakeWebServer,
  fakeRequest,
  mountOneBot,
  until,
} from './mount.ts'
import type { FakeUpgradeRoute } from './mount.ts'

/** A transport mounted against a fake web server. */
async function mountReverse(
  overrides: Partial<{ token: string; path: string }> = {},
) {
  const mounted = await mountOneBot({ protocol: 'ws-reverse', ...overrides })
  const webServer = new FakeWebServer(mounted.ctx)
  const transport = new OneBotWsServer(mounted.bot)
  await transport.start()
  const route = webServer.upgrades[0]!
  return { ...mounted, webServer, transport, route }
}

/** Drive one upgrade request through the registered route. */
async function upgrade(
  route: FakeUpgradeRoute,
  headers: Record<string, string>,
) {
  const socket = new FakeSocket()
  await route.handler(fakeRequest('', headers), socket, Buffer.alloc(0))
  return socket
}

describe('reverse WebSocket transport', () => {
  it('claims the configured route and releases it on stop', async () => {
    const { ctx, webServer, transport, route } = await mountReverse({
      path: '/onebot/ws',
    })
    expect(webServer.upgrades).toHaveLength(1)
    expect(route.path).toBe('/onebot/ws')
    expect(route.auth).toBe('anonymous')
    await transport.stop()
    expect(webServer.upgrades).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('refuses a connection without the access token', async () => {
    const { ctx, route, transport } = await mountReverse({ token: 's3cret' })
    const socket = await upgrade(route, {
      'x-client-role': 'Universal',
      'x-self-id': '10000',
    })
    expect(socket.written).toContain('401 Unauthorized')
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('refuses a connection with a wrong access token', async () => {
    const { ctx, route, transport } = await mountReverse({ token: 's3cret' })
    const socket = await upgrade(route, {
      authorization: 'Bearer wrong',
      'x-client-role': 'Universal',
      'x-self-id': '10000',
    })
    expect(socket.written).toContain('401 Unauthorized')
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('accepts a connection with the matching token', async () => {
    const { ctx, bot, route, transport } = await mountReverse({
      token: 's3cret',
    })
    const socket = new FakeSocket()
    const server = (
      transport as unknown as { server: { handleUpgrade: unknown } }
    ).server
    let handled = false
    server.handleUpgrade = () => {
      handled = true
    }
    await route.handler(
      fakeRequest('', {
        authorization: 'Bearer s3cret',
        'x-client-role': 'Universal',
        'x-self-id': '10000',
      }),
      socket,
      Buffer.alloc(0),
    )
    expect(handled).toBe(true)
    expect(socket.written).toBe('')
    expect(bot.status).toBe(Status.OFFLINE)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('refuses a connection that is not a universal client', async () => {
    const { ctx, route, transport } = await mountReverse({ token: '' })
    const socket = await upgrade(route, {
      'x-client-role': 'Api',
      'x-self-id': '10000',
    })
    expect(socket.written).toContain('403 Forbidden')
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('refuses a connection reporting another account', async () => {
    const { ctx, route, transport } = await mountReverse({ token: '' })
    const socket = await upgrade(route, {
      'x-client-role': 'Universal',
      'x-self-id': '999',
    })
    expect(socket.written).toContain('403 Forbidden')
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('warns once when no token is configured', async () => {
    const { ctx, route, transport } = await mountReverse({ token: '' })
    const warnings = vi.spyOn(ctx.logger, 'warn')
    await upgrade(route, { 'x-client-role': 'Universal', 'x-self-id': '10000' })
    await upgrade(route, { 'x-client-role': 'Universal', 'x-self-id': '10000' })
    const aboutToken = warnings.mock.calls.filter((call) =>
      String(call[0]).includes('token is empty'),
    )
    expect(aboutToken).toHaveLength(1)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('goes online when a connection is taken over and publishes its events', async () => {
    const { ctx, bot, transport } = await mountReverse({ token: '' })
    const socket = new FakeServerSocket()
    transport.accept(socket as unknown as ServerSocket)
    expect(bot.status).toBe(Status.ONLINE)
    const sessions: string[] = []
    bot.receive = async (session) => {
      sessions.push(session.event.id ?? '')
    }
    socket.receive({
      post_type: 'message',
      message_type: 'private',
      message_id: 12,
      time: 1_700_000_000,
      sender: { user_id: 300, nickname: 'Ann' },
      message: [{ type: 'text', data: { text: 'hi' } }],
    })
    await until(() => sessions.length === 1)
    expect(sessions[0]).toBe('message:12:1700000000')
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('answers the action calls of the connected implementation', async () => {
    const { ctx, bot, transport } = await mountReverse({ token: '' })
    const socket = new FakeServerSocket()
    transport.accept(socket as unknown as ServerSocket)
    const pending = bot.internal.getStatus()
    await until(() => socket.frames().length === 1)
    const frame = socket.frames()[0]!
    socket.receive({
      status: 'ok',
      retcode: 0,
      data: { online: true },
      echo: frame.echo,
    })
    await expect(pending).resolves.toMatchObject({ online: true })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('replaces the previous connection with a newer one', async () => {
    const { ctx, bot, transport } = await mountReverse({ token: '' })
    const first = new FakeServerSocket()
    transport.accept(first as unknown as ServerSocket)
    const pending = bot.internal.getStatus()
    await until(() => first.frames().length === 1)
    const second = new FakeServerSocket()
    transport.accept(second as unknown as ServerSocket)
    expect(first.closed?.code).toBe(1008)
    await expect(pending).rejects.toThrow(/has closed/)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('waits for a reconnect after the connection closed', async () => {
    const { ctx, bot, transport } = await mountReverse({ token: '' })
    const socket = new FakeServerSocket()
    transport.accept(socket as unknown as ServerSocket)
    socket.close(1006, 'gone')
    expect(bot.status).toBe(Status.RECONNECT)
    await expect(bot.internal.getStatus()).rejects.toThrow(/has closed/)
    await transport.stop()
    await ctx.fiber.dispose()
  })
})
