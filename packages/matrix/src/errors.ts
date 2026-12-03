/**
 * Matrix failures and their mapping onto the core platform taxonomy.
 *
 * Matrix answers with one JSON envelope (`errcode`, `error`) and asks clients to decide from `errcode`, falling back
 * to the HTTP status only for `M_UNKNOWN`. A refused write is atomic, so every 4xx means nothing was published;
 * transport failures and 5xx answers leave the outcome unknown. The token-failure codes also mark the bot offline at
 * the transport layer, because the AS-issued user token has no refresh path.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type { PlatformErrorKind } from '@deepseek-ai/cordis-plugin-im-core'

/** Fields one failed Matrix call carries for classification. */
export interface MatrixApiErrorInit {
  /** HTTP method of the failed call, when the failure came from one. */
  method?: string
  /** Endpoint path of the failed call. */
  path?: string
  /** HTTP status; absent for a transport failure. */
  status?: number
  /** The envelope's `errcode`. */
  errcode?: string
  /** The envelope's human-readable `error`. */
  error?: string
  /** Delay asked for by the answer (`retry_after_ms` or `Retry-After`). */
  retryAfterMs?: number
  cause?: unknown
}

/** One failed Matrix API call, with the fields `classify` reads. */
export class MatrixApiError extends Error {
  readonly method: string | undefined
  readonly path: string | undefined
  readonly status: number | undefined
  readonly errcode: string | undefined
  readonly error: string | undefined
  readonly retryAfterMs: number | undefined

  constructor(message: string, init: MatrixApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'MatrixApiError'
    this.method = init.method
    this.path = init.path
    this.status = init.status
    this.errcode = init.errcode
    this.error = init.error
    this.retryAfterMs = init.retryAfterMs
  }
}

/** Whether a failure means the user token is gone; the bot has to be re-logged in from scratch. */
export function isTokenFailure(error: unknown): boolean {
  if (error instanceof MatrixApiError) {
    if (
      error.errcode === 'M_UNKNOWN_TOKEN' ||
      error.errcode === 'M_MISSING_TOKEN'
    )
      return true
    return error.errcode === undefined && error.status === 401
  }
  return false
}

/** The kind and publish state implied by one `errcode`. */
function byErrcode(
  errcode: string,
): { kind: PlatformErrorKind; published: 'no' | 'unknown' } | undefined {
  switch (errcode) {
    case 'M_LIMIT_EXCEEDED':
      return { kind: 'rate-limit', published: 'no' }
    case 'M_UNKNOWN_TOKEN':
    case 'M_MISSING_TOKEN':
    case 'M_FORBIDDEN':
    case 'M_EXCLUSIVE':
    case 'M_USER_DEACTIVATED':
    case 'M_CONSENT_NOT_GIVEN':
      return { kind: 'permission', published: 'no' }
    case 'M_RESOURCE_LIMIT_EXCEEDED':
      return { kind: 'retryable', published: 'no' }
    case 'M_NOT_FOUND':
      return { kind: 'not-found', published: 'no' }
    case 'M_BAD_JSON':
    case 'M_NOT_JSON':
    case 'M_MISSING_PARAM':
    case 'M_INVALID_PARAM':
      return { kind: 'invalid', published: 'no' }
    case 'M_TOO_LARGE':
      return { kind: 'limit', published: 'no' }
    default:
      return undefined
  }
}

/** The kind and publish state implied by a status when no `errcode` decides it. */
function byStatus(status: number | undefined): {
  kind: PlatformErrorKind
  published: 'no' | 'unknown'
} {
  if (status === 429) return { kind: 'rate-limit', published: 'no' }
  if (status !== undefined && status >= 500)
    return { kind: 'retryable', published: 'unknown' }
  // A 2xx answer this client could not read may still have published the event; only a refusal is certainly unpublished.
  if (status !== undefined && status >= 200 && status < 300)
    return { kind: 'retryable', published: 'unknown' }
  if (status !== undefined) return { kind: 'invalid', published: 'no' }
  return { kind: 'retryable', published: 'unknown' }
}

/**
 * Map any failure onto the core platform taxonomy.
 *
 * @param error - the caught failure.
 * @returns the classified platform error, with `retryAfterMs` when the platform named a delay.
 */
export function classifyMatrixError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof MatrixApiError) {
    const { kind, published } =
      (error.errcode === undefined || error.errcode === 'M_UNKNOWN'
        ? undefined
        : byErrcode(error.errcode)) ?? byStatus(error.status)
    const code = error.errcode ?? error.status
    return new PlatformError(kind, error.message, {
      ...(code === undefined ? {} : { code }),
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      published,
      cause: error,
    })
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new PlatformError('fatal', error.message, {
      published: 'unknown',
      cause: error,
    })
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new PlatformError('fatal', error.message, {
      published: 'unknown',
      cause: error,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `matrix request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
