import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { classifyMailError } from '../src/errors.ts'
import type { SmtpFailure } from '../src/errors.ts'

/** One `nodemailer`-shaped SMTP failure. */
function failure(code: string, init: Omit<SmtpFailure, 'code'> = {}): Error {
  return Object.assign(new Error(init.message ?? 'smtp failure'), {
    ...init,
    code,
  })
}

/** Classify one failure and read the two fields the taxonomy is about. */
function verdict(error: unknown): { kind: string; published: string } {
  const classified = classifyMailError(error)
  return { kind: classified.kind, published: classified.published }
}

describe('SMTP error classification', () => {
  it('treats a refused authentication as a permission failure that sent nothing', () => {
    expect(verdict(failure('EAUTH'))).toEqual({
      kind: 'permission',
      published: 'no',
    })
  })

  it('treats a rejected sender as a permission failure that sent nothing', () => {
    expect(
      verdict(
        failure('EENVELOPE', { command: 'MAIL FROM', responseCode: 553 }),
      ),
    ).toEqual({ kind: 'invalid', published: 'no' })
    expect(
      verdict(
        failure('EENVELOPE', { command: 'MAIL FROM', responseCode: 550 }),
      ),
    ).toEqual({ kind: 'permission', published: 'no' })
  })

  it('maps a 550 recipient to not-found', () => {
    expect(
      verdict(failure('EENVELOPE', { command: 'RCPT TO', responseCode: 550 })),
    ).toEqual({ kind: 'not-found', published: 'no' })
  })

  it('maps another 5xx recipient rejection to permission', () => {
    expect(
      verdict(failure('EENVELOPE', { command: 'RCPT TO', responseCode: 551 })),
    ).toEqual({ kind: 'permission', published: 'no' })
  })

  it('maps a temporary recipient rejection to retryable', () => {
    expect(
      verdict(failure('EENVELOPE', { command: 'RCPT TO', responseCode: 451 })),
    ).toEqual({ kind: 'retryable', published: 'no' })
  })

  it('maps a refused DATA command to invalid or retryable', () => {
    expect(
      verdict(failure('EENVELOPE', { command: 'DATA', responseCode: 554 })),
    ).toEqual({ kind: 'invalid', published: 'no' })
    expect(
      verdict(failure('EENVELOPE', { command: 'DATA', responseCode: 451 })),
    ).toEqual({ kind: 'retryable', published: 'no' })
  })

  it('maps a size limit at MAIL FROM to limit', () => {
    expect(
      verdict(
        failure('EMESSAGE', {
          command: 'MAIL FROM',
          message: 'Message size larger than allowed 1024',
        }),
      ),
    ).toEqual({ kind: 'limit', published: 'no' })
  })

  it('treats a message refused after DATA as not accepted', () => {
    expect(
      verdict(failure('EMESSAGE', { command: 'DATA', responseCode: 554 })),
    ).toEqual({ kind: 'invalid', published: 'no' })
    expect(
      verdict(failure('EMESSAGE', { command: 'DATA', responseCode: 451 })),
    ).toEqual({ kind: 'retryable', published: 'no' })
  })

  it('treats a local message composition failure as invalid', () => {
    expect(verdict(failure('EMESSAGE'))).toEqual({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('keeps a connection loss after DATA began unknown', () => {
    expect(verdict(failure('ECONNECTION', { responseCode: 354 }))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('keeps an answerless connection loss unknown, because the body may already have left', () => {
    // A mid-DATA socket death and a refused connection look identical to nodemailer: code ECONNECTION, no response.
    expect(verdict(failure('ECONNECTION'))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(verdict(failure('ECONNECTION', { responseCode: 220 }))).toEqual({
      kind: 'retryable',
      published: 'no',
    })
    expect(
      verdict(
        failure('EENVELOPE', { command: 'MAIL FROM', responseCode: 421 }),
      ),
    ).toEqual({ kind: 'retryable', published: 'no' })
  })

  it('splits timeouts on whether DATA had started', () => {
    expect(verdict(failure('ETIMEDOUT', { responseCode: 354 }))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(verdict(failure('ETIMEDOUT'))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(verdict(failure('ETIMEDOUT', { responseCode: 421 }))).toEqual({
      kind: 'retryable',
      published: 'no',
    })
  })

  it('treats a DNS failure as a retryable failure that sent nothing', () => {
    expect(verdict(failure('EDNS'))).toEqual({
      kind: 'retryable',
      published: 'no',
    })
  })

  it('leaves a protocol error unknown', () => {
    expect(verdict(failure('EPROTOCOL'))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('treats a local read-stream failure as invalid', () => {
    expect(verdict(failure('ESTREAM'))).toEqual({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('refines the kind from the response code', () => {
    expect(
      verdict(failure('EENVELOPE', { command: 'RCPT TO', responseCode: 421 }))
        .kind,
    ).toBe('retryable')
    expect(
      verdict(failure('EENVELOPE', { command: 'RCPT TO', responseCode: 452 }))
        .kind,
    ).toBe('rate-limit')
    expect(
      verdict(failure('EENVELOPE', { command: 'RCPT TO', responseCode: 535 }))
        .kind,
    ).toBe('permission')
    expect(
      verdict(failure('EENVELOPE', { command: 'DATA', responseCode: 552 }))
        .kind,
    ).toBe('limit')
    expect(
      verdict(failure('EENVELOPE', { command: 'DATA', responseCode: 554 }))
        .kind,
    ).toBe('invalid')
  })

  it('treats an envelope failure without a server response as invalid', () => {
    expect(verdict(failure('EENVELOPE', { command: 'RCPT TO' }))).toEqual({
      kind: 'invalid',
      published: 'no',
    })
    expect(verdict(failure('EENVELOPE'))).toEqual({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('classifies an abort as fatal and unknown', () => {
    expect(
      verdict(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    ).toEqual({ kind: 'fatal', published: 'unknown' })
  })

  it('keeps an unknown failure retryable and unknown instead of guessing', () => {
    expect(verdict(new Error('boom'))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(verdict('not even an error')).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('returns an existing PlatformError unchanged', () => {
    const original = new PlatformError('limit', 'too big', {
      code: 552,
      published: 'no',
    })
    expect(classifyMailError(original)).toBe(original)
  })
})
