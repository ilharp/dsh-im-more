import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { classifyLineError, LineApiError } from '../src/adapter.ts'
import type { LineApiErrorInit } from '../src/adapter.ts'

/** One failed call of a given status. */
function refused(status: number, extra: Partial<LineApiErrorInit> = {}) {
  return new LineApiError(`line: answered ${status}`, { status, ...extra })
}

describe('error classification', () => {
  it('leaves the outcome unknown when the request never got an answer', () => {
    expect(
      classifyLineError(
        new LineApiError('line: request failed: socket hang up'),
      ),
    ).toMatchObject({ kind: 'retryable', published: 'unknown' })
  })

  it('leaves the outcome unknown when the answer was not the platform JSON', () => {
    expect(
      classifyLineError(refused(502, { nonJson: true, bodyText: '<html>' })),
    ).toMatchObject({ kind: 'retryable', published: 'unknown' })
  })

  it('classifies a cancellation as fatal and unknown', () => {
    const error = new DOMException('The operation was aborted', 'AbortError')
    expect(classifyLineError(error)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
  })

  it('classifies 400 as an unpublished invalid request', () => {
    expect(classifyLineError(refused(400))).toMatchObject({
      kind: 'invalid',
      published: 'no',
      code: 400,
    })
  })

  it('classifies 401 and 403 as unpublished permission failures', () => {
    expect(classifyLineError(refused(401))).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
    expect(classifyLineError(refused(403))).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })

  it('classifies 404 and 410 as unpublished missing resources', () => {
    expect(classifyLineError(refused(404))).toMatchObject({
      kind: 'not-found',
      published: 'no',
    })
    expect(classifyLineError(refused(410))).toMatchObject({
      kind: 'not-found',
      published: 'no',
    })
  })

  it('classifies 409 as fatal and unknown, because the retry key may have been accepted', () => {
    expect(classifyLineError(refused(409))).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
  })

  it('classifies 413 as an unpublished limit failure', () => {
    expect(classifyLineError(refused(413))).toMatchObject({
      kind: 'limit',
      published: 'no',
    })
  })

  it('classifies 415 as an unpublished invalid request', () => {
    expect(classifyLineError(refused(415))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('classifies 429 as an unpublished rate limit without a delay', () => {
    const classified = classifyLineError(refused(429))
    expect(classified).toMatchObject({ kind: 'rate-limit', published: 'no' })
    expect(classified.retryAfterMs).toBeUndefined()
  })

  it('classifies every 5xx as a retryable unknown outcome', () => {
    expect(classifyLineError(refused(500))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(classifyLineError(refused(503))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies an undocumented 4xx as invalid and an undocumented 5xx as retryable', () => {
    expect(classifyLineError(refused(418))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    expect(classifyLineError(refused(599))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('keeps an already classified failure', () => {
    const classified = new PlatformError('permission', 'nope', {
      published: 'no',
    })
    expect(classifyLineError(classified)).toBe(classified)
  })
})
