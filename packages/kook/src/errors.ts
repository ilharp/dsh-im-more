import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

/** Fields a failed KOOK call carries for classification. */
export interface KookApiErrorInit {
  /** HTTP status of the answer; absent when no answer arrived (transport failure, handshake refusal). */
  status?: number
  /** KOOK's business code (`code` of the envelope, or a Gateway HELLO/RECONNECT code). */
  code?: number
  /** Delay a rate-limited answer asked for, in milliseconds. */
  retryAfterMs?: number
  cause?: unknown
}

/** One failed KOOK call: an HTTP answer, a non-zero business code, or a Gateway refusal code. */
export class KookApiError extends Error {
  readonly status: number | undefined
  readonly code: number | undefined
  readonly retryAfterMs: number | undefined

  constructor(message: string, init: KookApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'KookApiError'
    this.status = init.status
    this.code = init.code
    this.retryAfterMs = init.retryAfterMs
  }
}

/** The configured `selfId` and the account the bot token belongs to disagree. */
export class KookIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KookIdentityError'
  }
}

/** HELLO codes that only a corrected configuration can fix (missing parameter, invalid/failed/expired token). */
const PERMANENT_HELLO_CODES = new Set([40100, 40101, 40102, 40103])

/** RECONNECT codes that report a resume/session/sn refusal; v1 does not resume, so the connection is simply redialed. */
const RESUME_CODES = new Set([40106, 40107, 40108])

/**
 * Whether a HELLO answer means the configured token cannot work at all.
 * @param code - `d.code` of the HELLO frame.
 * @returns true for the four documented configuration refusals.
 */
export function isPermanentHelloCode(code: number | undefined): boolean {
  return code !== undefined && PERMANENT_HELLO_CODES.has(code)
}

/**
 * Whether a RECONNECT notice names a resume/session refusal.
 * @param code - `d.code` of the RECONNECT frame.
 * @returns true for the three documented resume refusals.
 */
export function isResumeCode(code: number | undefined): boolean {
  return code !== undefined && RESUME_CODES.has(code)
}

/** Whether a caught value is the abort error of a cancelled request. */
function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

/**
 * Map any KOOK failure onto the core platform taxonomy.
 *
 * A non-2xx answer and a non-zero business code are the platform refusing the call, so nothing was published; a
 * transport failure or a 5xx answer leaves the outcome unknown. Business codes are not interpreted beyond the two
 * documented Gateway ranges, because KOOK publishes no error-code reference (the linked page is gone).
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyKookError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error

  if (isAbortError(error)) {
    return new PlatformError(
      'fatal',
      error instanceof Error ? error.message : 'kook request aborted',
      { published: 'unknown', cause: error },
    )
  }

  if (error instanceof KookApiError) {
    const init = {
      ...(error.code === undefined ? {} : { code: error.code }),
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      cause: error,
    }
    if (error.code !== undefined && error.status === undefined) {
      // A Gateway refusal: the HELLO and RECONNECT code tables are the only documented ones.
      if (isPermanentHelloCode(error.code)) {
        return new PlatformError('permission', error.message, {
          ...init,
          published: 'no',
        })
      }
      if (isResumeCode(error.code)) {
        return new PlatformError('fatal', error.message, {
          ...init,
          published: 'no',
        })
      }
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (error.status === 429) {
      return new PlatformError('rate-limit', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (error.code !== undefined) {
      // An HTTP answer that also carries a business code: the status already says what happened.
      if (error.status === 401 || error.status === 403) {
        return new PlatformError('permission', error.message, {
          ...init,
          published: 'no',
        })
      }
      if (error.status === 404) {
        return new PlatformError('not-found', error.message, {
          ...init,
          published: 'no',
        })
      }
      if (error.status !== undefined && error.status >= 500) {
        return new PlatformError('retryable', error.message, {
          ...init,
          published: 'unknown',
        })
      }
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (error.status === 401 || error.status === 403) {
      return new PlatformError('permission', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (error.status === 404) {
      return new PlatformError('not-found', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (
      error.status !== undefined &&
      error.status >= 400 &&
      error.status < 500
    ) {
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (error.status !== undefined && error.status >= 500) {
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    // No status at all: the request never completed, so the platform may have acted.
    return new PlatformError('retryable', error.message, {
      ...init,
      published: 'unknown',
    })
  }

  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `kook request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
