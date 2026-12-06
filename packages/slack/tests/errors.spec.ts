import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  classifyCode,
  classifySlackError,
  SlackApiError,
} from '../src/adapter.ts'

/** The classification of one `ok: false` code. */
function codeVerdict(code: string): [string, string] {
  const verdict = classifyCode(code)
  return [verdict.kind, verdict.published]
}

describe('Slack error codes', () => {
  it('classifies a rate limit as an unpublished refusal', () => {
    expect(codeVerdict('ratelimited')).toEqual(['rate-limit', 'no'])
    expect(codeVerdict('rate_limited')).toEqual(['rate-limit', 'no'])
  })

  it('keeps a platform-side failure open, because it may have partly succeeded', () => {
    expect(codeVerdict('fatal_error')).toEqual(['retryable', 'unknown'])
    expect(codeVerdict('internal_error')).toEqual(['retryable', 'unknown'])
    expect(codeVerdict('service_unavailable')).toEqual(['retryable', 'unknown'])
    expect(codeVerdict('request_timeout')).toEqual(['retryable', 'unknown'])
  })

  it('classifies an authentication or policy refusal as permission', () => {
    expect(codeVerdict('invalid_auth')).toEqual(['permission', 'no'])
    expect(codeVerdict('missing_scope')).toEqual(['permission', 'no'])
    expect(codeVerdict('not_in_channel')).toEqual(['permission', 'no'])
    expect(codeVerdict('restricted_action')).toEqual(['permission', 'no'])
  })

  it('classifies a missing target as not-found', () => {
    expect(codeVerdict('message_not_found')).toEqual(['not-found', 'no'])
    expect(codeVerdict('channel_not_found')).toEqual(['not-found', 'no'])
    expect(codeVerdict('file_not_found')).toEqual(['not-found', 'no'])
  })

  it('classifies a content bound as limit', () => {
    expect(codeVerdict('msg_too_long')).toEqual(['limit', 'no'])
    expect(codeVerdict('no_text')).toEqual(['limit', 'no'])
  })

  it('classifies an argument refusal as invalid', () => {
    expect(codeVerdict('invalid_arguments')).toEqual(['invalid', 'no'])
    expect(codeVerdict('invalid_name')).toEqual(['invalid', 'no'])
    expect(codeVerdict('restricted_action_thread_locked')).toEqual([
      'invalid',
      'no',
    ])
  })

  it('does not guess an unlisted code', () => {
    expect(codeVerdict('some_future_error')).toEqual(['retryable', 'unknown'])
  })
})

describe('classifySlackError', () => {
  it('passes an already classified error through', () => {
    const original = new PlatformError('invalid', 'nope', { published: 'no' })
    expect(classifySlackError(original)).toBe(original)
  })

  it('reads Retry-After of a 429 answer', () => {
    const error = new SlackApiError('slack chat.postMessage was rate limited', {
      method: 'chat.postMessage',
      status: 429,
      code: 'ratelimited',
      retryAfterMs: 3_000,
    })
    const classified = classifySlackError(error)
    expect(classified).toMatchObject({
      kind: 'rate-limit',
      published: 'no',
      retryAfterMs: 3_000,
      code: 'ratelimited',
    })
  })

  it('classifies a 429 without Retry-After as a rate limit with no delay', () => {
    const classified = classifySlackError(
      new SlackApiError('rate limited', { method: 'users.list', status: 429 }),
    )
    expect(classified).toMatchObject({ kind: 'rate-limit', published: 'no' })
    expect(classified.retryAfterMs).toBeUndefined()
  })

  it('treats a server error without an envelope as an unknown outcome', () => {
    const classified = classifySlackError(
      new SlackApiError('slack users.list answered 503', {
        method: 'users.list',
        status: 503,
      }),
    )
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('treats a client error without an envelope as unpublished', () => {
    const classified = classifySlackError(
      new SlackApiError('slack users.list answered 400', {
        method: 'users.list',
        status: 400,
      }),
    )
    expect(classified).toMatchObject({ kind: 'invalid', published: 'no' })
  })

  it('treats a request that produced no response as an unknown outcome', () => {
    const classified = classifySlackError(
      new SlackApiError('slack chat.postMessage request failed', {
        method: 'chat.postMessage',
      }),
    )
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies a cancellation as fatal', () => {
    const classified = classifySlackError(
      new DOMException('The operation was aborted', 'AbortError'),
    )
    expect(classified).toMatchObject({ kind: 'fatal', published: 'unknown' })
  })

  it('classifies an unrecognized failure as retryable', () => {
    expect(classifySlackError(new Error('boom'))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(classifySlackError('boom')).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })
})
