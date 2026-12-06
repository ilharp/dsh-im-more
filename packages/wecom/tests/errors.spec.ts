import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { classifyWecomError, WecomApiError } from '../src/adapter.ts'

/** Classify one failed call. */
function classify(init: ConstructorParameters<typeof WecomApiError>[1]) {
  return classifyWecomError(new WecomApiError('wecom: the call failed', init))
}

/** The kind and published state of one business code. */
function verdictOf(errcode: number) {
  return classify({ errcode, status: 200 })
}

describe('the documented business codes', () => {
  it('classifies the permission family as unpublished refusals', () => {
    for (const errcode of [40001, 40013, 40014, 42001, 48002, 60011, 81013]) {
      expect(verdictOf(errcode)).toMatchObject({
        kind: 'permission',
        published: 'no',
        code: errcode,
      })
    }
  })

  it('classifies an unknown userid as not-found', () => {
    expect(verdictOf(40003)).toMatchObject({
      kind: 'not-found',
      published: 'no',
      code: 40003,
    })
  })

  it('classifies bad parameters and media as invalid', () => {
    for (const errcode of [40007, 40008, 44001, 82001]) {
      expect(verdictOf(errcode)).toMatchObject({
        kind: 'invalid',
        published: 'no',
      })
    }
  })

  it('classifies an over-sized payload and a too-large file as a limit', () => {
    expect(verdictOf(45002)).toMatchObject({ kind: 'limit', published: 'no' })
    expect(verdictOf(830002)).toMatchObject({ kind: 'limit', published: 'no' })
  })

  it('classifies the rate and concurrency limits without inventing a retry delay', () => {
    for (const errcode of [45009, 45033]) {
      const classified = verdictOf(errcode)
      expect(classified).toMatchObject({ kind: 'rate-limit', published: 'no' })
      expect(classified.retryAfterMs).toBeUndefined()
    }
  })

  it('classifies the authorization codes outside the main table', () => {
    for (const errcode of [41001, 48004, 60020, 301002]) {
      expect(verdictOf(errcode)).toMatchObject({
        kind: 'permission',
        published: 'no',
      })
    }
  })

  it('keeps the platform message and the code', () => {
    const classified = classify({
      errcode: 45009,
      errmsg: 'api freq out of limit',
      status: 200,
    })
    expect(classified.message).toContain('the call failed')
    expect(classified.code).toBe(45009)
  })
})

describe('codes outside the table', () => {
  it('treats the parameter family as invalid', () => {
    expect(verdictOf(41234)).toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('treats the gateway family as retryable with an open outcome', () => {
    expect(verdictOf(50001)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('treats the authorization family as a permission failure', () => {
    expect(verdictOf(60123)).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
  })

  it('treats the member and media family as invalid', () => {
    expect(verdictOf(80123)).toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('keeps an unknown code as a retryable failure', () => {
    expect(verdictOf(123456)).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })
})

describe('the transport layer', () => {
  it('leaves the outcome open for a request that never got an answer', () => {
    expect(classify({ cause: new Error('socket hang up') })).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('leaves the outcome open for an answer that is not JSON', () => {
    expect(classify({ status: 200, nonJson: true })).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('leaves the outcome open for a 5xx', () => {
    expect(classify({ status: 502 })).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('reports a 429 as a rate limit with nothing published', () => {
    expect(classify({ status: 429 })).toMatchObject({
      kind: 'rate-limit',
      published: 'no',
    })
  })

  it('reports a 4xx without a code as a request refusal', () => {
    expect(classify({ status: 400 })).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })
})

describe('other failures', () => {
  it('reports a cancellation as fatal with an open outcome', () => {
    const abort = new Error('aborted')
    abort.name = 'AbortError'
    expect(classifyWecomError(abort)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
  })

  it('reports a value that is not an error as a retryable failure', () => {
    expect(classifyWecomError('boom')).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('passes an already classified error through unchanged', () => {
    const original = new PlatformError('limit', 'too long', { published: 'no' })
    expect(classifyWecomError(original)).toBe(original)
  })
})
