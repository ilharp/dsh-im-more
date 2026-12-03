import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import { SlackFatalError, SlackSocketMode } from '../src/index.ts'
import {
  answering,
  eventsApi,
  HELLO,
  hookApi,
  hookWebSocket,
  jsonAnswer,
  mountSlack,
  until,
} from './mount.ts'

const WS_URL = 'wss://slack.test/link'

/** Mount one Socket Mode transport with a fast retry budget. */
async function mountSocket(
  open: () => Response | Promise<Response> = () =>
    jsonAnswer({ ok: true, url: WS_URL }),
  ws: { retryTimes: number; retryInterval: number; retryLazy: number } = {
    retryTimes: 2,
    retryInterval: 1,
    retryLazy: 200,
  },
) {
  const mounted = await mountSlack({ ws })
  const calls = hookApi(
    mounted.ctx,
    answering({ '/api/apps.connections.open': open }),
  )
  const { dials, sockets } = hookWebSocket(mounted.ctx)
  const transport = new SlackSocketMode(mounted.bot)
  return { ...mounted, calls, dials, sockets, transport }
}

/** One message event as the socket delivers it. */
function messageEvent(overrides: Record<string, unknown> = {}) {
  return {
    type: 'message',
    text: 'hello',
    ts: '1750000000.000100',
    channel: 'C1',
    channel_type: 'channel',
    user: 'U1',
    ...overrides,
  }
}

