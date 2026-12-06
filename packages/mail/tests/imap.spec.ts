import { Config } from '../src/adapter.ts'
import type { MailConfig } from '../src/adapter.ts'
import { ImapTransport, reconnectDelay } from '../src/transport/imap.ts'
import { describe, expect, it, vi } from 'vitest'
import type { ParsedMail } from 'mailparser'
import { BASE_CONFIG } from './mount.ts'
import { FakeImap } from './fakeImap.ts'
import { SECOND_MAIL, TEXT_MAIL } from './fixtures.ts'

vi.mock('node-imap', async () => ({
  default: (await import('./fakeImap.ts')).FakeImap,
}))

/** Wait until a condition holds (real timers). */
async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw new Error(`timed out waiting for ${label}`)
}

/** Wait until a condition holds (real timers). */
async function settle(ms = 20): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

/** Create a transport over the fake mailbox. */
function mount(
  retry: Partial<MailConfig['retry']> = {},
  deliverImpl?: (mail: ParsedMail) => Promise<void>,
) {
  FakeImap.reset()
  const config = Config({ ...BASE_CONFIG, retry } as MailConfig)
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }
  const deliver = vi.fn(async (mail: ParsedMail) => {
    await deliverImpl?.(mail)
  })
  const online = vi.fn()
  const reconnect = vi.fn()
  const offline = vi.fn()
  const transport = new ImapTransport({
    config,
    logger,
    deliver,
    onOnline: online,
    onReconnect: reconnect,
    onOffline: offline,
  })
  return {
    transport,
    // The connection only exists once `start()` created it.
    get imap(): FakeImap {
      return FakeImap.last()
    },
    config,
    logger,
    deliver,
    online,
    reconnect,
    offline,
  }
}

