import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeWebSocket, mountOneBot, until } from './mount.ts'

/** The socket type the `http` service opens. */
type Socket = ReturnType<Context['http']['ws']>

/** Every socket the adapter dials, with the headers it asked for. */
function hookWebSocket(ctx: Context) {
  const dials: { url: string; headers: Headers }[] = []
  const sockets: FakeWebSocket[] = []
  ctx.on('http/websocket', (url, init) => {
    dials.push({
      url: url.href,
      headers: new Headers(init.headers as Record<string, string> | undefined),
    })
    const socket = new FakeWebSocket()
    sockets.push(socket)
    return socket as unknown as Socket
  })
  return { dials, sockets }
}

/** Answer the outstanding action frame of a socket. */
function answer(
  socket: FakeWebSocket,
  data: unknown = { user_id: 10000, nickname: 'Bot' },
  retcode = 0,
): void {
  const frames = socket.frames()
  const frame = frames[frames.length - 1]!
  socket.receive({ status: 'ok', retcode, data, echo: frame.echo })
}

/** Complete the login handshake of the first socket. */
async function handshake(
  socket: FakeWebSocket,
  data: unknown = { user_id: 10000, nickname: 'Bot' },
): Promise<void> {
  socket.open()
  await until(() => socket.frames().length === 1)
  expect(socket.frames()[0]?.action).toBe('get_login_info')
  answer(socket, data)
}

/** Mount a forward WebSocket bot with small retry intervals. */
async function mountWs(
  ws: Partial<{
    retryTimes: number
    retryInterval: number
    retryLazy: number
  }> = {},
) {
  const mounted = await mountOneBot({
    protocol: 'ws',
    endpoint: 'ws://127.0.0.1:6700',
  })
  Object.assign(mounted.bot.config.ws, { retryInterval: 10, retryLazy: 20 }, ws)
  return mounted
}

afterEach(() => {
  vi.useRealTimers()
})

