import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  answering,
  envelope,
  eventFrame,
  helloFrame,
  hookApi,
  hookWebSocket,
  messageEvent,
  mountKook,
  until,
} from './mount.ts'

const contexts: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount a WebSocket bot whose gateway and identity endpoints are answered locally. */
async function mountWs(overrides: Parameters<typeof mountKook>[0] = {}) {
  const mounted = await mountKook(overrides)
  contexts.push(mounted.ctx)
  const calls = hookApi(
    mounted.ctx,
    answering({
      '/api/v3/user/me': () =>
        envelope({ id: 10000, username: 'Bot', avatar: '' }),
      '/api/v3/gateway/index': () => envelope({ url: 'wss://gateway.test/ws' }),
    }),
  )
  const sockets = hookWebSocket(mounted.ctx)
  return { ...mounted, calls, ...sockets }
}

/** Flush pending microtasks and zero-delay timers. */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

/** Complete the handshake of one socket under real timers. */
async function hello(
  socket: ReturnType<typeof hookWebSocket>['sockets'][number],
): Promise<void> {
  socket.open()
  await flush()
  socket.receive(helloFrame())
  await flush()
}

describe('gateway connection', () => {
  it('fetches a fresh gateway before every dial and sends the bot token', async () => {
    const { ctx, bot, calls, sockets, dials } = await mountWs({
      ws: { retryTimes: 6, retryInterval: 10, retryLazy: 20 },
    })
    await bot.connect()
    await until(() => sockets.length === 1)
    await hello(sockets[0]!)
    await until(() => bot.status === Status.ONLINE)
    sockets[0]!.close(1000, 'done')
    await until(() => sockets.length === 2)
    const gateways = calls.filter(
      (call) => call.path === '/api/v3/gateway/index',
    )
    expect(gateways).toHaveLength(2)
    expect(gateways[0]!.query.get('compress')).toBe('0')
    expect(dials[0]!.url).toBe('wss://gateway.test/ws')
    expect(dials[0]!.headers.get('authorization')).toBe('Bot kook-token')
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('goes online when HELLO arrives', async () => {
    const { bot, sockets } = await mountWs()
    await bot.connect()
    await until(() => sockets.length === 1)
    await hello(sockets[0]!)
    expect(bot.status).toBe(Status.ONLINE)
    await bot.disconnect()
  })

  it('closes the socket and redials when HELLO misses its six-second deadline', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs({
      ws: { retryTimes: 6, retryInterval: 100, retryLazy: 1_000 },
    })
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(1)
    sockets[0]!.open()
    await vi.advanceTimersByTimeAsync(5_999)
    expect(sockets[0]!.closed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets[0]!.closed?.code).toBe(1000)
    await vi.advanceTimersByTimeAsync(100)
    expect(sockets).toHaveLength(2)
    await bot.disconnect()
  })

  it('ignores a malformed frame and keeps the connection', async () => {
    const { ctx, bot, sockets } = await mountWs()
    const warnings = vi.spyOn(ctx.logger, 'warn')
    await bot.connect()
    await until(() => sockets.length === 1)
    await hello(sockets[0]!)
    sockets[0]!.receive('not json')
    await flush()
    expect(warnings).toHaveBeenCalled()
    expect(sockets[0]!.closed).toBeUndefined()
    expect(bot.status).toBe(Status.ONLINE)
    await bot.disconnect()
  })
})

describe('heartbeat', () => {
  it('pings after 30 s (± 5 s) with the last received sn and clears its deadline on PONG', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs()
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    const socket = sockets[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.receive(helloFrame())
    await vi.advanceTimersByTimeAsync(0)
    socket.receive(eventFrame(messageEvent(), 5))
    await vi.advanceTimersByTimeAsync(0)
    // The jittered interval is 25–35 s; before the lower bound no heartbeat may go out.
    await vi.advanceTimersByTimeAsync(24_999)
    expect(socket.frames()).toEqual([])
    for (
      let waited = 0;
      waited < 12_000 && socket.frames().length === 0;
      waited += 500
    ) {
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(socket.frames()).toEqual([{ s: 2, sn: 5 }])
    socket.receive({ s: 3 })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(socket.closed).toBeUndefined()
    await bot.disconnect()
  })

  it('closes the socket when PONG misses its six-second deadline', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs()
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    const socket = sockets[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.receive(helloFrame())
    await vi.advanceTimersByTimeAsync(0)
    // Find the jittered heartbeat without assuming its exact delay.
    await vi.advanceTimersByTimeAsync(24_999)
    for (
      let waited = 0;
      waited < 12_000 && socket.frames().length === 0;
      waited += 500
    ) {
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(socket.frames()).toEqual([{ s: 2, sn: 0 }])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(socket.closed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(socket.closed?.code).toBe(1000)
    await bot.disconnect()
  })

  it('advances sn only after receive resolved', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs()
    let release: (() => void) | undefined
    bot.receive = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    const socket = sockets[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.receive(helloFrame())
    await vi.advanceTimersByTimeAsync(0)
    socket.receive(eventFrame(messageEvent(), 3))
    await vi.advanceTimersByTimeAsync(0)
    // The receive is still pending, so the heartbeat confirms the previous processed sn.
    await vi.advanceTimersByTimeAsync(35_000)
    expect(socket.frames()).toEqual([{ s: 2, sn: 0 }])
    socket.receive({ s: 3 })
    release?.()
    await vi.advanceTimersByTimeAsync(1)
    socket.receive(eventFrame(messageEvent({ msg_id: 'msg-2' }), 4))
    await vi.advanceTimersByTimeAsync(0)
    release?.()
    await vi.advanceTimersByTimeAsync(1)
    // Only the second receive is pending now; the next heartbeat confirms sn 3 at least.
    await vi.advanceTimersByTimeAsync(35_000)
    expect(socket.frames().at(-1)).toMatchObject({ s: 2 })
    await bot.disconnect()
  })
})

describe('reconnect and shutdown', () => {
  it('closes and redials on a reconnect signal', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs({
      ws: { retryTimes: 6, retryInterval: 100, retryLazy: 1_000 },
    })
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    const socket = sockets[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.receive(helloFrame())
    await vi.advanceTimersByTimeAsync(0)
    socket.receive({ s: 5, d: { code: 40107, err: 'expired' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.closed?.code).toBe(1000)
    await vi.advanceTimersByTimeAsync(100)
    expect(sockets).toHaveLength(2)
    await bot.disconnect()
  })

  it('stops the loop on a permanent HELLO code', async () => {
    vi.useFakeTimers()
    const { ctx, bot, sockets } = await mountWs()
    const errors = vi.spyOn(ctx.logger, 'error')
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.open()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.receive({ s: 1, d: { code: 40101 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(bot.status).toBe(Status.OFFLINE)
    expect(errors).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sockets).toHaveLength(1)
    await bot.disconnect()
  })

  it('retries an undocumented HELLO code instead of stopping', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs({
      ws: { retryTimes: 6, retryInterval: 100, retryLazy: 1_000 },
    })
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.open()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.receive({ s: 1, d: { code: 40000 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(bot.status).not.toBe(Status.OFFLINE)
    await vi.advanceTimersByTimeAsync(100)
    expect(sockets).toHaveLength(2)
    await bot.disconnect()
  })

  it('spends the fast-retry budget, then waits the lazy interval, and never gives up', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs({
      ws: { retryTimes: 2, retryInterval: 100, retryLazy: 1_000 },
    })
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(1)

    sockets[0]!.emit('error', { message: 'refused' })
    await vi.advanceTimersByTimeAsync(99)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(2)

    sockets[1]!.emit('error', { message: 'refused' })
    await vi.advanceTimersByTimeAsync(999)
    expect(sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(3)

    sockets[2]!.emit('error', { message: 'refused' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sockets).toHaveLength(4)
    await bot.disconnect()
  })

  it('dials again at the fast interval after a working connection closed', async () => {
    vi.useFakeTimers()
    const { bot, sockets } = await mountWs({
      ws: { retryTimes: 2, retryInterval: 100, retryLazy: 5_000 },
    })
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.open()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.receive(helloFrame())
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.close(1000, 'done')
    await vi.advanceTimersByTimeAsync(0)
    expect(bot.status).toBe(Status.RECONNECT)
    await vi.advanceTimersByTimeAsync(100)
    expect(sockets).toHaveLength(2)
    await bot.disconnect()
  })

  it('closes the socket and waits for the loop on disconnect', async () => {
    vi.useFakeTimers()
    const { ctx, bot, sockets } = await mountWs()
    await bot.connect()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.open()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0]!.receive(helloFrame())
    await vi.advanceTimersByTimeAsync(0)
    await bot.disconnect()
    expect(sockets[0]!.closed?.code).toBe(1000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sockets).toHaveLength(1)
    expect(ctx.bots.length).toBe(1)
  })
})