describe('IMAP transport', () => {
  it('opens the configured mailbox and scans it once connected', async () => {
    const mounted = mount()
    await mounted.transport.start()
    await until(() => mounted.imap.searches.length > 0, 'the startup scan')
    expect(mounted.imap.openedBoxes).toEqual([
      { name: 'INBOX', readOnly: false },
    ])
    expect(mounted.online).toHaveBeenCalledTimes(1)
    await mounted.transport.stop()
  })

  it('scans for unseen messages through the UID command', async () => {
    const mounted = mount()
    await mounted.transport.start()
    await until(() => mounted.imap.searches.length > 0, 'the startup scan')
    expect(mounted.imap.searches[0]).toEqual(['UNSEEN'])
    // The transport never reaches for sequence numbers: `search` is the UID variant.
    expect(mounted.imap.fetches).toEqual([])
    await mounted.transport.stop()
  })

  it('writes \\Seen only after the host accepted the message', async () => {
    let flagsWhenDelivered = -1
    const mounted = mount({}, async () => {
      flagsWhenDelivered = mounted.imap.flagWrites.length
    })
    await mounted.transport.start()
    mounted.imap.deliver(TEXT_MAIL, 31)
    await until(
      () => mounted.imap.flagWrites.length === 1,
      'the acknowledgement',
    )
    expect(flagsWhenDelivered).toBe(0)
    expect(mounted.imap.flagWrites[0]).toEqual({
      uids: [31],
      flags: ['\\SEEN'],
    })
    expect(mounted.deliver).toHaveBeenCalledTimes(1)
    await mounted.transport.stop()
  })

  it('leaves the message unseen when the host rejects it', async () => {
    const mounted = mount({}, async () => {
      throw new Error('storage is down')
    })
    await mounted.transport.start()
    mounted.imap.deliver(TEXT_MAIL, 32)
    await until(
      () => mounted.deliver.mock.calls.length >= 1,
      'the delivery attempt',
    )
    await until(
      () =>
        mounted.logger.error.mock.calls.some((call) =>
          String(call[0]).includes('stays unseen'),
        ),
      'the logged failure',
    )
    expect(mounted.imap.flagWrites).toEqual([])
    await mounted.transport.stop()
  })

  it('marks an unparseable message seen instead of retrying it forever', async () => {
    const mounted = mount()
    await mounted.transport.start()
    mounted.imap.deliverBroken(33)
    await until(
      () => mounted.imap.flagWrites.length === 1,
      'the acknowledgement of the broken message',
    )
    expect(mounted.imap.flagWrites[0]).toEqual({
      uids: [33],
      flags: ['\\SEEN'],
    })
    expect(
      mounted.logger.error.mock.calls.some((call) =>
        String(call[0]).includes('could not be parsed'),
      ),
    ).toBe(true)
    expect(mounted.deliver).not.toHaveBeenCalled()
    await mounted.transport.stop()
  })

  it('scans again when the server announces new mail', async () => {
    const mounted = mount()
    await mounted.transport.start()
    await until(() => mounted.imap.searches.length === 1, 'the startup scan')
    mounted.imap.deliver(TEXT_MAIL, 34)
    await until(() => mounted.imap.searches.length >= 2, 'the announced scan')
    await until(
      () => mounted.deliver.mock.calls.length >= 1,
      'the delivered message',
    )
    await mounted.transport.stop()
  })

  it('coalesces announcements that arrive while a scan is running', async () => {
    const mounted = mount()
    await mounted.transport.start()
    await settle()
    // Ignore the startup scan: the two announcements below must produce one scan plus one re-run.
    mounted.imap.searches.length = 0
    mounted.imap.blockSearch()
    mounted.imap.deliver(TEXT_MAIL, 35)
    mounted.imap.deliver(SECOND_MAIL, 36)
    await until(() => mounted.imap.searches.length === 1, 'the blocked scan')
    mounted.imap.releaseSearch()
    await until(() => mounted.imap.searches.length === 2, 'the single re-run')
    await settle()
    expect(mounted.imap.searches).toHaveLength(2)
    await mounted.transport.stop()
  })

  it('stops the loop and goes offline on an authentication failure', async () => {
    const mounted = mount()
    FakeImap.nextConnectError = Object.assign(new Error('bad credentials'), {
      source: 'authentication',
    })
    const started = mounted.transport.start()
    await expect(started).rejects.toThrow('bad credentials')
    expect(mounted.logger.error).toHaveBeenCalled()
    expect(mounted.offline).toHaveBeenCalledTimes(1)
    await settle(60)
    expect(mounted.imap.connectCalls).toBe(1)
  })

  it('reconnects after a transient failure and never gives up', async () => {
    // The budget: fast for the first `times` failures, then lazy, and never a give-up.
    expect(reconnectDelay(0, { times: 2, interval: 100, lazy: 1_000 })).toBe(
      100,
    )
    expect(reconnectDelay(1, { times: 2, interval: 100, lazy: 1_000 })).toBe(
      100,
    )
    expect(reconnectDelay(2, { times: 2, interval: 100, lazy: 1_000 })).toBe(
      1_000,
    )
    expect(reconnectDelay(20, { times: 2, interval: 100, lazy: 1_000 })).toBe(
      1_000,
    )

    const mounted = mount({ times: 6, interval: 1, lazy: 1 })
    await mounted.transport.start()
    expect(mounted.imap.connectCalls).toBe(1)
    const socketFailure = () =>
      Object.assign(new Error('socket closed'), { source: 'socket' })
    mounted.imap.connectError = socketFailure()
    mounted.imap.emitClose()
    await until(() => mounted.imap.connectCalls >= 2, 'the first reconnect')
    await until(
      () => mounted.imap.openedBoxes.length >= 2,
      'the reopened mailbox',
    )
    mounted.imap.connectError = socketFailure()
    mounted.imap.emitClose()
    await until(() => mounted.imap.connectCalls >= 3, 'the second reconnect')
    await until(
      () => mounted.imap.openedBoxes.length >= 3,
      'the reopened mailbox again',
    )
    expect(mounted.offline).not.toHaveBeenCalled()
    expect(mounted.reconnect).toHaveBeenCalled()
    await mounted.transport.stop()
  })

  it('reconnects on the same instance after the server closes the connection', async () => {
    const mounted = mount({ times: 6, interval: 1 })
    await mounted.transport.start()
    mounted.imap.emitClose()
    await until(
      () => mounted.imap.openedBoxes.length >= 2,
      'the reopened mailbox',
    )
    expect(mounted.imap.connectCalls).toBe(2)
    expect(FakeImap.instances).toHaveLength(1)
    expect(mounted.reconnect).toHaveBeenCalled()
    await mounted.transport.stop()
  })

  it('ends the connection and aborts the pending reconnect on stop', async () => {
    const mounted = mount({ times: 6, interval: 40 })
    await mounted.transport.start()
    mounted.imap.emitClose()
    await mounted.transport.stop()
    expect(mounted.imap.endCalls).toBe(1)
    await settle(80)
    expect(mounted.imap.connectCalls).toBe(1)
  })

  it('registers the new-mail listener only once across reconnects', async () => {
    const mounted = mount({ times: 6, interval: 1 })
    await mounted.transport.start()
    for (let attempt = 0; attempt < 3; attempt++) {
      mounted.imap.emitClose()
      await until(
        () => mounted.imap.openedBoxes.length >= attempt + 2,
        'the reopened mailbox',
      )
    }
    expect(mounted.imap.listenerCount('mail')).toBe(1)
    await mounted.transport.stop()
  })

  it('keeps the loop alive when a scan fails', async () => {
    const mounted = mount()
    await mounted.transport.start()
    await until(() => mounted.imap.searches.length === 1, 'the startup scan')
    mounted.imap.searchError = new Error('mailbox unavailable')
    mounted.imap.deliver(TEXT_MAIL, 37)
    await until(
      () =>
        mounted.logger.error.mock.calls.some((call) =>
          String(call[0]).includes('scan failed'),
        ),
      'the logged scan failure',
    )
    mounted.imap.deliver(TEXT_MAIL, 38)
    await until(
      () => mounted.deliver.mock.calls.length > 0,
      'the next successful scan',
    )
    await mounted.transport.stop()
  })

  it('writes the seen flag of every delivered message', async () => {
    const mounted = mount()
    await mounted.transport.start()
    mounted.imap.deliver(TEXT_MAIL, 41)
    mounted.imap.deliver(SECOND_MAIL, 42)
    await until(
      () => mounted.imap.flagWrites.length === 2,
      'both acknowledgements',
    )
    expect(mounted.imap.flagWrites.map((write) => write.uids[0])).toEqual(
      expect.arrayContaining([41, 42]),
    )
    await mounted.transport.stop()
  })

  it('only warns when the seen flag cannot be written', async () => {
    const mounted = mount()
    await mounted.transport.start()
    mounted.imap.flagError = new Error('read-only mailbox')
    mounted.imap.deliver(TEXT_MAIL, 43)
    await until(
      () =>
        mounted.logger.warn.mock.calls.some((call) =>
          String(call[0]).includes('could not be marked as seen'),
        ),
      'the logged warning',
    )
    expect(mounted.offline).not.toHaveBeenCalled()
    await mounted.transport.stop()
  })
})
