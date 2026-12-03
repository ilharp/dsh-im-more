import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

/** One field-level detail of a LINE business error (`details[].property`). */
export interface LineErrorDetail {
  property?: string
  message?: string
}

/** Fields a failed LINE API call carries for classification and logs. */
export interface LineApiErrorInit {
  /** HTTP status, absent when the request never got an answer. */
  status?: number
  /** Text of the `message` / `error_description` field, whichever the answer carries. */
  platformMessage?: string
  /** The `error` field of a token or request-format refusal. */
  error?: string
  details?: readonly LineErrorDetail[]
  /** Start of the answer body, for a refusal that carried no JSON. */
  bodyText?: string
  /** The answer body was not JSON, so the status alone does not explain the outcome. */
  nonJson?: boolean
  cause?: unknown
}

/**
 * One failed LINE Messaging API call.
 *
 * LINE answers a refusal in one of two JSON envelopes — `{ message, details[] }` for a business refusal and
 * `{ error, error_description }` for a token or request-format refusal — or with a page no proxy should produce.
 */
export class LineApiError extends Error {
  readonly status: number | undefined
  readonly platformMessage: string | undefined
  readonly error: string | undefined
  readonly details: readonly LineErrorDetail[]
  readonly bodyText: string | undefined
  readonly nonJson: boolean

  constructor(message: string, init: LineApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'LineApiError'
    this.status = init.status
    this.platformMessage = init.platformMessage
    this.error = init.error
    this.details = init.details ?? []
    this.bodyText = init.bodyText
    this.nonJson = init.nonJson ?? false
  }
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
 * A LINE refusal is a request-level answer: the platform rejects the whole request or sends all of it, so every 4xx
 * means nothing was published. Transport failures, answers whose body is not JSON and 5xx leave the outcome unknown.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyLineError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof LineApiError) {
    const status = error.status
    const init = {
      ...(status === undefined ? {} : { code: status }),
      cause: error,
    }
    // The answer body was not the platform's JSON envelope (a proxy page, a cut-off answer): the status alone cannot
    // say whether the request was rejected or half-processed.
    if (status === undefined || error.nonJson) {
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (status === 429) {
      return new PlatformError('rate-limit', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (status === 401 || status === 403) {
      return new PlatformError('permission', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (status === 404 || status === 410) {
      return new PlatformError('not-found', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (status === 409) {
      // Only a request carrying `X-Line-Retry-Key` answers 409, and it means the key was already accepted: the
      // message may have been sent.
      return new PlatformError('fatal', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (status === 413) {
      return new PlatformError('limit', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (status >= 500) {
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
  if (isAbortError(error)) {
    return new PlatformError('fatal', error.message, {
      published: 'unknown',
      cause: error,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `line: request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
