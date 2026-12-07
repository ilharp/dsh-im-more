/**
 * Platform failures of the WeCom REST surface and their mapping onto the core taxonomy.
 *
 * Almost every failure has one shape: HTTP 200 with `{ errcode, errmsg }`, where `errcode === 0` is success. The HTTP
 * layer only fails for a transport problem or a gateway. `published: 'no'` is therefore reserved for a platform refusal
 * this adapter can classify; an answer without a code, a non-JSON page and a 5xx leave the outcome open.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type { PlatformErrorKind } from '@deepseek-ai/cordis-plugin-im-core'

/** Fields one failed WeCom call carries for classification and logs. */
export interface WecomApiErrorInit {
  /** HTTP status of the answer, absent when the request never produced one. */
  status?: number
  /** The business code of an HTTP 200 answer; `0` never reaches this class. */
  errcode?: number
  /** The platform's own message for the code. */
  errmsg?: string
  /** How much of the answer body is kept for diagnostics. */
  bodyText?: string
  /** The answer was not JSON (a gateway page, a truncated answer). */
  nonJson?: boolean
  cause?: unknown
}

/** One failed WeCom API call. */
export class WecomApiError extends Error {
  readonly status: number | undefined
  readonly errcode: number | undefined
  readonly errmsg: string | undefined
  readonly bodyText: string | undefined
  readonly nonJson: boolean

  constructor(message: string, init: WecomApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'WecomApiError'
    this.status = init.status
    this.errcode = init.errcode
    this.errmsg = init.errmsg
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
const RETRYABLE: Verdict = { kind: 'retryable', published: 'unknown' }

/**
 * The codes of the WeCom global error table this adapter actually meets.
 *
 * A refusal the platform names is a request it rejected before publishing anything, so every entry is `published: 'no'`.
 */
const CODE_VERDICTS: ReadonlyMap<number, Verdict> = new Map<number, Verdict>([
  [40001, PERMISSION], // invalid secret
  [40013, PERMISSION], // invalid corpId
  [40014, PERMISSION], // invalid access_token
  [42001, PERMISSION], // access_token expired
  [40003, NOT_FOUND], // invalid userid
  [40007, INVALID], // invalid media_id
  [40008, INVALID], // invalid msgtype
  [44001, INVALID], // empty media file
  [45002, LIMIT], // message content over the limit
  [45009, RATE_LIMIT], // API call rate limit
  [45033, RATE_LIMIT], // API concurrency limit
  [48002, PERMISSION], // API not enabled for the application
  [60011, PERMISSION], // no permission for the member/department/tag
  [81013, PERMISSION], // every userid/department/tag was invalid
  [82001, INVALID], // touser/toparty/totag all empty
  [830002, LIMIT], // downloaded file too large
])

/** Codes outside the documented table whose whole family has one verdict. */
const FAMILY_VERDICTS: ReadonlyMap<number, Verdict> = new Map<number, Verdict>([
  [41001, PERMISSION], // access_token missing
  [48004, PERMISSION], // API forbidden
  [60020, PERMISSION], // IP not in the trust list
  [301002, PERMISSION], // no privilege for this API
])

/** Whether a code means the `access_token` was refused, so the token is re-minted and the call retried once. */
const TOKEN_FAILURE_CODES: ReadonlySet<number> = new Set([42001, 40014])

/**
 * Verdict of one business code, by the documented table and then by family.
 *
 * @param errcode - the `errcode` of an answer.
 * @returns its classification, or undefined for a code inside no family this adapter knows.
 */
export function verdictOfCode(errcode: number): Verdict | undefined {
  const exact = CODE_VERDICTS.get(errcode) ?? FAMILY_VERDICTS.get(errcode)
  if (exact !== undefined) return exact
  // `4xxxx` are parameter refusals, `5xxxx` gateway and retry classes, `6xxxx` authorization and `8xxxx` member and
  // media refusals; the platform documents each family as one behaviour.
  const family = Math.trunc(errcode / 10_000)
  if (family === 4) return INVALID
  if (family === 5) return RETRYABLE
  if (family === 6) return PERMISSION
  if (family === 8) return INVALID
  return undefined
}

/**
 * Whether an `errcode` means the `access_token` was refused.
 *
 * @param errcode - the code of an answer, when it carried one.
 * @returns true for the two codes the platform documents as "refresh and retry".
 */
export function isTokenFailureCode(errcode: number | undefined): boolean {
  return errcode !== undefined && TOKEN_FAILURE_CODES.has(errcode)
}

/**
 * Whether a failed call means the `access_token` was refused.
 *
 * @param error - the caught failure.
 * @returns true for the two codes the platform documents as "refresh and retry".
 */
export function isTokenFailure(error: unknown): boolean {
  return error instanceof WecomApiError && isTokenFailureCode(error.errcode)
}

/** Whether a caught value is an abort error, including the `DOMException` a signal produces. */
function isAbortError(error: unknown): error is Error | DOMException {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

/**
 * Map any failure onto the core platform taxonomy.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyWecomError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof WecomApiError) {
    const init = {
      ...(error.status === undefined ? {} : { code: error.status }),
      cause: error,
    }
    if (error.errcode !== undefined) {
      const verdict = verdictOfCode(error.errcode) ?? RETRYABLE
      return new PlatformError(verdict.kind, error.message, {
        ...init,
        code: error.errcode,
        published: verdict.published,
      })
    }
    if (error.status === 429) {
      // A rate limit refused the request; the platform publishes no retry delay, so none is invented.
      return new PlatformError('rate-limit', error.message, {
        ...init,
        published: 'no',
      })
    }
    // A body that is not JSON came from something in front of the API (a gateway page, a cut-off answer), and a 5xx or
    // a transport failure may still have reached the platform.
    if (error.status === undefined || error.nonJson || error.status >= 500) {
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (error.status !== undefined && error.status >= 400) {
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    }
    return new PlatformError('retryable', error.message, {
      ...init,
      published: 'unknown',
    })
  }
  if (isAbortError(error)) {
    return new PlatformError('fatal', error.message, {
      published: 'unknown',
      cause: error,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `wecom: request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
