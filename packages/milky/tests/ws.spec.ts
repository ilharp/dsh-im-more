import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MilkyIdentityError } from '../src/errors.ts'
import {
  event,
  groupMessage,
  identityAnswer,
  mountOnline,
  mountPlugin,
  ok,
  seg,
  waitFor,
  waitForSocket,
} from './fixtures.ts'
import type { ApiAnswer } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(ctx: Context): void {
  contexts.push(ctx)
}

/** A login answer that waits for the test to open its gate. */
function gatedIdentity(): { answer: ApiAnswer; release: () => void } {
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const base = identityAnswer()
  return {
    release,
    answer: async (call) => {
      if (call.api === 'get_login_info') await gate
      return typeof base === 'function' ? await base(call) : base
    },
  }
}

describe('connection lifecycle', () => {
  it('does not report online before the identity read answered', async () => {
    const { answer, release } = gatedIdentity()
    const mounted = await mountPlugin({}, answer)
    track(mounted.ctx)
    const socket = await waitForSocket(mounted)
    socket.open()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mounted.bot.status).toBe(Status.CONNECT)
    release()
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    expect(mounted.bot.user?.name).toBe('Bot')
  })

  it('delivers a frame to the host in arrival order', async () => {
    const mounted = await mountOnline()
    track(mounted.ctx)
    const received: Session[] = []
    mounted.ctx.on('message', (session) => {
      received.push(session)
    })
    const socket = mounted.sockets[0]!
    socket.receive(event('message_receive', groupMessage([seg.text('first')])))
    socket.receive(
      event(
        'message_receive',
        groupMessage([seg.text('second')], { message_seq: 7789 }),
      ),
    )
    await waitFor(() => received.length === 2, 'two messages')
    expect(received.map((session) => session.event.id)).toEqual([
      'g:123456:7788',
      'g:123456:7789',
    ])
    expect(
      received.map((session) => session.message?.content.children[0]?.type),
    ).toEqual(['p', 'p'])
  })

  it('drops a frame whose intake threw and keeps handling the next one', async () => {
    const mounted = await mountOnline()
    track(mounted.ctx)
    const errors = vi.spyOn(mounted.ctx.logger, 'error')
    const received: string[] = []
    let calls = 0
    mounted.bot.receive = async (session) => {
      calls += 1
      if (calls === 1) throw new Error('intake unavailable')
      received.push(session.event.id ?? '')
    }
    const socket = mounted.sockets[0]!
    socket.receive(event('message_receive', groupMessage([seg.text('first')])))
    socket.receive(
      event(
        'message_receive',
        groupMessage([seg.text('second')], { message_seq: 7789 }),
      ),
    )
    await waitFor(() => received.length === 1, 'the second message')
    expect(received).toEqual(['g:123456:7789'])
    expect(errors).toHaveBeenCalledWith(
      'milky: event %s could not be received: %s',
      'g:123456:7788',
      'intake unavailable',
    )
  })

  it('ignores a frame that is not JSON and keeps the connection', async () => {
    const mounted = await mountOnline()
    track(mounted.ctx)
    const warns = vi.spyOn(mounted.ctx.logger, 'warn')
    const received: Session[] = []
    mounted.ctx.on('message', (session) => {
      received.push(session)
    })
    const socket = mounted.sockets[0]!
    socket.receiveRaw('not json at all')
    socket.receive(event('message_receive', groupMessage([seg.text('after')])))
    await waitFor(() => received.length === 1, 'the frame after the bad one')
    expect(
      warns.mock.calls.some((call) => String(call[0]).includes('not JSON')),
    ).toBe(true)
    expect(mounted.bot.status).toBe(Status.ONLINE)
  })
})

