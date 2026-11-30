import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  classifyOneBotError,
  OneBotHttpError,
  senderCodeOf,
} from '../src/errors.ts'
import { TimeoutError } from '../src/types.ts'
import { mountOneBot } from './mount.ts'

/** Answer the next action with one refusal envelope so `Internal._get` raises the upstream error. */
async function refusal(retcode: number): Promise<unknown> {
  const { ctx, bot } = await mountOneBot()
  bot.internal._request = async () => ({
    status: 'failed',
    retcode,
    data: null,
  })
  const error = await bot.internal.deleteMsg('1').catch((reason) => reason)
  await ctx.fiber.dispose()
  return error
}

describe('error classification', () => {
  it('reads the retcode of the upstream refusal structurally', async () => {
    const error = await refusal(1401)
    expect(senderCodeOf(error)).toBe(1401)
    expect(senderCodeOf(new Error('boom'))).toBeUndefined()
    expect(senderCodeOf({ code: 'ECONNREFUSED' })).toBeUndefined()
  })

  it('treats the async acknowledgement as retryable and unknown', () => {
    const error = new PlatformError('retryable', 'async')
    expect(error.published).toBe('unknown')
    const classified = classifyOneBotError({ code: 1, message: 'async' })
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
      code: 1,
    })
  })

  it('classifies a permission refusal as unpublished', async () => {
    for (const retcode of [1401, 1403]) {
      const classified = classifyOneBotError(await refusal(retcode))
      expect(classified).toMatchObject({
        kind: 'permission',
        published: 'no',
        code: retcode,
      })
    }
  })

  it('classifies a missing action or message as not-found and unpublished', async () => {
    const classified = classifyOneBotError(await refusal(1404))
    expect(classified).toMatchObject({
      kind: 'not-found',
      published: 'no',
      code: 1404,
    })
  })

  it('classifies invalid arguments as unpublished', async () => {
    const classified = classifyOneBotError(await refusal(1400))
    expect(classified).toMatchObject({
      kind: 'invalid',
      published: 'no',
      code: 1400,
    })
  })

  it('leaves an implementation-specific code unknown', async () => {
    const classified = classifyOneBotError(await refusal(120))
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
      code: 120,
    })
  })

  it('classifies a response timeout as retryable and unknown', () => {
    const classified = classifyOneBotError(
      new TimeoutError({ message_id: 1 }, 'send_group_msg'),
    )
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
    expect(classified.message).toContain('Timeout with request send_group_msg')
  })

  it('classifies a closed connection as retryable and unknown', () => {
    const classified = classifyOneBotError(
      new Error('onebot: the WebSocket connection has closed'),
    )
    expect(classified).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies HTTP authentication refusals as permission and unpublished', () => {
    for (const status of [401, 403]) {
      expect(
        classifyOneBotError(new OneBotHttpError('refused', status)),
      ).toMatchObject({
        kind: 'permission',
        published: 'no',
      })
    }
  })

  it('classifies an HTTP 404 as not-found and unpublished', () => {
    expect(classifyOneBotError(new OneBotHttpError('gone', 404))).toMatchObject(
      {
        kind: 'not-found',
        published: 'no',
      },
    )
  })

  it('classifies other HTTP 4xx answers as invalid and unpublished', () => {
    expect(classifyOneBotError(new OneBotHttpError('bad', 400))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('classifies HTTP 5xx answers as retryable and unknown', () => {
    expect(classifyOneBotError(new OneBotHttpError('down', 503))).toMatchObject(
      {
        kind: 'retryable',
        published: 'unknown',
      },
    )
  })

  it('classifies a cancellation as fatal and unknown', () => {
    const classified = classifyOneBotError(
      new DOMException('The operation was aborted', 'AbortError'),
    )
    expect(classified).toMatchObject({ kind: 'fatal', published: 'unknown' })
  })

  it('passes an already classified error through unchanged', () => {
    const original = new PlatformError('limit', 'too long', { published: 'no' })
    expect(classifyOneBotError(original)).toBe(original)
  })
})
