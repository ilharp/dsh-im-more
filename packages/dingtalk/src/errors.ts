/**
 * Platform failures of the DingTalk REST surface and their mapping onto the core taxonomy.
 *
 * DingTalk answers failures in three forms: an HTTP 4xx with `{ code, message, requestid }` (the `/v1.0/*` endpoints), an
 * HTTP 200 with `{ errcode, errmsg }` (the legacy `oapi` endpoints, such as the media upload), and an HTML page from
 * the IP-dimension rate limiter. Only an explicit platform refusal may be reported as `published: 'no'`.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type { PlatformErrorKind } from '@deepseek-ai/cordis-plugin-im-core'

/** Fields one failed DingTalk call carries for classification. */
export interface DingtalkApiErrorInit {
  /** HTTP status of the answer, absent when the request never produced one. */
  status?: number
  /** `code` of a `/v1.0/*` answer or `errcode` of an `oapi` one. */
  code?: string | number
  /** `requestid` of a `/v1.0/*` answer, for a support ticket. */
  requestid?: string
  /** The answer body, kept for diagnostics; long bodies are truncated. */
  bodyText?: string
  /** The answer was not JSON (the HTML page of the IP-dimension rate limiter, a proxy error page). */
  nonJson?: boolean
  cause?: unknown
}

/** One failed DingTalk call, with the fields `classify` needs. */
export class DingtalkApiError extends Error {
  readonly status: number | undefined
  readonly code: string | number | undefined
  readonly requestid: string | undefined
  readonly bodyText: string | undefined
  readonly nonJson: boolean

  constructor(message: string, init: DingtalkApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'DingtalkApiError'
    this.status = init.status
    this.code = init.code
    this.requestid = init.requestid
    this.bodyText = init.bodyText
    this.nonJson = init.nonJson ?? false
  }
}

/** One classification of a platform code or status. */
interface Verdict {
  kind: PlatformErrorKind
  published: 'no' | 'unknown'
}

const RATE_LIMIT: Verdict = { kind: 'rate-limit', published: 'no' }
const LIMIT: Verdict = { kind: 'limit', published: 'no' }
const PERMISSION: Verdict = { kind: 'permission', published: 'no' }
const NOT_FOUND: Verdict = { kind: 'not-found', published: 'no' }
const INVALID: Verdict = { kind: 'invalid', published: 'no' }
/** The platform reports an unknown send result: it may or may not have published, so the outcome stays open. */
const INVALID_UNKNOWN: Verdict = { kind: 'invalid', published: 'unknown' }
const RETRYABLE: Verdict = { kind: 'retryable', published: 'unknown' }

/**
 * Codes of the documented error tables of `groupMessages/send`, `oToMessages/batchSend` and `groupMessages/recall`
 * (three near-identical tables), plus the shared frequency-limit codes and the legacy `oapi` errcodes.
 */
const CODE_VERDICTS: readonly (readonly [Verdict, readonly string[]])[] = [
  [
    RATE_LIMIT,
    [
      'send.too.fast',
      'send.byToken.tooFast',
      'too.many.group',
      'too.many.people',
      '90018',
      '90006',
      '90002',
      'Forbidden.AccessDenied.QpsLimitForAppkeyAndApi',
    ],
  ],
  [
    LIMIT,
    [
      'invalidParameter.msgParam.tooLong',
      'invalidParameter.userIds.overMax',
      'invalidParameter.processQueryKeys.overMax',
    ],
  ],
  [
    PERMISSION,
    [
      'InvalidAuthentication',
      'invalidParameter.token.invalid',
      'Forbidden.AccessDenied.AccessTokenInvalid',
      'send.forbidden',
      'bot.forbidden.sendMessage',
      'unauthorized',
      'auth.error',
      'not.allowed.robotCode',
      'ip.not.match',
      'keywords.not.match',
      'sign.not.match',
      'only.groupAdmin.canAtAll',
      'conversation.org.notMatch',
    ],
  ],
  [
    NOT_FOUND,
    [
      'invalidParameter.robotCode.empty',
      'invalidParameter.robotCode.missing',
      'invalidParameter.robotCode.invalid',
      'invalidParameter.robotCode.notExsit',
      'invalidParameter.robotCode.auth',
      'invalidParameter.robotCode.coolApp',
      'template.not.existed',
      'template.stopped',
      'bot.stopped',
      'resource.not.found',
      'resource.unavailable',
      'notFound.robotCode',
      'invalid.openConversationId',
      'miss.openConversationId',
      'group.disbanded',
      'staffId.notExisted',
      'robot.oto.notExist',
      'chatbotId.notAllow.sendOTO',
      'invalidParameter.processQueryKey.missing',
      'invalid.processQueryKey',
      'session.notExisted',
      'session.expired',
      'token.notExisted',
    ],
  ],
  [
    INVALID,
    [
      'invalidParameter.msgKey.empty',
      'invalidParameter.msgKey.invalid',
      'invalidParameter.msg.unsupport',
      'invalidParameter.msgParam.invalid',
      'invalidParameter.msgBody.invalid',
      'invalidParameter.param.invalid',
      'contain.unsafe.url',
      'contain.notAllowed.text',
      'contain.notAllowed.picture',
      'contain.notAllowed.content',
    ],
  ],
  [INVALID_UNKNOWN, ['unknown.send.result']],
  [RETRYABLE, ['system.error', 'send.ding.exception']],
]

