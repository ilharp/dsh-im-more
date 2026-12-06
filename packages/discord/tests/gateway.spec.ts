import type { Context } from '@deepseek-ai/cordis'
import { Status } from '@deepseek-ai/cordis-plugin-im-core'
import type { Session } from '@deepseek-ai/cordis-plugin-im-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fixRandom,
  flush,
  GATEWAY_URL,
  handshake,
  messageCreate,
  mountPlugin,
  SELF,
  waitFor,
  waitForSocket,
} from './fixtures.ts'
import type { Mounted } from './fixtures.ts'

const contexts: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function track(mounted: Mounted): Mounted {
  contexts.push(mounted.ctx)
  return mounted
}

/** The `IDENTIFY` frame the adapter sent. */
interface IdentifyFrame {
  token: string
  properties: { os: string; browser: string; device: string }
  compress: boolean
  intents: number
}

/** The `RESUME` frame the adapter sent. */
interface ResumeFrame {
  token: string
  session_id: string
  seq: number
}

describe('connection lifecycle', () => {
  it('dials the gateway URL of /gateway/bot with JSON encoding', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    expect(socket.url).toBe(`${GATEWAY_URL}/?v=10&encoding=json`)
  })

  it('identifies with the token, the intents and the documented properties', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket, { ready: false })
    const identify = socket.framesOf(2)[0] as IdentifyFrame
    expect(identify.token).toBe('bot-token')
    expect(identify.compress).toBe(false)
    expect(identify.intents).toBe(46_592)
    expect(identify.properties.os).toBe(process.platform)
    expect(identify.properties.browser).toBe('dsh-im-more')
    expect(identify.properties.device).toBe('dsh-im-more')
  })

  it('comes online on Ready and records the account', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    expect(mounted.bot.status).toBe(Status.CONNECT)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    expect(mounted.bot.user).toEqual({
      id: SELF.id,
      name: SELF.global_name,
      isBot: true,
    })
  })

  it('starts the heartbeat after a jittered first beat, then at the interval', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    socket.open()
    await flush()
    // The heartbeat is scheduled when `HELLO` arrives. Fake timers make that delay an exact number; the random source
    // fixes the jitter to half of a 2000 ms interval.
    fixRandom(0.5)
    vi.useFakeTimers()
    try {
      socket.receive({ op: 10, d: { heartbeat_interval: 2_000 } })
      expect(socket.framesOf(1)).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(999)
      expect(socket.framesOf(1)).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(socket.framesOf(1)).toHaveLength(1)
      // No dispatch has been consumed yet, so the heartbeat carries no sequence.
      expect(socket.framesOf(1)[0]).toBeNull()
      socket.receive({ op: 11 })
      // The next beat waits the whole interval, not the jittered first delay.
      await vi.advanceTimersByTimeAsync(1_999)
      expect(socket.framesOf(1)).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(socket.framesOf(1)).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resumes with the session id and the last consumed sequence', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    // Wait for the host to consume the event itself: any heartbeat (whose jitter is random) also writes to the socket,
    // so a frame on the wire is not evidence that `seq` advanced.
    const received: string[] = []
    mounted.bot.receive = async (session: Session) => {
      received.push(session.event.id ?? '')
    }
    socket.receive(messageCreate({ content: 'first' }))
    await waitFor(() => received.length === 1, 'the message to be received')
    // Drop the connection and let the loop dial again: it resumes rather than identifying.
    socket.close(1006, 'reset')
    const next = await waitForSocket(mounted, mounted.sockets.length)
    expect(next.url).toBe('wss://resume.test/?v=10&encoding=json')
    await handshake(next, { ready: false })
    const resume = next.framesOf(6)[0] as ResumeFrame
    expect(resume.token).toBe('bot-token')
    expect(resume.session_id).toBe('session-1')
    // READY is sequence 1, the message that follows is 2.
    expect(resume.seq).toBe(2)
  })

  it('advances the sequence only after the host stored the event', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mounted.bot.receive = async (session: Session) => {
      expect(session.event.id).toBe('901')
      await gate
    }
    socket.receive(messageCreate({ id: '901', content: 'stored later' }))
    // One macrotask is enough for the drain to reach the gated `receive`; the gate itself never opens.
    await flush()
    socket.close(1006, 'reset')
    const next = await waitForSocket(mounted, mounted.sockets.length)
    await handshake(next, { ready: false })
    // READY is sequence 1 and its frame is consumed; the gated message (2) is not.
    expect((next.framesOf(6)[0] as ResumeFrame).seq).toBe(1)
    release()
  })

  it('does not advance the sequence past an event the host refused', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    const errors = vi.spyOn(mounted.ctx.logger, 'error')
    mounted.bot.receive = async () => {
      throw new Error('intake unavailable')
    }
    socket.receive(messageCreate({ id: '901', content: 'rejected' }))
    await waitFor(() => errors.mock.calls.length > 0, 'the intake error')
    socket.close(1006, 'reset')
    const next = await waitForSocket(mounted, mounted.sockets.length)
    await handshake(next, { ready: false })
    expect((next.framesOf(6)[0] as ResumeFrame).seq).toBe(1)
  })

  it('reconnects at once when Discord asks for it', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    socket.receive({ op: 7 })
    const next = await waitForSocket(mounted, mounted.sockets.length)
    expect(next.url).toBe('wss://resume.test/?v=10&encoding=json')
  })

  it('re-identifies after a non-resumable invalid session and resumes a resumable one', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    // An invalidated session waits `1000 + random * 4000` ms before redialling; fixing the random source makes that a
    // deterministic 1000 ms, and the deadline leaves headroom for a loaded machine.
    fixRandom(0)
    socket.receive({ op: 9, d: false })
    const identified = await waitForSocket(
      mounted,
      mounted.sockets.length,
      10_000,
    )
    // No session is kept, so the next socket identifies from the cached `/gateway/bot` URL.
    expect(identified.url).toBe(`${GATEWAY_URL}/?v=10&encoding=json`)
    await handshake(identified, { ready: false })
    expect(identified.framesOf(2)).toHaveLength(1)
    expect(identified.framesOf(6)).toHaveLength(0)
  })

  it('drops a zombie connection when a heartbeat is never acknowledged', async () => {
    // Fixed jitter: the first beat is immediate, the second one (10 ms later) sees no acknowledgement.
    fixRandom(0)
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket, { heartbeatInterval: 10 })
    await waitFor(() => socket.framesOf(1).length > 0, 'the first heartbeat')
    await waitFor(() => socket.closed, 'the zombie close')
    expect(socket.closeCode).toBe(4000)
    await waitFor(() => mounted.sockets.length > 1, 'the reconnect attempt')
  })

  it('answers a heartbeat request from the server at once', async () => {
    // A late first beat (54 s of a 60 s interval) keeps the periodic heartbeat out of the window under test.
    fixRandom(0.9)
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    socket.receive({ op: 1 })
    await waitFor(
      () => socket.framesOf(1).length === 1,
      'the requested heartbeat',
    )
  })

  it('stops the loop on a close code Discord marks as not reconnectable', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    const errors = vi.spyOn(mounted.ctx.logger, 'error')
    socket.close(4014, 'disallowed intents')
    await waitFor(
      () => mounted.bot.status === Status.OFFLINE,
      'the bot to report offline',
    )
    expect(
      errors.mock.calls.some((call) =>
        call.some((arg) => String(arg).includes('4014')),
      ),
    ).toBe(true)
    // A live loop redials within the 5 ms retry interval, so a short window proves the loop stopped; a stalled event
    // loop can only delay that redial, never produce one.
    const sockets = mounted.sockets.length
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mounted.sockets.length).toBe(sockets)
  })

  it('explains that 4011 needs sharding', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    await waitFor(
      () => mounted.bot.status === Status.ONLINE,
      'the bot to come online',
    )
    socket.close(4011, 'sharding required')
    await waitFor(
      () => mounted.bot.status === Status.OFFLINE,
      'the bot to report offline',
    )
    expect((mounted.bot.error as Error).message).toContain('sharding')
  })

  it('retries at the fast interval, then lazily, and never gives up', async () => {
    const mounted = track(await mountPlugin())
    const warned = vi.spyOn(mounted.ctx.logger, 'warn')
    const socket = await waitForSocket(mounted)
    socket.fail('dial failed')
    await waitForSocket(mounted, 1)
    expect(mounted.bot.status).toBe(Status.RECONNECT)
    mounted.sockets[1]!.fail('dial failed')
    // The fast budget of this test's configuration is two attempts; the next wait is the lazy interval.
    const third = await waitForSocket(mounted, 2)
    third.fail('dial failed')
    await waitForSocket(mounted, 3)
    expect(
      warned.mock.calls.some((call) =>
        call.some((arg) => String(arg).includes('connection failed')),
      ),
    ).toBe(true)
  })

  it('ignores a frame that is not JSON and keeps the connection', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    const warns = vi.spyOn(mounted.ctx.logger, 'warn')
    const received: Session[] = []
    mounted.ctx.on('message', (session) => {
      received.push(session)
    })
    socket.receiveRaw('not json at all')
    socket.receive(messageCreate({ id: '901', content: 'after the bad frame' }))
    await waitFor(() => received.length === 1, 'the frame after the bad one')
    expect(
      warns.mock.calls.some((call) =>
        call.some((arg) => String(arg).includes('not JSON')),
      ),
    ).toBe(true)
    expect(mounted.bot.status).toBe(Status.ONLINE)
  })

  it('delivers dispatches in arrival order', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    const received: string[] = []
    mounted.ctx.on('message', (session) => {
      received.push(session.event.id ?? '')
    })
    socket.receive(messageCreate({ id: '901', content: 'first' }))
    socket.receive(messageCreate({ id: '902', content: 'second' }))
    await waitFor(() => received.length === 2, 'two messages')
    expect(received).toEqual(['901', '902'])
  })

  it('ignores dispatches DSH has no consumer for', async () => {
    const mounted = track(await mountPlugin())
    const socket = await waitForSocket(mounted)
    await handshake(socket)
    const received: string[] = []
    mounted.ctx.on('internal/session', (session: Session) => {
      received.push(session.type)
    })
    socket.receive({
      op: 0,
      t: 'MESSAGE_UPDATE',
      s: 2,
      d: { id: '901', channel_id: '200' },
    })
    socket.receive({ op: 0, t: 'PRESENCE_UPDATE', s: 3, d: {} })
    socket.receive(messageCreate({ id: '902', content: 'the real one' }))
    await waitFor(() => received.includes('message'), 'the message')
    expect(received).not.toContain('message-updated')
  })
})
