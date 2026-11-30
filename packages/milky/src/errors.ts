/**
 * Milky failures and their mapping onto the core platform taxonomy.
 *
 * `MilkyApiError` carries the facts the classification table of the design needs: the API name, the HTTP status, the
 * protocol envelope status and retcode, and whether the call reached the protocol endpoint at all.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

/** A configuration value that can never work (bad `endpoint`, bad `selfId`). */
export class MilkyConfigError extends Error {
  override name = 'MilkyConfigError'

  /**
   * @param message - what is wrong with the configuration.
   * @param options - the caught cause, when any.
   */
  constructor(message: string, options?: { cause?: unknown }) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause },
    )
  }
}

/**
 * The protocol endpoint is logged into a different account than the configured `selfId`.
 *
 * Runtime permanent: retrying cannot fix a misconfigured endpoint, and continuing would admit another account's events.
 */
export class MilkyIdentityError extends Error {
  override name = 'MilkyIdentityError'

  /**
   * @param message - which account was expected and which one answered.
   */
  constructor(message: string) {
    super(message)
  }
}

/** Fields of one failed Milky API call. */
export interface MilkyApiErrorInit {
  /** API name (`send_group_message`). */
  api: string
  /** HTTP status of the answer. */
  httpStatus?: number
  /** Protocol envelope status, when the body carried a parsable one. */
  status?: 'ok' | 'failed'
  /** Protocol retcode (`-400`, `-403`, `-404`, …). */
  retcode?: number
  cause?: unknown
}

/** One failed Milky API call. */
export class MilkyApiError extends Error {
  override name = 'MilkyApiError'
  readonly api: string
  readonly httpStatus: number | undefined
  readonly status: 'ok' | 'failed' | undefined
  readonly retcode: number | undefined

  /**
   * @param message - human-readable failure, already carrying the API name.
   * @param init - what the call observed.
   */
  constructor(message: string, init: MilkyApiErrorInit) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.api = init.api
    this.httpStatus = init.httpStatus
    this.status = init.status
    this.retcode = init.retcode
  }
}

/**
 * Map any failure onto the core platform taxonomy.
 *
 * HTTP 401 / 404 / 415 and every `status: 'failed'` answer are refusals of a request the endpoint understood, so
 * nothing was published; a 5xx, a transport failure or a 2xx answer that cannot be parsed leaves the outcome unknown.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyMilkyError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof MilkyApiError) {
    const code = error.retcode ?? error.httpStatus
    const init = {
      ...(code === undefined ? {} : { code }),
      cause: error,
    }
    const httpStatus = error.httpStatus
    if (httpStatus === undefined) {
      // The call never reached the endpoint (dial failure, timeout, reset): whether it ran is unknowable.
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (httpStatus < 200 || httpStatus >= 300) {
      if (httpStatus === 401)
        return new PlatformError('permission', error.message, {
          ...init,
          published: 'no',
        })
      if (httpStatus === 404)
        return new PlatformError('fatal', error.message, {
          ...init,
          published: 'no',
        })
      if (httpStatus === 415)
        return new PlatformError('fatal', error.message, {
          ...init,
          published: 'no',
        })
      if (httpStatus >= 500)
        return new PlatformError('retryable', error.message, {
          ...init,
          published: 'unknown',
        })
      if (httpStatus >= 400)
        return new PlatformError('invalid', error.message, {
          ...init,
          published: 'no',
        })
      // 1xx/3xx: the request did not reach the API the way it was meant to; whether it ran is unknowable.
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (error.status === 'failed') {
      switch (error.retcode) {
        case -400:
          return new PlatformError('invalid', error.message, {
            ...init,
            published: 'no',
          })
        case -403:
          return new PlatformError('permission', error.message, {
            ...init,
            published: 'no',
          })
        case -404:
          return new PlatformError('not-found', error.message, {
            ...init,
            published: 'no',
          })
        default:
          // The specification fixes only -400 and -403; every other retcode is the endpoint's own refusal.
          return new PlatformError('invalid', error.message, {
            ...init,
            published: 'no',
          })
      }
    }
    // A 2xx answer without a usable envelope: the endpoint processed the call, the receipt is incomplete.
    return new PlatformError('invalid', error.message, {
      ...init,
      published: 'unknown',
    })
  }
  if (error instanceof MilkyConfigError) {
    return new PlatformError('fatal', error.message, {
      published: 'no',
      cause: error,
    })
  }
  if (error instanceof MilkyIdentityError) {
    return new PlatformError('permission', error.message, {
      published: 'no',
      cause: error,
    })
  }
  if (isAbortError(error)) {
    return new PlatformError('fatal', error.message, {
      published: 'unknown',
      cause: error,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `milky request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}

/** Whether a caught value is an abort, including the `DOMException` an aborted signal produces. */
function isAbortError(error: unknown): error is Error {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}
