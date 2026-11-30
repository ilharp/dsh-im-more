import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  classifyMilkyError,
  MilkyApiError,
  MilkyConfigError,
  MilkyIdentityError,
} from '../src/errors.ts'

/** Classify one API failure described by its HTTP status and retcode. */
function classifyApi(
  httpStatus: number,
  init: { status?: 'ok' | 'failed'; retcode?: number } = {},
) {
  return classifyMilkyError(
    new MilkyApiError('milky test failed', {
      api: 'test',
      httpStatus,
      ...init,
    }),
  )
}

describe('HTTP status classification', () => {
  it('classifies 401 as a permission refusal that published nothing', () => {
    expect(classifyApi(401)).toMatchObject({
      kind: 'permission',
      published: 'no',
      code: 401,
    })
  })

  it('classifies 404 and 415 as fatal endpoint or request problems', () => {
    expect(classifyApi(404)).toMatchObject({
      kind: 'fatal',
      published: 'no',
      code: 404,
    })
    expect(classifyApi(415)).toMatchObject({
      kind: 'fatal',
      published: 'no',
      code: 415,
    })
  })

  it('classifies another 4xx as an invalid request that published nothing', () => {
    expect(classifyApi(400)).toMatchObject({
      kind: 'invalid',
      published: 'no',
      code: 400,
    })
  })

  it('classifies 5xx as retryable with an unknown outcome', () => {
    expect(classifyApi(500)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
      code: 500,
    })
  })
})

describe('envelope retcode classification', () => {
  it('maps -400 to invalid and -403 to permission, both unpublished', () => {
    expect(classifyApi(200, { status: 'failed', retcode: -400 })).toMatchObject(
      {
        kind: 'invalid',
        published: 'no',
        code: -400,
      },
    )
    expect(classifyApi(200, { status: 'failed', retcode: -403 })).toMatchObject(
      {
        kind: 'permission',
        published: 'no',
        code: -403,
      },
    )
  })

  it('maps -404 to not-found and any other refusal to invalid', () => {
    expect(classifyApi(200, { status: 'failed', retcode: -404 })).toMatchObject(
      {
        kind: 'not-found',
        published: 'no',
        code: -404,
      },
    )
    expect(classifyApi(200, { status: 'failed', retcode: -999 })).toMatchObject(
      {
        kind: 'invalid',
        published: 'no',
        code: -999,
      },
    )
  })

  it('treats a 2xx answer without a usable envelope as an incomplete receipt', () => {
    expect(classifyApi(200)).toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
    expect(classifyApi(200, { status: 'ok' })).toMatchObject({
      kind: 'invalid',
      published: 'unknown',
    })
  })
})

describe('other failure classes', () => {
  it('classifies an account mismatch as a permission refusal', () => {
    expect(
      classifyMilkyError(new MilkyIdentityError('wrong account')),
    ).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })

  it('classifies a configuration failure as fatal', () => {
    expect(
      classifyMilkyError(new MilkyConfigError('bad endpoint')),
    ).toMatchObject({
      kind: 'fatal',
      published: 'no',
    })
  })

  it('classifies an abort as fatal with an unknown outcome', () => {
    expect(
      classifyMilkyError(new DOMException('aborted', 'AbortError')),
    ).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
  })

  it('classifies a transport failure as retryable with an unknown outcome', () => {
    expect(classifyMilkyError(new Error('socket hang up'))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('passes an already classified platform error through', () => {
    const original = new PlatformError('rate-limit', 'slow down', {
      published: 'no',
      retryAfterMs: 10,
    })
    expect(classifyMilkyError(original)).toBe(original)
  })
})
