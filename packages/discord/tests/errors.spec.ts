import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  DiscordApiError,
  DiscordConfigError,
  DiscordIdentityError,
  classifyDiscordError,
} from '../src/errors.ts'

/** One failed call with the facts the classifier reads. */
function apiError(
  status: number | undefined,
  code?: number,
  retryAfterMs?: number,
): DiscordApiError {
  return new DiscordApiError('discord failed', {
    method: 'POST',
    path: '/channels/200/messages',
    ...(status === undefined ? {} : { status }),
    ...(code === undefined ? {} : { code }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  })
}

describe('error classification', () => {
  it('maps 429 to rate-limit and keeps the retry delay', () => {
    const error = classifyDiscordError(apiError(429, 0, 64_570))
    expect(error.kind).toBe('rate-limit')
    expect(error.published).toBe('no')
    expect(error.retryAfterMs).toBe(64_570)
  })

  it('maps 401 and 403 to permission', () => {
    expect(classifyDiscordError(apiError(401)).kind).toBe('permission')
    expect(classifyDiscordError(apiError(401)).published).toBe('no')
    expect(classifyDiscordError(apiError(403)).kind).toBe('permission')
  })

  it('maps 404 to not-found', () => {
    expect(classifyDiscordError(apiError(404)).kind).toBe('not-found')
    expect(classifyDiscordError(apiError(404)).published).toBe('no')
  })

  it('maps 400 and 405 to invalid', () => {
    expect(classifyDiscordError(apiError(400)).kind).toBe('invalid')
    expect(classifyDiscordError(apiError(405)).kind).toBe('invalid')
  })

  it('maps a 5xx answer to retryable with an unknown outcome', () => {
    const error = classifyDiscordError(apiError(502))
    expect(error.kind).toBe('retryable')
    expect(error.published).toBe('unknown')
  })

  it('maps the attachment and upload limits to limit', () => {
    for (const code of [30015, 30046, 40005, 50045]) {
      const error = classifyDiscordError(apiError(400, code))
      expect(error.kind, `code ${code}`).toBe('limit')
      expect(error.published).toBe('no')
    }
  })

  it('maps the write rate limits to rate-limit without a delay', () => {
    for (const code of [20028, 20029]) {
      const error = classifyDiscordError(apiError(400, code))
      expect(error.kind, `code ${code}`).toBe('rate-limit')
      expect(error.published).toBe('no')
      expect(error.retryAfterMs).toBeUndefined()
    }
  })

  it('maps a refused form or empty message to invalid', () => {
    for (const code of [50006, 50035, 10062, 40060]) {
      expect(
        classifyDiscordError(apiError(400, code)).kind,
        `code ${code}`,
      ).toBe('invalid')
    }
  })

  it('maps an unknown message, channel, guild or user to not-found', () => {
    for (const code of [10008, 10003, 10004, 10013]) {
      const error = classifyDiscordError(apiError(404, code))
      expect(error.kind, `code ${code}`).toBe('not-found')
      expect(error.published).toBe('no')
    }
  })

  it('maps a permission code to permission even on a 400', () => {
    for (const code of [50001, 50013, 50007, 50083]) {
      const error = classifyDiscordError(apiError(400, code))
      expect(error.kind, `code ${code}`).toBe('permission')
      expect(error.published).toBe('no')
    }
  })

  it('treats an unlisted 4xx code as invalid and an unlisted 4xx as invalid too', () => {
    expect(classifyDiscordError(apiError(400, 99999)).kind).toBe('invalid')
    expect(classifyDiscordError(apiError(409)).kind).toBe('invalid')
    expect(classifyDiscordError(apiError(409)).published).toBe('no')
  })

  it('treats a request that never reached Discord as retryable and unknown', () => {
    const error = classifyDiscordError(apiError(undefined))
    expect(error.kind).toBe('retryable')
    expect(error.published).toBe('unknown')
  })

  it('treats an abort as fatal and unknown', () => {
    const error = classifyDiscordError(
      new DOMException('aborted', 'AbortError'),
    )
    expect(error.kind).toBe('fatal')
    expect(error.published).toBe('unknown')
  })

  it('treats an unknown failure as retryable and unknown, and passes a PlatformError through', () => {
    const unknown = classifyDiscordError(new Error('socket hang up'))
    expect(unknown.kind).toBe('retryable')
    expect(unknown.published).toBe('unknown')
    const classified = new PlatformError('invalid', 'already classified')
    expect(classifyDiscordError(classified)).toBe(classified)
  })

  it('maps a configuration error to fatal and an identity mismatch to permission', () => {
    const config = classifyDiscordError(new DiscordConfigError('bad token'))
    expect(config.kind).toBe('fatal')
    expect(config.published).toBe('no')
    const identity = classifyDiscordError(
      new DiscordIdentityError('another account'),
    )
    expect(identity.kind).toBe('permission')
    expect(identity.published).toBe('no')
  })
})
