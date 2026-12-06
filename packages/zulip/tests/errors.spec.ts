import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  classifyZulipError,
  isPermanentRefusal,
  isQueueExpired,
  verdictOfCode,
  ZulipApiError,
} from '../src/adapter.ts'

/** Classify one call failure as `{ kind, published }`. */
function verdict(error: unknown): Pick<PlatformError, 'kind' | 'published'> {
  const classified = classifyZulipError(error)
  return { kind: classified.kind, published: classified.published }
}

/** A failure carrying one HTTP status and error envelope. */
function failure(
  status: number,
  body?: unknown,
  retryAfterMs?: number,
): ZulipApiError {
  return new ZulipApiError(`zulip answered ${status}`, {
    status,
    ...(body === undefined ? {} : { body }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  })
}

describe('error classification', () => {
  it('classifies a network failure as retryable with an unknown outcome', () => {
    expect(verdict(new Error('getaddrinfo ENOTFOUND'))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies a request timeout as retryable with an unknown outcome', () => {
    expect(verdict(new Error('request timeout'))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies an HTTP 5xx as retryable with an unknown outcome', () => {
    expect(
      verdict(failure(503, { result: 'error', msg: 'unavailable' })),
    ).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies 429 as rate-limit with the retry delay', () => {
    const classified = classifyZulipError(
      failure(429, { code: 'RATE_LIMIT_HIT' }, 1_500),
    )
    expect(classified.kind).toBe('rate-limit')
    expect(classified.published).toBe('no')
    expect(classified.retryAfterMs).toBe(1_500)
  })

  it('classifies 429 without a retry-after header or body', () => {
    const classified = classifyZulipError(
      failure(429, { code: 'RATE_LIMIT_HIT' }),
    )
    expect(classified.kind).toBe('rate-limit')
    expect(classified.published).toBe('no')
    expect(classified.retryAfterMs).toBeUndefined()
  })

  it('classifies RATE_LIMIT_HIT carried by a non-429 status', () => {
    expect(verdict(failure(400, { code: 'RATE_LIMIT_HIT' }))).toEqual({
      kind: 'rate-limit',
      published: 'no',
    })
  })

  it('classifies an abort as fatal with an unknown outcome', () => {
    const error = new DOMException('The operation was aborted', 'AbortError')
    expect(verdict(error)).toEqual({ kind: 'fatal', published: 'unknown' })
  })

  it('classifies INVALID_API_KEY as permission', () => {
    expect(verdict(failure(401, { code: 'INVALID_API_KEY' }))).toEqual({
      kind: 'permission',
      published: 'no',
    })
  })

  it('classifies USER_DEACTIVATED as permission', () => {
    expect(verdict(failure(401, { code: 'USER_DEACTIVATED' }))).toEqual({
      kind: 'permission',
      published: 'no',
    })
  })

  it('classifies REALM_DEACTIVATED as permission', () => {
    expect(verdict(failure(401, { code: 'REALM_DEACTIVATED' }))).toEqual({
      kind: 'permission',
      published: 'no',
    })
  })

  it('classifies BAD_EVENT_QUEUE_ID as not-found', () => {
    expect(verdict(failure(400, { code: 'BAD_EVENT_QUEUE_ID' }))).toEqual({
      kind: 'not-found',
      published: 'no',
    })
  })

  it('classifies REQUEST_VARIABLE_MISSING as invalid', () => {
    expect(verdict(failure(400, { code: 'REQUEST_VARIABLE_MISSING' }))).toEqual(
      { kind: 'invalid', published: 'no' },
    )
  })

  it('classifies MESSAGE_EDIT_TIME_EXPIRED as permission', () => {
    expect(
      verdict(failure(400, { code: 'MESSAGE_EDIT_TIME_EXPIRED' })),
    ).toEqual({
      kind: 'permission',
      published: 'no',
    })
  })

  it('classifies MOVE_MESSAGES_TIME_LIMIT_EXCEEDED as permission', () => {
    expect(
      verdict(failure(400, { code: 'MOVE_MESSAGES_TIME_LIMIT_EXCEEDED' })),
    ).toEqual({
      kind: 'permission',
      published: 'no',
    })
  })

  it('classifies an unknown 4xx code as invalid', () => {
    expect(verdict(failure(400, { code: 'SOMETHING_NEW' }))).toEqual({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('classifies an unknown 5xx code as retryable with an unknown outcome', () => {
    expect(verdict(failure(500, { code: 'SOMETHING_NEW' }))).toEqual({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies a 4xx without any code as invalid', () => {
    expect(verdict(failure(403))).toEqual({ kind: 'invalid', published: 'no' })
  })

  it('passes an existing PlatformError through unchanged', () => {
    const original = new PlatformError('limit', 'too long', { published: 'no' })
    expect(classifyZulipError(original)).toBe(original)
  })

  it('recognises the permanent account refusals', () => {
    expect(isPermanentRefusal(failure(401, { code: 'INVALID_API_KEY' }))).toBe(
      true,
    )
    expect(isPermanentRefusal(failure(401))).toBe(true)
    expect(isPermanentRefusal(failure(400, { code: 'BAD_REQUEST' }))).toBe(
      false,
    )
    expect(isPermanentRefusal(new Error('network'))).toBe(false)
  })

  it('recognises the expired queue and the known verdict table', () => {
    expect(isQueueExpired(failure(400, { code: 'BAD_EVENT_QUEUE_ID' }))).toBe(
      true,
    )
    expect(isQueueExpired(failure(400, { code: 'BAD_REQUEST' }))).toBe(false)
    expect(verdictOfCode('RATE_LIMIT_HIT')).toEqual({
      kind: 'rate-limit',
      published: 'no',
    })
    expect(verdictOfCode('UNKNOWN')).toBeUndefined()
  })
})
