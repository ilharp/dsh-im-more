import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { describe, expect, it } from 'vitest'
import {
  classifyDingtalkError,
  DingtalkApiError,
  isAuthRefusal,
  isCredentialRefusal,
  verdictOfCode,
} from '../src/adapter.ts'

/** The classification of one platform code. */
function codeVerdict(code: string): [string, string] {
  const verdict = verdictOfCode(code)
  expect(verdict, `no verdict for ${code}`).toBeDefined()
  return [verdict!.kind, verdict!.published]
}

/** The classification of one failed call. */
function verdictOf(error: DingtalkApiError): [string, string] {
  const classified = classifyDingtalkError(error)
  return [classified.kind, classified.published]
}

describe('rate limits', () => {
  it('classifies the documented send throttles as unpublished', () => {
    for (const code of [
      'send.too.fast',
      'send.byToken.tooFast',
      'too.many.group',
      'too.many.people',
    ]) {
      expect(codeVerdict(code)).toEqual(['rate-limit', 'no'])
    }
  })

  it('classifies the shared frequency codes as rate limits', () => {
    for (const code of [
      '90018',
      '90006',
      '90002',
      'Forbidden.AccessDenied.QpsLimitForAppkeyAndApi',
    ]) {
      expect(codeVerdict(code)).toEqual(['rate-limit', 'no'])
    }
  })

  it('classifies an HTTP 429 as a rate limit', () => {
    expect(
      verdictOf(new DingtalkApiError('throttled', { status: 429 })),
    ).toEqual(['rate-limit', 'no'])
  })
})

describe('content limits', () => {
  it('classifies an over-long body and an over-long id list', () => {
    expect(codeVerdict('invalidParameter.msgParam.tooLong')).toEqual([
      'limit',
      'no',
    ])
    expect(codeVerdict('invalidParameter.userIds.overMax')).toEqual([
      'limit',
      'no',
    ])
    expect(codeVerdict('invalidParameter.processQueryKeys.overMax')).toEqual([
      'limit',
      'no',
    ])
  })
})

describe('credentials and policy', () => {
  it('classifies an invalid token as a permission failure', () => {
    for (const code of [
      'InvalidAuthentication',
      'invalidParameter.token.invalid',
      'Forbidden.AccessDenied.AccessTokenInvalid',
    ]) {
      expect(codeVerdict(code)).toEqual(['permission', 'no'])
    }
  })

  it('classifies a refused send policy as permission', () => {
    expect(codeVerdict('send.forbidden')).toEqual(['permission', 'no'])
    expect(codeVerdict('bot.forbidden.sendMessage')).toEqual([
      'permission',
      'no',
    ])
    expect(codeVerdict('conversation.org.notMatch')).toEqual([
      'permission',
      'no',
    ])
  })

  it('classifies an HTTP 401 and 403 as permission', () => {
    expect(
      verdictOf(new DingtalkApiError('unauthorized', { status: 401 })),
    ).toEqual(['permission', 'no'])
    expect(
      verdictOf(new DingtalkApiError('forbidden', { status: 403 })),
    ).toEqual(['permission', 'no'])
  })

  it('tells a credential refusal from a retryable authentication refusal', () => {
    expect(
      isCredentialRefusal(
        new DingtalkApiError('x', { code: 'invalidClientIdOrSecret' }),
      ),
    ).toBe(true)
    expect(
      isCredentialRefusal(new DingtalkApiError('x', { status: 401 })),
    ).toBe(false)
    expect(isAuthRefusal(new DingtalkApiError('x', { status: 401 }))).toBe(true)
    expect(
      isAuthRefusal(new DingtalkApiError('x', { code: 'send.forbidden' })),
    ).toBe(false)
  })
})

describe('missing referents', () => {
  it('classifies a missing robot, template or resource as not-found', () => {
    for (const code of [
      'invalidParameter.robotCode.empty',
      'invalidParameter.robotCode.notExsit',
      'template.not.existed',
      'bot.stopped',
      'resource.not.found',
      'notFound.robotCode',
    ]) {
      expect(codeVerdict(code)).toEqual(['not-found', 'no'])
    }
  })

  it('classifies a missing conversation or recipient as not-found', () => {
    for (const code of [
      'invalid.openConversationId',
      'group.disbanded',
      'staffId.notExisted',
      'robot.oto.notExist',
    ]) {
      expect(codeVerdict(code)).toEqual(['not-found', 'no'])
    }
  })

  it('classifies an expired recall target as not-found', () => {
    expect(codeVerdict('invalid.processQueryKey')).toEqual(['not-found', 'no'])
    expect(codeVerdict('session.expired')).toEqual(['not-found', 'no'])
    expect(verdictOf(new DingtalkApiError('gone', { status: 404 }))).toEqual([
      'not-found',
      'no',
    ])
  })
})