describe('connection lifecycle', () => {
  it('asks for a connection URL and dials it', async () => {
    const { ctx, bot, calls, dials, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => dials.length === 1)
    expect(calls[0]!.path).toBe('/api/apps.connections.open')
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer xapp-test')
    expect(dials[0]).toBe(WS_URL)
    expect(sockets[0]!.closed).toBeUndefined()
    await transport.stop()
    await ctx.fiber.dispose()
    void bot
  })

  it('asks for a fresh URL before every dial', async () => {
    let issued = 0
    const { ctx, dials, sockets, transport } = await mountSocket(() => {
      issued += 1
      return jsonAnswer({ ok: true, url: `${WS_URL}-${issued}` })
    })
    await transport.start()
    await until(() => sockets.length === 1)
    sockets[0]!.open()
    await until(() => sockets[0]!.listeners.get('message') !== undefined)
    sockets[0]!.receive(HELLO)
    sockets[0]!.close()
    await until(() => dials.length === 2)
    expect(dials).toEqual([`${WS_URL}-1`, `${WS_URL}-2`])
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('goes online when hello arrives', async () => {
    const { ctx, bot, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    sockets[0]!.open()
    await until(() => sockets[0]!.listeners.get('message') !== undefined)
    sockets[0]!.receive(HELLO)
    await until(() => bot.status === Status.ONLINE)
    expect(bot.status).toBe(Status.ONLINE)
    await transport.stop()
    await ctx.fiber.dispose()
  })
})

describe('event delivery', () => {
  it('acknowledges an envelope before intake sees it', async () => {
    const { ctx, bot, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    let framesAtReceive = -1
    bot.receive = async () => {
      framesAtReceive = socket.frames().length
    }
    socket.receive(eventsApi(messageEvent()))
    await until(() => framesAtReceive >= 0)
    expect(framesAtReceive).toBe(1)
    expect(socket.frames()[0]).toEqual({ envelope_id: 'env-1' })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('logs a failed intake although the envelope is already acknowledged', async () => {
    const { ctx, bot, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    const error = vi.spyOn(ctx.logger, 'error')
    let reached = false
    bot.receive = async () => {
      reached = true
      throw new Error('storage is down')
    }
    socket.receive(eventsApi(messageEvent()))
    await until(() => reached)
    await until(() => error.mock.calls.length > 0)
    expect(socket.frames()[0]).toEqual({ envelope_id: 'env-1' })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('acknowledges an envelope it does not handle', async () => {
    const { ctx, bot, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    let received = 0
    bot.receive = async () => {
      received += 1
    }
    socket.receive(eventsApi(messageEvent({ type: 'channel_left' })))
    await until(() => socket.frames().length === 1)
    expect(received).toBe(0)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('acknowledges and drops an interactive envelope', async () => {
    const { ctx, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    socket.receive({ type: 'interactive', envelope_id: 'env-9' })
    await until(() => socket.frames().length === 1)
    expect(socket.frames()[0]).toEqual({ envelope_id: 'env-9' })
    await transport.stop()
    await ctx.fiber.dispose()
  })
})

describe('disconnect frames', () => {
  it('keeps the connection on a warning', async () => {
    const { ctx, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    socket.receive({ type: 'disconnect', reason: 'warning' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(socket.closed).toBeUndefined()
    expect(sockets).toHaveLength(1)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('closes and redials on a refresh request', async () => {
    const { ctx, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    socket.receive({ type: 'disconnect', reason: 'refresh_requested' })
    await until(() => socket.closed !== undefined)
    await until(() => sockets.length === 2)
    expect(sockets[0]!.closed?.code).toBe(1000)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('closes and redials on a reason it does not know', async () => {
    const { ctx, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    socket.receive({ type: 'disconnect', reason: 'link_disabled' })
    await until(() => sockets.length === 2)
    await transport.stop()
    await ctx.fiber.dispose()
  })
})

describe('failure handling', () => {
  it('stops the loop when the app token is refused', async () => {
    const { ctx, bot, calls, transport } = await mountSocket(() =>
      jsonAnswer({ ok: false, error: 'invalid_auth' }),
    )
    await transport.start()
    await until(() => calls.length >= 1)
    await until(() => bot.error !== undefined)
    expect(bot.status).toBe(Status.OFFLINE)
    expect(bot.error).toBeInstanceOf(SlackFatalError)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(calls).toHaveLength(1)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('uses the lazy interval once the fast budget is spent', async () => {
    const attempts: number[] = []
    const { ctx, transport } = await mountSocket(() => {
      attempts.push(Date.now())
      return jsonAnswer({ ok: false, error: 'unknown_error' })
    })
    await transport.start()
    await until(() => attempts.length >= 4, 3_000)
    // retryTimes is 2: the first two failures retry fast, the third waits the lazy interval.
    expect(attempts[3]! - attempts[2]!).toBeGreaterThanOrEqual(150)
    expect(attempts[1]! - attempts[0]!).toBeLessThan(150)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('returns to the fast interval after a greeted connection', async () => {
    let issued = 0
    const attempts: number[] = []
    const { ctx, sockets, transport } = await mountSocket(() => {
      issued += 1
      attempts.push(Date.now())
      if (issued <= 2) return jsonAnswer({ ok: false, error: 'unknown_error' })
      return jsonAnswer({ ok: true, url: `${WS_URL}-${issued}` })
    })
    await transport.start()
    await until(() => sockets.length === 1, 3_000)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    socket.receive(HELLO)
    socket.close()
    await until(() => attempts.length >= 4, 3_000)
    // Two failures had been counted; the greeting cleared them, so this dial is immediate.
    expect(attempts[3]! - attempts[2]!).toBeLessThan(150)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('stops the loop and closes the socket', async () => {
    const { ctx, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    await transport.stop()
    expect(socket.closed?.code).toBe(1000)
    await ctx.fiber.dispose()
  })
})

describe('frame noise', () => {
  it('ignores a frame that is not JSON', async () => {
    const { ctx, sockets, transport } = await mountSocket()
    await transport.start()
    await until(() => sockets.length === 1)
    const socket = sockets[0]!
    socket.open()
    await until(() => socket.listeners.get('message') !== undefined)
    const warn = vi.spyOn(ctx.logger, 'warn')
    socket.receive('not json')
    await until(() => warn.mock.calls.length > 0)
    expect(socket.sent).toHaveLength(0)
    await transport.stop()
    await ctx.fiber.dispose()
  })
})
