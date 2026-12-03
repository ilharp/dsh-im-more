import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { classifyMatrixError, MatrixApiError } from '../src/errors.ts'

/** Classify one failure and report the parts the table decides. */
function classification(init: ConstructorParameters<typeof MatrixApiError>[1]) {
  const error = classifyMatrixError(new MatrixApiError('failure', init))
  return {
    kind: error.kind,
    published: error.published,
    retryAfterMs: error.retryAfterMs,
    code: error.code,
  }
}

describe('classifyMatrixError', () => {
  it('treats a transport failure as retryable with an unknown outcome', () => {
    expect(classification({ cause: new Error('socket') })).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('treats a 5xx answer as retryable with an unknown outcome', () => {
    expect(classification({ status: 500 })).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('treats a 429 with retry_after_ms as a rate limit and passes the delay', () => {
    expect(
      classification({
        status: 429,
        errcode: 'M_LIMIT_EXCEEDED',
        retryAfterMs: 2_000,
      }),
    ).toMatchObject({
      kind: 'rate-limit',
      published: 'no',
      retryAfterMs: 2_000,
    })
  })

  it('treats a 429 without a delay as a rate limit with no retryAfterMs', () => {
    expect(classification({ status: 429 })).toMatchObject({
      kind: 'rate-limit',
      published: 'no',
    })
    expect(classification({ status: 429 }).retryAfterMs).toBeUndefined()
  })

  it('maps M_LIMIT_EXCEEDED to a rate limit', () => {
    expect(
      classification({ status: 429, errcode: 'M_LIMIT_EXCEEDED' }),
    ).toMatchObject({
      kind: 'rate-limit',
      published: 'no',
      code: 'M_LIMIT_EXCEEDED',
    })
  })

  it('maps both token failures to permission', () => {
    expect(
      classification({ status: 401, errcode: 'M_UNKNOWN_TOKEN' }),
    ).toMatchObject({ kind: 'permission', published: 'no' })
    expect(
      classification({ status: 401, errcode: 'M_MISSING_TOKEN' }),
    ).toMatchObject({ kind: 'permission', published: 'no' })
  })

  it('maps the permission family to permission', () => {
    for (const errcode of [
      'M_FORBIDDEN',
      'M_EXCLUSIVE',
      'M_USER_DEACTIVATED',
      'M_CONSENT_NOT_GIVEN',
    ]) {
      expect(classification({ status: 403, errcode })).toMatchObject({
        kind: 'permission',
        published: 'no',
      })
    }
  })

  it('maps M_RESOURCE_LIMIT_EXCEEDED to retryable but unpublished', () => {
    expect(
      classification({ status: 400, errcode: 'M_RESOURCE_LIMIT_EXCEEDED' }),
    ).toMatchObject({
      kind: 'retryable',
      published: 'no',
    })
  })

  it('maps M_NOT_FOUND to not-found', () => {
    expect(
      classification({ status: 404, errcode: 'M_NOT_FOUND' }),
    ).toMatchObject({ kind: 'not-found', published: 'no' })
  })

  it('maps the request-shape codes to invalid', () => {
    for (const errcode of [
      'M_BAD_JSON',
      'M_NOT_JSON',
      'M_MISSING_PARAM',
      'M_INVALID_PARAM',
    ]) {
      expect(classification({ status: 400, errcode })).toMatchObject({
        kind: 'invalid',
        published: 'no',
      })
    }
  })

  it('maps M_TOO_LARGE to limit', () => {
    expect(
      classification({ status: 413, errcode: 'M_TOO_LARGE' }),
    ).toMatchObject({ kind: 'limit', published: 'no' })
  })

  it('maps an unknown 4xx errcode to invalid', () => {
    expect(
      classification({ status: 400, errcode: 'M_SOMETHING_NEW' }),
    ).toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('falls back to the status for M_UNKNOWN on a 4xx', () => {
    expect(classification({ status: 403, errcode: 'M_UNKNOWN' })).toMatchObject(
      { kind: 'invalid', published: 'no' },
    )
  })

  it('falls back to the status for M_UNKNOWN on a 5xx', () => {
    expect(classification({ status: 503, errcode: 'M_UNKNOWN' })).toMatchObject(
      { kind: 'retryable', published: 'unknown' },
    )
  })

  it('classifies an abort as fatal and passes a PlatformError through', () => {
    expect(
      classifyMatrixError(new DOMException('stop', 'AbortError')),
    ).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
    const original = new PlatformError('limit', 'too big', { published: 'no' })
    expect(classifyMatrixError(original)).toBe(original)
  })
})
