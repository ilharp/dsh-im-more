import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it, vi } from 'vitest'
import {
  CALLBACK_TOPIC,
  CLIENT_USER_AGENT,
  DingtalkStream,
} from '../src/adapter.ts'
import type { DingtalkAck } from '../src/adapter.ts'
import {
  answering,
  callbackFrame,
  captureSessions,
  groupBody,
  hookApi,
  hookWebSocket,
  jsonAnswer,
  mountDingtalk,
  systemFrame,
  until,
} from './mount.ts'

/** The path of the Stream registration endpoint. */
const OPEN_PATH = '/v1.0/gateway/connections/open'

/** Mount one Stream transport with a fast retry budget. */
async function mountStream(
  open = () =>
    jsonAnswer({ endpoint: 'wss://stream.test/link', ticket: 'ticket-1' }),
  ws: { retryTimes: number; retryInterval: number; retryLazy: number } = {
    retryTimes: 2,
    retryInterval: 1,
    retryLazy: 200,
  },
) {
  const mounted = await mountDingtalk({ ws })
  const calls = hookApi(mounted.ctx, answering({ [OPEN_PATH]: open }))
  const { dials, sockets } = hookWebSocket(mounted.ctx)
  const transport = new DingtalkStream(mounted.bot)
  const sessions = captureSessions(mounted.bot)
  return { ...mounted, calls, dials, sockets, transport, sessions }
}

/** Open the first socket and wait for its message listener. */
async function openFirst(
  sockets: Awaited<ReturnType<typeof mountStream>>['sockets'],
) {
  await until(() => sockets.length >= 1)
  const socket = sockets[0]!
  socket.open()
  await until(() => socket.listeners.get('message') !== undefined)
  return socket
}

/** The acknowledgement frames one fake socket sent, parsed. */
function acks(socket: Awaited<ReturnType<typeof openFirst>>): DingtalkAck[] {
  return socket.sent.map((frame) => JSON.parse(frame) as DingtalkAck)
}

