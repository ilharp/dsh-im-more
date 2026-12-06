import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import { classifyWhatsappError, WhatsappApiError } from '../src/adapter.ts'

/** One failed call of a given status and Graph code. */
function refused(
  status: number,
  code?: number,
  extra: Partial<{ subcode: number; nonJson: boolean }> = {},
) {
  return new WhatsappApiError(`whatsapp: answered ${status}`, {
    status,
    ...(code === undefined ? {} : { code }),
    ...extra,
  })
}

describe('transport failures', () => {
  it('leaves the outcome unknown when the request never got an answer', () => {
    expect(
      classifyWhatsappError(
        new WhatsappApiError('whatsapp: request failed: socket hang up'),
      ),
    ).toMatchObject({ kind: 'retryable', published: 'unknown' })
  })

  it('leaves the outcome unknown when the answer was not the Graph JSON', () => {
    expect(
      classifyWhatsappError(
        new WhatsappApiError('whatsapp: answered 502', {
          status: 502,
          nonJson: true,
        }),
      ),
    ).toMatchObject({ kind: 'retryable', published: 'unknown' })
  })

  it('classifies a server error with an unlisted code as retryable', () => {
    expect(classifyWhatsappError(refused(503, 5000))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })

  it('classifies a cancellation as fatal and unknown', () => {
    expect(
      classifyWhatsappError(
        new DOMException('The operation was aborted', 'AbortError'),
      ),
    ).toMatchObject({ kind: 'fatal', published: 'unknown' })
  })

  it('classifies an unknown thrown value as a retryable unknown outcome', () => {
    expect(classifyWhatsappError(new TypeError('boom'))).toMatchObject({
      kind: 'retryable',
      published: 'unknown',
    })
  })
})

describe('Graph error codes', () => {
  it('classifies an expired token as an unpublished permission failure', () => {
    expect(classifyWhatsappError(refused(401, 190))).toMatchObject({
      kind: 'permission',
      published: 'no',
      code: 190,
    })
  })

  it('classifies an invalid parameter as unpublished', () => {
    expect(classifyWhatsappError(refused(400, 100))).toMatchObject({
      kind: 'invalid',
      published: 'no',
      code: 100,
    })
  })

  it('classifies a missing required parameter as unpublished', () => {
    expect(classifyWhatsappError(refused(400, 131008))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    expect(classifyWhatsappError(refused(400, 131009))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('classifies a message from the number to itself as an invalid request', () => {
    expect(classifyWhatsappError(refused(400, 131021))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })

  it('classifies an undeliverable recipient as missing', () => {
    expect(classifyWhatsappError(refused(400, 131026))).toMatchObject({
      kind: 'not-found',
      published: 'no',
    })
  })

  it('names the closed window and the template requirement for a re-engagement refusal', () => {
    const classified = classifyWhatsappError(refused(400, 131047))
    expect(classified).toMatchObject({
      kind: 'invalid',
      published: 'no',
      code: 131047,
    })
    expect(classified.message).toContain('24-hour')
    expect(classified.message).toContain('template message')
  })

  it('classifies throughput, pair and spam limits as unpublished rate limits', () => {
    for (const code of [4, 80007, 130429, 131048, 131056]) {
      expect(classifyWhatsappError(refused(400, code))).toMatchObject({
        kind: 'rate-limit',
        published: 'no',
        code,
      })
    }
  })

  it('classifies a restricted business account as an unpublished permission failure', () => {
    for (const code of [368, 131031, 131042]) {
      expect(classifyWhatsappError(refused(400, code))).toMatchObject({
        kind: 'permission',
        published: 'no',
        code,
      })
    }
  })

  it('leaves a platform-side unknown failure uncertain, because it may have been published', () => {
    for (const code of [131000, 131016]) {
      expect(classifyWhatsappError(refused(500, code))).toMatchObject({
        kind: 'retryable',
        published: 'unknown',
        code,
      })
    }
  })

  it('classifies a template parameter failure as unpublished', () => {
    for (const code of [
      132000, 132001, 132005, 132007, 132012, 132015, 132016,
    ]) {
      expect(classifyWhatsappError(refused(400, code))).toMatchObject({
        kind: 'invalid',
        published: 'no',
        code,
      })
    }
  })

  it('classifies an unverified or restricted number as an unpublished permission failure', () => {
    for (const code of [133004, 133005, 133006, 133008, 133010]) {
      expect(classifyWhatsappError(refused(400, code))).toMatchObject({
        kind: 'permission',
        published: 'no',
        code,
      })
    }
  })

  it('classifies an unlisted 4xx as unpublished', () => {
    expect(classifyWhatsappError(refused(418, 999))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
    expect(classifyWhatsappError(refused(418))).toMatchObject({
      kind: 'invalid',
      published: 'no',
    })
  })
})

describe('classification inputs', () => {
  it('keeps an already classified failure and never invents a retry delay', () => {
    const classified = new PlatformError('permission', 'nope', {
      published: 'no',
    })
    expect(classifyWhatsappError(classified)).toBe(classified)
    expect(
      classifyWhatsappError(refused(429, 130429)).retryAfterMs,
    ).toBeUndefined()
  })
})
