/**
 * A scriptable `nodemailer` replacement for the tests that are not about MIME assembly.
 *
 * `send.spec` uses the real `nodemailer` with its `streamTransport`; everything else mocks the module so that
 * `connect()`'s `verify()` and `sendPayload()`'s `sendMail()` stay offline.
 */

/** One recorded `sendMail` call. */
export interface SentMail {
  to?: unknown
  subject?: unknown
  html?: unknown
  text?: unknown
  inReplyTo?: unknown
  references?: unknown
  attachments?: unknown
  [key: string]: unknown
}

/** `verify()` failure every new transporter starts with. */
let verifyFailure: Error | undefined

/** The transporter `createTransport` hands back. */
export class FakeTransporter {
  readonly config: unknown
  readonly sent: SentMail[] = []
  /** `verify()` resolves with this, or rejects with it. */
  verifyResult: Error | undefined
  /** `sendMail()` answers with this Message-ID. */
  messageId = '<generated@example.com>'
  /** When set, `sendMail()` rejects with it. */
  sendError: Error | undefined

  constructor(config: unknown) {
    this.config = config
    if (verifyFailure !== undefined) this.verifyResult = verifyFailure
  }

  async verify(): Promise<true> {
    if (this.verifyResult !== undefined) throw this.verifyResult
    return true
  }

  async sendMail(options: SentMail): Promise<{ messageId: string }> {
    this.sent.push(options)
    if (this.sendError !== undefined) throw this.sendError
    return { messageId: this.messageId }
  }
}

const transports: FakeTransporter[] = []

/** `nodemailer.createTransport` replacement. */
export function createTransport(config: unknown): FakeTransporter {
  const transporter = new FakeTransporter(config)
  transports.push(transporter)
  return transporter
}

/** The transporter of the most recently constructed SMTP transport. */
export function lastTransporter(): FakeTransporter {
  const transporter = transports.at(-1)
  if (transporter === undefined)
    throw new Error('nodemailer-mock: no transporter was created')
  return transporter
}

/** Forget every transporter (between tests). */
export function resetTransporter(): void {
  transports.length = 0
}

/** The `vi.mock` factory body used by the test files. */
export const nodemailerMock = { createTransport }

/** Make every transporter created from now on fail `verify()` with this error. */
export function setVerifyFailure(error: Error | undefined): void {
  verifyFailure = error
}

/** Read the configured verify failure (copied into every new transporter). */
export function verifyFailureOf(): Error | undefined {
  return verifyFailure
}