describe('connection registration', () => {
  it('registers the one subscribed topic before dialing', async () => {
    const { ctx, calls, dials, transport } = await mountStream()
    await transport.start()
    await until(() => dials.length === 1)
    const body = JSON.parse(String(calls[1]!.body)) as Record<string, unknown>
    expect(calls[1]!.path).toBe(OPEN_PATH)
    expect(body).toEqual({
      clientId: 'dingtest',
      clientSecret: 'secret',
      subscriptions: [{ type: 'CALLBACK', topic: CALLBACK_TOPIC }],
      ua: CLIENT_USER_AGENT,
    })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('encodes the single-use ticket and the endpoint into the socket URL', async () => {
    const { ctx, dials, transport } = await mountStream(() =>
      jsonAnswer({ endpoint: 'wss://stream.test/link', ticket: 'a/b+c=' }),
    )
    await transport.start()
    await until(() => dials.length === 1)
    expect(dials[0]).toBe('wss://stream.test/link?ticket=a%2Fb%2Bc%3D')
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('marks the bot online once the socket opens', async () => {
    const { ctx, bot, sockets } = await mountStream()
    await bot.start()
    expect(bot.status).toBe(Status.CONNECT)
    await openFirst(sockets)
    expect(bot.status).toBe(Status.ONLINE)
    await bot.disconnect()
    await ctx.fiber.dispose()
  })

  it('registers again before every dial', async () => {
    let issued = 0
    const { ctx, dials, sockets, transport } = await mountStream(() => {
      issued += 1
      return jsonAnswer({
        endpoint: 'wss://stream.test/link',
        ticket: `ticket-${issued}`,
      })
    })
    await transport.start()
    const socket = await openFirst(sockets)
    socket.close()
    await until(() => dials.length === 2)
    expect(dials).toEqual([
      'wss://stream.test/link?ticket=ticket-1',
      'wss://stream.test/link?ticket=ticket-2',
    ])
    await transport.stop()
    await ctx.fiber.dispose()
  })
})

describe('acknowledgements', () => {
  it('echoes the opaque value of a ping with the frame message id', async () => {
    const { ctx, sockets, transport } = await mountStream()
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive(systemFrame('ping', { opaque: 'opaque-1' }, 'frame-7'))
    await until(() => socket.sent.length === 1)
    expect(acks(socket)[0]).toEqual({
      code: 200,
      headers: { messageId: 'frame-7', contentType: 'application/json' },
      message: 'OK',
      data: '{"opaque":"opaque-1"}',
    })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('acknowledges a callback only after the message was received', async () => {
    const { ctx, bot, sockets, transport, sessions } = await mountStream()
    const order: string[] = []
    const receive = bot.receive.bind(bot)
    bot.receive = async (session) => {
      order.push('receive')
      await receive(session)
    }
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive(callbackFrame(groupBody(), 'frame-1'))
    await until(() => sessions.length === 1)
    await until(() => socket.sent.length === 1)
    order.push('ack')
    expect(order).toEqual(['receive', 'ack'])
    expect(acks(socket)[0]).toMatchObject({
      code: 200,
      headers: { messageId: 'frame-1', contentType: 'application/json' },
      data: '{"response":null}',
    })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('does not acknowledge a callback whose intake failed', async () => {
    const { ctx, bot, sockets, transport } = await mountStream()
    bot.receive = async () => {
      throw new Error('intake down')
    }
    const error = vi.spyOn(ctx.logger, 'error')
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive(callbackFrame(groupBody()))
    await until(() => error.mock.calls.length > 0)
    expect(socket.sent).toHaveLength(0)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('answers 404 to a topic this adapter does not subscribe to', async () => {
    const { ctx, sockets, transport } = await mountStream()
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive(
      callbackFrame(groupBody(), 'frame-2', '/v1.0/card/instances/callback'),
    )
    await until(() => socket.sent.length === 1)
    expect(acks(socket)[0]).toMatchObject({
      code: 404,
      message: 'topic not supported',
    })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('answers 404 to an event frame', async () => {
    const { ctx, sockets, transport } = await mountStream()
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive({
      specVersion: '1.0',
      type: 'EVENT',
      headers: { topic: '/v1.0/contact/user/add', messageId: 'frame-3' },
      data: '{}',
    })
    await until(() => socket.sent.length === 1)
    expect(acks(socket)[0]).toMatchObject({ code: 404 })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('ignores a frame that is not JSON', async () => {
    const { ctx, sockets, transport } = await mountStream()
    await transport.start()
    const socket = await openFirst(sockets)
    const warn = vi.spyOn(ctx.logger, 'warn')
    socket.receive('not json')
    await until(() => warn.mock.calls.length > 0)
    expect(socket.sent).toHaveLength(0)
    await transport.stop()
    await ctx.fiber.dispose()
  })
})

describe('callbacks without a message', () => {
  it('acknowledges a quota failure without inventing a message', async () => {
    const { ctx, sockets, transport, sessions } = await mountStream()
    const error = vi.spyOn(ctx.logger, 'error')
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive(callbackFrame({ errorCode: 20001, errorMessage: 'quota' }))
    await until(() => socket.sent.length === 1)
    expect(sessions).toHaveLength(0)
    expect(error.mock.calls[0]?.[0]).toContain('quota')
    expect(acks(socket)[0]).toMatchObject({ code: 200 })
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('answers 500 to a callback body that is not JSON', async () => {
    const { ctx, sockets, transport } = await mountStream()
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive(callbackFrame('not json'))
    await until(() => socket.sent.length === 1)
    expect(acks(socket)[0]).toMatchObject({ code: 500 })
    await transport.stop()
    await ctx.fiber.dispose()
  })
})

describe('connection lifecycle', () => {
  it('closes the socket and redials at once on a disconnect frame', async () => {
    const { ctx, sockets, transport } = await mountStream()
    await transport.start()
    const socket = await openFirst(sockets)
    socket.receive(
      systemFrame('disconnect', { reason: 'connection is expired' }, 'frame-4'),
    )
    await until(() => socket.closed !== undefined)
    await until(() => sockets.length === 2, 1_000)
    expect(socket.sent).toHaveLength(0)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('keeps retrying at the lazy interval once the fast budget is spent', async () => {
    const attempts: number[] = []
    const { ctx, transport } = await mountStream(() => {
      attempts.push(Date.now())
      return jsonAnswer(
        { code: 'system.error', message: 'boom' },
        { status: 500 },
      )
    })
    await transport.start()
    await until(() => attempts.length >= 4, 3_000)
    // retryTimes is 2: the first two failures retry fast, the third waits the lazy interval.
    expect(attempts[1]! - attempts[0]!).toBeLessThan(150)
    expect(attempts[3]! - attempts[2]!).toBeGreaterThanOrEqual(150)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('stops and reports the error when the credentials are refused', async () => {
    const { ctx, bot, calls, transport } = await mountStream(() =>
      jsonAnswer(
        { code: 'invalidClientIdOrSecret', message: 'bad secret' },
        { status: 400 },
      ),
    )
    const error = vi.spyOn(ctx.logger, 'error')
    await transport.start()
    await until(() => bot.error !== undefined)
    expect(bot.status).toBe(Status.OFFLINE)
    const logged = error.mock.calls
      .map((args) => args.map(String).join(' '))
      .join(' | ')
    expect(logged).toContain('bad secret')
    await new Promise((resolve) => setTimeout(resolve, 30))
    // The registration is not retried once the credentials are refused.
    expect(calls.filter((call) => call.path === OPEN_PATH)).toHaveLength(1)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('stops after a run of authentication refusals', async () => {
    const { ctx, bot, calls, transport } = await mountStream(() =>
      jsonAnswer(
        { code: 'some.gateway.refusal', message: 'no' },
        { status: 401 },
      ),
    )
    await transport.start()
    await until(() => bot.error !== undefined, 3_000)
    expect(bot.status).toBe(Status.OFFLINE)
    expect(calls.length).toBeGreaterThanOrEqual(3)
    await transport.stop()
    await ctx.fiber.dispose()
  })

  it('closes the socket and waits for the loop on stop', async () => {
    const { ctx, sockets, transport } = await mountStream()
    await transport.start()
    const socket = await openFirst(sockets)
    await transport.stop()
    expect(socket.closed?.code).toBe(1000)
    await ctx.fiber.dispose()
  })

  it('returns from connect without waiting for the first handshake', async () => {
    const { ctx, bot } = await mountStream()
    hookApi(ctx, answering({}))
    const started = Date.now()
    await bot.start()
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(bot.status).toBe(Status.CONNECT)
    await bot.stop()
    expect(bot.status).toBe(Status.OFFLINE)
    await ctx.fiber.dispose()
  })
})