/** Code prefixes whose whole family has one verdict (`miss.param.*`, `invalid.param.actionCard*`, `4xxxx` errcodes). */
const CODE_PREFIX_VERDICTS: readonly (readonly [Verdict, string])[] = [
  [INVALID, 'miss.param.'],
  [INVALID, 'invalid.param.actionCard'],
]

const EXACT_CODES: ReadonlyMap<string, Verdict> = new Map(
  CODE_VERDICTS.flatMap(([verdict, codes]) =>
    codes.map((code): [string, Verdict] => [code, verdict]),
  ),
)

/**
 * Verdict of one platform code, if the tables cover it.
 * @param code - `code` of a `/v1.0/*` answer or `errcode` of an `oapi` one.
 * @returns its classification, or undefined for a code this adapter does not know.
 */
export function verdictOfCode(code: string): Verdict | undefined {
  const exact = EXACT_CODES.get(code)
  if (exact !== undefined) return exact
  for (const [verdict, prefix] of CODE_PREFIX_VERDICTS) {
    if (code.startsWith(prefix)) return verdict
  }
  // The legacy media endpoints answer 400xx for a refused file; the exact codes are not cross-checked one by one.
  if (/^400\d{2}$/.test(code)) return INVALID
  return undefined
}

/** Codes that name the application credentials rather than a policy the caller can fix. */
const AUTH_CODES: ReadonlySet<string> = new Set([
  'InvalidAuthentication',
  'invalidParameter.token.invalid',
  'Forbidden.AccessDenied.AccessTokenInvalid',
])

/** Whether a failed call means the access token was refused, so the token is re-minted and the call retried once. */
export function isAuthFailure(error: unknown): boolean {
  if (!(error instanceof DingtalkApiError)) return false
  if (error.status === 401) return true
  return error.code !== undefined && AUTH_CODES.has(String(error.code))
}

const CREDENTIAL_CODES: ReadonlySet<string> = new Set([
  ...AUTH_CODES,
  'invalidClientIdOrSecret',
  'invalidClientId',
  'invalidClientSecret',
  'app.not.found',
])

/**
 * Whether a failed Stream registration names the configured credentials themselves.
 *
 * Such a refusal cannot be fixed by reconnecting: the loop stops and the bot reports the error until the profile is
 * edited.
 *
 * @param error - the caught failure.
 * @returns true for a credential code such as `invalidClientIdOrSecret`.
 */
export function isCredentialRefusal(error: unknown): boolean {
  return (
    error instanceof DingtalkApiError &&
    error.code !== undefined &&
    CREDENTIAL_CODES.has(String(error.code))
  )
}

/**
 * Whether a failed Stream registration is an authentication or authorisation refusal.
 *
 * A refusal without a credential code may be transient (a gateway hiccup, a rate-limited gateway), so the loop keeps
 * retrying; a run of them means the credentials are wrong.
 *
 * @param error - the caught failure.
 * @returns true for a 401/403 answer or a credential code.
 */
export function isAuthRefusal(error: unknown): boolean {
  return (
    error instanceof DingtalkApiError &&
    (error.status === 401 || error.status === 403 || isCredentialRefusal(error))
  )
}

/** The verdict of a failed call: the code table first, then the HTTP status, then an assumed transient failure. */
function verdictOf(error: DingtalkApiError): Verdict {
  // A body that is not JSON came from something in front of the API (the IP-dimension rate limiter, a gateway), so the
  // platform's own status cannot say whether the request was accepted.
  if (error.nonJson) return RETRYABLE
  if (error.code !== undefined) {
    const verdict = verdictOfCode(String(error.code))
    if (verdict !== undefined) return verdict
  }
  if (error.status === 429) return RATE_LIMIT
  if (error.status === 401 || error.status === 403) return PERMISSION
  if (error.status === 404) return NOT_FOUND
  if (error.status !== undefined && error.status >= 400 && error.status < 500)
    return INVALID
  return RETRYABLE
}

/**
 * Map any failure onto the core platform taxonomy.
 *
 * A transport failure, a 5xx answer or a non-JSON answer leaves the outcome open: the request may have reached the
 * platform. Only a documented refusal is reported as unpublished.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyDingtalkError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof DingtalkApiError) {
    const verdict = verdictOf(error)
    return new PlatformError(verdict.kind, error.message, {
      ...(error.code === undefined ? {} : { code: error.code }),
      published: verdict.published,
      cause: error,
    })
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new PlatformError('fatal', error.message, {
      published: 'unknown',
      cause: error,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `dingtalk request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