describe('reconnect budget', () => {
  const failingIdentity = (): ApiAnswer => (call) =>
    call.api === 'get_login_info'
      ? new Response('unauthorized', { status: 401 })
      : ok()

  it('retries at the fast interval, then at the lazy one', async () => {
    const mounted = await mountPlugin(
      { ws: { retryTimes: 1, retryIntervalMs: 5, retryLazyMs: 200 } },
      failingIdentity(),
    )
    track(mounted.ctx)
    const warnings = vi.spyOn(mounted.ctx.logger, 'warn')
    mounted.sockets[0]!.open()
    // The first failure is retried after the fast interval.
    await waitFor(() => mounted.sockets.length === 2, 'the fast retry')
    expect(mounted.bot.status).toBe(Status.RECONNECT)
    mounted.sockets[1]!.open()
    // The budget is spent now, so the next attempt waits for the lazy interval instead.
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mounted.sockets.length).toBe(2)
    await waitFor(() => mounted.sockets.length === 3, 'the lazy retry')
    expect(
      warnings.mock.calls.some((call) =>
        call.some((arg) => String(arg).includes('connection failed')),
      ),
    ).toBe(true)
  })

  it('keeps retrying instead of stopping', async () => {
    const mounted = await mountPlugin(
      { ws: { retryTimes: 0, retryIntervalMs: 5, retryLazyMs: 5 } },
      failingIdentity(),
    )
    track(mounted.ctx)
    for (let index = 0; index < 3; index++) {
      await waitFor(
        () => mounted.sockets.length === index + 1,
        `socket ${index + 1}`,
      )
      mounted.sockets[index]!.open()
    }
    await waitFor(() => mounted.sockets.length === 4, 'the fourth attempt')
    expect(mounted.bot.status).toBe(Status.RECONNECT)
    expect(mounted.bot.status).not.toBe(Status.OFFLINE)
  })
})

describe('frame identity', () => {
  it('goes offline and stops for a frame of another account', async () => {
    const mounted = await mountOnline()
    track(mounted.ctx)
    const socket = mounted.sockets[0]!
    socket.receive(
      event('message_receive', groupMessage([seg.text('x')]), 99999),
    )
    await waitFor(
      () => mounted.bot.status === Status.OFFLINE,
      'the bot to go offline',
    )
    expect(mounted.bot.error).toBeInstanceOf(MilkyIdentityError)
    const sockets = mounted.sockets.length
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(mounted.sockets.length).toBe(sockets)
  })
})

describe('shutdown', () => {
  it('waits for the frame being handled and drops the ones that had not started', async () => {
    const mounted = await mountOnline()
    track(mounted.ctx)
    const warns = vi.spyOn(mounted.ctx.logger, 'warn')
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const received: string[] = []
    mounted.bot.receive = async (session) => {
      received.push(session.event.id ?? '')
      if (received.length === 1) await gate
    }
    const socket = mounted.sockets[0]!
    socket.receive(event('message_receive', groupMessage([seg.text('one')])))
    socket.receive(
      event(
        'message_receive',
        groupMessage([seg.text('two')], { message_seq: 7789 }),
      ),
    )
    socket.receive(
      event(
        'message_receive',
        groupMessage([seg.text('three')], { message_seq: 7790 }),
      ),
    )
    await waitFor(() => received.length === 1, 'the first frame to start')
    let settled = false
    const stopping = mounted.bot.stop().then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    expect(
      warns.mock.calls.some((call) =>
        String(call[0]).includes('had not started yet'),
      ),
    ).toBe(true)
    release()
    await stopping
    expect(settled).toBe(true)
    expect(received).toEqual(['g:123456:7788'])
  })

  it('keeps frames already received when the socket closes', async () => {
    const mounted = await mountOnline()
    track(mounted.ctx)
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const received: string[] = []
    mounted.bot.receive = async (session) => {
      received.push(session.event.id ?? '')
      if (received.length === 1) await gate
    }
    const socket = mounted.sockets[0]!
    socket.receive(event('message_receive', groupMessage([seg.text('one')])))
    socket.receive(
      event(
        'message_receive',
        groupMessage([seg.text('two')], { message_seq: 7789 }),
      ),
    )
    await waitFor(() => received.length === 1, 'the first frame to start')
    socket.close(1006, 'network')
    release()
    await waitFor(
      () => received.length === 2,
      'the queued frame after the close',
    )
    expect(received).toEqual(['g:123456:7788', 'g:123456:7789'])
  })
})
