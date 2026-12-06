/**
 * In-memory `node-imap` replacement for the transport tests.
 *
 * It implements the five members the transport uses and scripts the events a real server would produce: `ready`,
 * `mail`, `close`, `error`, and a `fetch()` result that emits `message` → `attributes`/`body` → `end`. The mailbox
 * keeps a server-side unseen flag so a scan after a failed delivery sees the same message again.
 */

import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

/** One message the fake mailbox holds. */
export interface FakeMail {
  uid: number
  raw: string
  /** The body stream errors instead of delivering bytes (a MIME the parser rejects). */
  broken?: boolean
}

/** One recorded `setFlags` call. */
export interface FakeFlagWrite {
  uids: number[]
  flags: string[]
}

/** A mailbox whose events and command results a test scripts. */
export class FakeImap extends EventEmitter {
  static instances: FakeImap[] = []
  /** Error the next constructed connection reports on its first `connect()`. */
  static nextConnectError: Error | undefined

  static reset(): void {
    FakeImap.instances = []
    FakeImap.nextConnectError = undefined
  }

  readonly config: Record<string, unknown>
  mails: FakeMail[] = []
  connectCalls = 0
  endCalls = 0
  openedBoxes: { name: string; readOnly: boolean }[] = []
  searches: unknown[][] = []
  flagWrites: FakeFlagWrite[] = []
  fetches: { source: unknown; options: unknown }[] = []
  /** Error the next `connect()` reports (`source` drives the permanent/transient split). */
  connectError: Error | undefined
  /** Error the next `openBox()` reports. */
  openBoxError: Error | undefined
  /** Error the next `search()` reports. */
  searchError: Error | undefined
  /** Error the next `fetch()` reports. */
  fetchError: Error | undefined
  /** The `setFlags` callback receives this and the flag is not applied. */
  flagError: Error | undefined

  private readonly seen = new Set<number>()
  private nextUid = 1
  private searchGate: Promise<void> | undefined
  private searchRelease: (() => void) | undefined

  constructor(config: Record<string, unknown>) {
    super()
    this.config = config
    this.connectError = FakeImap.nextConnectError
    FakeImap.nextConnectError = undefined
    FakeImap.instances.push(this)
  }

  /** The connection the transport created last. */
  static last(): FakeImap {
    const instance = FakeImap.instances.at(-1)
    if (instance === undefined)
      throw new Error('FakeImap: no instance was created')
    return instance
  }

  connect(): void {
    this.connectCalls += 1
    setImmediate(() => {
      const error = this.connectError
      if (error === undefined) {
        this.emit('ready')
        return
      }
      this.connectError = undefined
      this.emit('error', error)
      this.emit('close')
    })
  }

  end(): void {
    this.endCalls += 1
  }

  openBox(
    name: string,
    readOnly: boolean,
    callback: (error: Error | null, box?: unknown) => void,
  ): void {
    this.openedBoxes.push({ name, readOnly })
    setImmediate(() => {
      const error = this.openBoxError
      if (error === undefined) {
        callback(null, {
          name,
          readOnly,
          uidvalidity: 1,
          uidnext: this.nextUid,
        })
        return
      }
      this.openBoxError = undefined
      callback(error)
    })
  }

  search(
    criteria: unknown[],
    callback: (error: Error | null, uids: number[]) => void,
  ): void {
    this.searches.push(criteria)
    setImmediate(async () => {
      const gate = this.searchGate
      if (gate !== undefined) await gate
      const error = this.searchError
      if (error !== undefined) {
        this.searchError = undefined
        callback(error, [])
        return
      }
      callback(
        null,
        this.mails
          .filter((mail) => !this.seen.has(mail.uid))
          .map((mail) => mail.uid),
      )
    })
  }

  /** Hold every `search` until {@link releaseSearch}, so a test can deliver mail during a scan. */
  blockSearch(): void {
    this.searchGate = new Promise<void>((resolve) => {
      this.searchRelease = resolve
    })
  }

  /** Let the held searches answer again. */
  releaseSearch(): void {
    this.searchRelease?.()
    this.searchRelease = undefined
    this.searchGate = undefined
  }

  setFlags(
    uids: number | number[],
    flags: string[],
    callback: (error: Error | null) => void,
  ): void {
    const list = Array.isArray(uids) ? uids : [uids]
    this.flagWrites.push({ uids: list, flags })
    setImmediate(() => {
      const error = this.flagError
      if (error !== undefined) {
        this.flagError = undefined
        callback(error)
        return
      }
      for (const uid of list) this.seen.add(uid)
      callback(null)
    })
  }

  fetch(source: number | number[], options: unknown): EventEmitter {
    this.fetches.push({ source, options })
    const emitter = new EventEmitter()
    const wanted = (Array.isArray(source) ? source : [source]).map(Number)
    setImmediate(() => {
      const error = this.fetchError
      if (error !== undefined) {
        this.fetchError = undefined
        emitter.emit('error', error)
        emitter.emit('end')
        return
      }
      for (const mail of this.mails) {
        if (!wanted.includes(mail.uid)) continue
        const message = new EventEmitter()
        emitter.emit('message', message, 0)
        setImmediate(() => {
          message.emit('attributes', {
            uid: mail.uid,
            flags: [],
            date: new Date(0),
          })
          if (mail.broken === true) {
            message.emit(
              'body',
              new Readable({
                read() {
                  this.destroy(new Error('broken body stream'))
                },
              }),
              { which: '', size: 0 },
            )
          } else {
            message.emit('body', Readable.from([Buffer.from(mail.raw)]), {
              which: '',
              size: Buffer.byteLength(mail.raw),
            })
          }
          message.emit('end')
        })
      }
      emitter.emit('end')
    })
    return emitter
  }

  /** Put one raw message in the mailbox and announce it. */
  deliver(raw: string, uid = this.nextUid++): number {
    this.mails.push({ uid, raw })
    this.emit('mail')
    return uid
  }

  /** Put one unparseable message in the mailbox and announce it. */
  deliverBroken(uid = this.nextUid++): number {
    this.mails.push({ uid, raw: '', broken: true })
    this.emit('mail')
    return uid
  }

  /** The server dropped the connection. */
  emitClose(): void {
    this.emit('close')
  }

  /** The server reported an error. */
  emitError(error: Error): void {
    this.emit('error', error)
  }
}
