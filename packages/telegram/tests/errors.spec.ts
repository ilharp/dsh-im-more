import { StreamAbortError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { classifyTelegramError, TelegramApiError } from '../src/errors.ts'

function apiError(errorCode: number, retryAfterMs?: number): TelegramApiError {
  return new TelegramApiError(`error ${errorCode}`, {
    method: 'sendMessage',
    errorCode,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  })
}

describe('error classification', () => {
  it('maps rate limits with retry_after and published no', () => {
    const error = classifyTelegramError(apiError(429, 2_000))
    expect(error.kind).toBe('rate-limit')
    expect(error.retryAfterMs).toBe(2_000)
    expect(error.published).toBe('no')
  })

  it('maps refusals to unpublished errors', () => {
    expect(classifyTelegramError(apiError(400))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    expect(classifyTelegramError(apiError(401))).toMatchObject({
      kind: 'permission',
      published: 'no',
    })
    expect(classifyTelegramError(apiError(404))).toMatchObject({
      kind: 'not-found',
      published: 'no',
    })
  })

  it('keeps 5xx and transport failures unknown', () => {
    expect(classifyTelegramError(apiError(500))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(classifyTelegramError(new Error('socket closed'))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    const abort = new Error('aborted')
    abort.name = 'AbortError'
    expect(classifyTelegramError(abort)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
  })

  it('classifies cancellations as fatal and unknown', () => {
    const controller = new AbortController()
    controller.abort()
    expect(classifyTelegramError(controller.signal.reason)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
    expect(
      classifyTelegramError(
        new DOMException('The operation was aborted', 'AbortError'),
      ),
    ).toMatchObject({ kind: 'fatal', published: 'unknown' })
    expect(classifyTelegramError(new StreamAbortError('signal'))).toMatchObject(
      { kind: 'fatal', published: 'unknown' },
    )
  })
})