describe('forward WebSocket transport', () => {
  it('starts without waiting for the implementation and keeps dialing', async () => {
    const { ctx, bot } = await mountWs()
    const { sockets } = hookWebSocket(ctx)
    await bot.connect()
    expect(sockets).toHaveLength(1)
    sockets[0]!.emit('error', { message: 'ECONNREFUSED' })
    await until(() => sockets.length === 2)
    expect(bot.status).toBe(Status.RECONNECT)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('spends the fast-retry budget, then waits the lazy interval, and never gives up', async () => {
    vi.useFakeTimers()
    const { ctx, bot } = await mountWs({
      retryTimes: 2,
      retryInterval: 100,
      retryLazy: 5_000,
    })
    const { sockets } = hookWebSocket(ctx)
    await bot.connect()
    expect(sockets).toHaveLength(1)

    sockets[0]!.emit('error', { message: 'refused' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(99)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(2)

    sockets[1]!.emit('error', { message: 'refused' })
    await vi.advanceTimersByTimeAsync(100)
    expect(sockets).toHaveLength(3)

    sockets[2]!.emit('error', { message: 'refused' })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(sockets).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(4)
    // Reaching the budget never ends the loop.
    sockets[3]!.emit('error', { message: 'refused' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sockets).toHaveLength(5)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('dials again at the fast interval after a successful connection closed', async () => {
    const { ctx, bot } = await mountWs({
      retryTimes: 0,
      retryInterval: 15,
      retryLazy: 500,
    })
    const { sockets } = hookWebSocket(ctx)
    await bot.connect()
    await handshake(sockets[0]!)
    await until(() => bot.status === Status.ONLINE)
    sockets[0]!.close(1000, 'done')
    await until(() => sockets.length === 2, 1_000)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('sends the access token as a Bearer header', async () => {
    const { ctx, bot } = await mountOneBot({
      protocol: 'ws',
      endpoint: 'ws://127.0.0.1:6700',
      token: 's3cret',
    })
    const { dials } = hookWebSocket(ctx)
    await bot.connect()
    expect(dials[0]?.url).toBe('ws://127.0.0.1:6700/')
    expect(dials[0]?.headers.get('authorization')).toBe('Bearer s3cret')
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('sends no Authorization header without a token', async () => {
    const { ctx, bot } = await mountWs()
    const { dials } = hookWebSocket(ctx)
    await bot.connect()
    expect(dials[0]?.headers.get('authorization')).toBeNull()
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('publishes an event received on the socket', async () => {
    const { ctx, bot } = await mountWs()
    const { sockets } = hookWebSocket(ctx)
    const sessions: string[] = []
    bot.receive = async (session) => {
      sessions.push(session.event.id ?? '')
    }
    await bot.connect()
    await handshake(sockets[0]!)
    sockets[0]!.receive({
      post_type: 'message',
      message_type: 'group',
      group_id: 200,
      message_id: 7,
      time: 1_700_000_000,
      sender: { user_id: 300, nickname: 'Ann' },
      message: [{ type: 'text', data: { text: 'hi' } }],
    })
    await until(() => sessions.length === 1)
    expect(sessions[0]).toBe('message:7:1700000000')
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('delivers an action answer to the call waiting for it', async () => {
    const { ctx, bot } = await mountWs()
    const { sockets } = hookWebSocket(ctx)
    await bot.connect()
    await handshake(sockets[0]!)
    await until(() => bot.status === Status.ONLINE)
    const pending = bot.internal.getStatus()
    await until(() => sockets[0]!.frames().length === 2)
    const frame = sockets[0]!.frames()[1]!
    expect(frame.action).toBe('get_status')
    sockets[0]!.receive({
      status: 'ok',
      retcode: 0,
      data: { online: true, good: true },
      echo: frame.echo,
    })
    await expect(pending).resolves.toMatchObject({ online: true })
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('refuses pending and later calls once the socket closed', async () => {
    const { ctx, bot } = await mountWs({
      retryLazy: 10_000,
      retryInterval: 10_000,
    })
    const { sockets } = hookWebSocket(ctx)
    await bot.connect()
    await handshake(sockets[0]!)
    await until(() => bot.status === Status.ONLINE)
    const pending = bot.internal.getStatus()
    await until(() => sockets[0]!.frames().length === 2)
    sockets[0]!.close(1006, 'gone')
    await expect(pending).rejects.toThrow(/has closed/)
    await expect(bot.internal.getStatus()).rejects.toThrow(/has closed/)
    const classified = bot.classify(
      new Error('onebot: the WebSocket connection has closed'),
    )
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('stops the loop and goes offline when the identity does not match', async () => {
    const { ctx, bot } = await mountWs()
    const { sockets } = hookWebSocket(ctx)
    const errors = vi.spyOn(ctx.logger, 'error')
    await bot.connect()
    await handshake(sockets[0]!, { user_id: 99999, nickname: 'Other' })
    await until(() => bot.error !== undefined)
    expect(errors).toHaveBeenCalled()
    expect(String(bot.error)).toContain('selfId')
    expect(bot.status).toBe(Status.OFFLINE)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(sockets).toHaveLength(1)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('treats a refused login call as a transport failure and retries', async () => {
    const { ctx, bot } = await mountWs()
    const { sockets } = hookWebSocket(ctx)
    const warnings = vi.spyOn(ctx.logger, 'warn')
    await bot.connect()
    sockets[0]!.open()
    await until(() => sockets[0]!.frames().length === 1)
    answer(sockets[0]!, null, 100)
    await until(() => sockets.length === 2, 1_000)
    expect(warnings).toHaveBeenCalled()
    expect(bot.status).not.toBe(Status.ONLINE)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('disconnects the socket and waits for the loop to unwind', async () => {
    const { ctx, bot } = await mountWs()
    const { sockets } = hookWebSocket(ctx)
    await bot.connect()
    await handshake(sockets[0]!)
    await until(() => bot.status === Status.ONLINE)
    await bot.stop()
    expect(sockets[0]!.closed?.code).toBe(1000)
    expect(bot.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })
})