describe('invalid requests', () => {
  it('classifies a malformed body as invalid', () => {
    for (const code of [
      'invalidParameter.msgKey.empty',
      'invalidParameter.msgParam.invalid',
      'invalidParameter.msgBody.invalid',
    ]) {
      expect(codeVerdict(code)).toEqual(['invalid', 'no'])
    }
  })

  it('classifies the whole miss.param and actionCard families as invalid', () => {
    expect(codeVerdict('miss.param.markdownTotitle')).toEqual(['invalid', 'no'])
    expect(codeVerdict('miss.param.markdownTotext')).toEqual(['invalid', 'no'])
    expect(codeVerdict('invalid.param.actionCard5')).toEqual(['invalid', 'no'])
  })

  it('classifies a content-safety refusal as invalid', () => {
    expect(codeVerdict('contain.unsafe.url')).toEqual(['invalid', 'no'])
    expect(codeVerdict('contain.notAllowed.text')).toEqual(['invalid', 'no'])
  })

  it('classifies an HTTP 400 without a listed code as invalid', () => {
    expect(
      verdictOf(new DingtalkApiError('bad request', { status: 400 })),
    ).toEqual(['invalid', 'no'])
  })
})

describe('outcomes the platform leaves open', () => {
  it('keeps an unknown send result open, because the platform says it does not know', () => {
    expect(codeVerdict('unknown.send.result')).toEqual(['invalid', 'unknown'])
  })

  it('keeps a server-side failure open', () => {
    expect(codeVerdict('system.error')).toEqual(['retryable', 'unknown'])
    expect(codeVerdict('send.ding.exception')).toEqual(['retryable', 'unknown'])
    expect(
      verdictOf(new DingtalkApiError('server error', { status: 500 })),
    ).toEqual(['retryable', 'unknown'])
  })

  it('keeps a non-JSON answer open, because the gateway may have accepted the request', () => {
    expect(
      verdictOf(
        new DingtalkApiError('<html>blocked</html>', {
          status: 200,
          nonJson: true,
        }),
      ),
    ).toEqual(['retryable', 'unknown'])
    expect(
      verdictOf(
        new DingtalkApiError('<html>blocked</html>', {
          status: 403,
          nonJson: true,
        }),
      ),
    ).toEqual(['retryable', 'unknown'])
  })

  it('keeps a transport failure open', () => {
    expect(verdictOf(new DingtalkApiError('fetch failed'))).toEqual([
      'retryable',
      'unknown',
    ])
  })

  it('keeps a cancellation fatal and open', () => {
    const abort = new DOMException('The operation was aborted', 'AbortError')
    expect(classifyDingtalkError(abort)).toMatchObject({
      kind: 'fatal',
      published: 'unknown',
    })
  })

  it('does not guess an unlisted code', () => {
    expect(() => verdictOfCode('some.future.code')).not.toThrow()
    expect(verdictOfCode('some.future.code')).toBeUndefined()
    expect(
      verdictOf(
        new DingtalkApiError('x', { status: 200, code: 'some.future.code' }),
      ),
    ).toEqual(['retryable', 'unknown'])
  })

  it('passes an already classified error through unchanged', () => {
    const error = new PlatformError('limit', 'too long', { published: 'no' })
    expect(classifyDingtalkError(error)).toBe(error)
  })
})

describe('legacy oapi errcodes', () => {
  it('classifies a refused file type as invalid', () => {
    expect(codeVerdict('40004')).toEqual(['invalid', 'no'])
    expect(codeVerdict('40006')).toEqual(['invalid', 'no'])
    expect(codeVerdict('40007')).toEqual(['invalid', 'no'])
  })

  it('classifies a legacy frequency code as a rate limit', () => {
    expect(codeVerdict('90018')).toEqual(['rate-limit', 'no'])
  })

  it('does not guess a legacy system code', () => {
    expect(verdictOfCode('88')).toBeUndefined()
    expect(verdictOfCode('60121')).toBeUndefined()
  })
})
