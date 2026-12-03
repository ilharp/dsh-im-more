/**
 * SMTP failures and their mapping onto the core platform taxonomy.
 *
 * `nodemailer` reports one failed mail transaction as an `Error` carrying `code` (the stage), `command` (the SMTP
 * verb) and `responseCode` (the server's numeric answer). The stage alone cannot say whether the message left this
 * host: a connection loss after `DATA` started says nothing, while a refusal before the body was sent means the
 * server certainly did not accept the message. `published` is decided from that, the error kind from the stage and
 * the refined by the response code.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type { PlatformErrorKind } from '@deepseek-ai/cordis-plugin-im-core'

/** The fields a `nodemailer` SMTP error carries, all optional in practice. */
export interface SmtpFailure {
  name?: string
  message?: string
  code?: string
  command?: string
  response?: string
  responseCode?: number
  cause?: unknown
}

/** Read the classification fields off a caught value (a non-`Error` carries none of them). */
function failureOf(error: unknown): SmtpFailure {
  if (error instanceof Error) {
    const value = error as Error & SmtpFailure
    return {
      name: value.name,
      message: value.message,
      ...(typeof value.code === 'string' ? { code: value.code } : {}),
      ...(typeof value.command === 'string' ? { command: value.command } : {}),
      ...(typeof value.response === 'string'
        ? { response: value.response }
        : {}),
      ...(typeof value.responseCode === 'number'
        ? { responseCode: value.responseCode }
        : {}),
    }
  }
  return { message: String(error) }
}

/** Whether a caught value is the abort error of a cancelled operation. */
function isCancellation(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

/** Whether a response code is a temporary refusal (RFC 5321 §4.2). */
function isTemporary(code: number): boolean {
  return code >= 400 && code < 500
}

/** Whether a response code is a permanent refusal (RFC 5321 §4.2). */
function isPermanent(code: number): boolean {
  return code >= 500 && code < 600
}

/**
 * Refine a stage's default kind with the meaning of the server's response code.
 * @param code - the numeric SMTP response, when the error carried one.
 * @param fallback - the kind the stage implies on its own.
 * @returns the refined kind.
 */
function refineKind(
  code: number,
  fallback: PlatformErrorKind,
): PlatformErrorKind {
  switch (code) {
    case 421:
    case 450:
    case 451:
      return 'retryable'
    case 452:
      return 'rate-limit'
    case 534:
    case 535:
      return 'permission'
    case 550:
      return 'not-found'
    case 552:
      return 'limit'
    case 553:
    case 554:
      return 'invalid'
  }
  if (isTemporary(code)) return 'retryable'
  if (isPermanent(code)) return 'invalid'
  return fallback
}

/** The `RCPT TO` kind of one rejection (550 names a missing mailbox, other 5xx codes deny the recipient). */
function recipientKind(code: number): PlatformErrorKind {
  if (code === 550) return 'not-found'
  if (isPermanent(code)) return 'permission'
  return refineKind(code, 'retryable')
}

/** Whether the error says the message grew past the server's size limit before `DATA` began. */
function isOversized(failure: SmtpFailure): boolean {
  return /larger than allowed|message size|maximum message size/i.test(
    failure.message ?? failure.response ?? '',
  )
}

/**
 * Map any failure of a publication onto the core taxonomy.
 *
 * `published: 'no'` is claimed only when the transaction provably had not handed the body over when it failed: an
 * authentication or envelope refusal, a `DATA` command refusal, or a completed `DATA` the server rejected. A transport
 * failure without a server answer leaves the outcome unknown, because `nodemailer` reports a connection that died
 * while the body was in flight exactly like a refused connection; a `354` answer says the body had started.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyMailError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  const failure = failureOf(error)
  const message =
    failure.message === undefined
      ? 'mail: send failed'
      : `mail: ${failure.message}`
  const cause = error
  const code = failure.responseCode
  const codeInit = code === undefined ? {} : { code }
  const make = (kind: PlatformErrorKind, published: 'no' | 'unknown') =>
    new PlatformError(kind, message, { ...codeInit, published, cause })

  if (isCancellation(error))
    return new PlatformError('fatal', message, { published: 'unknown', cause })

  switch (failure.code) {
    case 'EAUTH':
      return make('permission', 'no')
    case 'EENVELOPE':
      switch (failure.command) {
        case 'MAIL FROM':
          // A 550 here rejects the sender identity, not a missing mailbox; every other code keeps its RFC meaning.
          return make(
            code === 550 || code === undefined
              ? 'permission'
              : refineKind(code, 'permission'),
            'no',
          )
        case 'RCPT TO':
          // The last RCPT answer is the one recorded; all-recipients-rejected keeps it.
          return make(
            code === undefined ? 'invalid' : recipientKind(code),
            'no',
          )
        case 'DATA':
          return make(
            code === undefined ? 'invalid' : refineKind(code, 'invalid'),
            'no',
          )
        default:
          // "No recipients defined" and other local envelope checks: nothing was sent.
          return make(
            code === undefined ? 'invalid' : refineKind(code, 'invalid'),
            'no',
          )
      }
    case 'EMESSAGE':
      if (failure.command === 'MAIL FROM' && isOversized(failure))
        return make('limit', 'no')
      if (failure.command === 'DATA')
        return make(
          code === undefined ? 'invalid' : refineKind(code, 'invalid'),
          'no',
        )
      return make(
        code === undefined ? 'invalid' : refineKind(code, 'invalid'),
        'no',
      )
    case 'ECONNECTION':
    case 'ETIMEDOUT': {
      // `nodemailer` reports a socket that died while the body was in flight exactly like a refused connection: no
      // server answer is attached, so whether the message left this host cannot be told. Claiming `no` there would
      // invite a duplicate delivery, so an answerless transport failure stays unknown. A server answer can be told:
      // `354` means the body had started, any other code means the transaction had not reached that point.
      if (code === undefined) return make('retryable', 'unknown')
      const published = code === 354 ? 'unknown' : 'no'
      return make(refineKind(code, 'retryable'), published)
    }
    case 'EDNS':
      return make('retryable', 'no')
    case 'EPROTOCOL':
      return make('retryable', 'unknown')
    case 'ESTREAM':
      return make('invalid', 'no')
    default:
      return make('retryable', 'unknown')
  }
}
