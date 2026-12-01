/**
 * Discord failures and their mapping onto the core platform taxonomy.
 *
 * `DiscordApiError` carries the facts the classification table of the design needs: the HTTP status, the JSON `code`
 * of an error answer, and the `retry_after` of a rate limit. `classifyDiscordError` turns those facts into the
 * `kind` / `published` pair the send pipeline retries and reports with.
 */

import {
  PlatformError,
  type PlatformErrorKind,
} from '@deepseek-ai/cordis-plugin-im-core'

/** A configuration value that can never work (empty token, a `selfId` that is not a snowflake, a bad API base URL). */
export class DiscordConfigError extends Error {
  override name = 'DiscordConfigError'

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
 * The Discord account behind the token is not the configured `selfId`.
 *
 * Runtime permanent: retrying cannot fix a misconfigured token, and continuing would admit another bot's events.
 */
export class DiscordIdentityError extends Error {
  override name = 'DiscordIdentityError'

  /**
   * @param message - which account was expected and which one answered.
   */
  constructor(message: string) {
    super(message)
  }
}

/** Fields of one failed Discord REST call. */
export interface DiscordApiErrorInit {
  /** HTTP method of the request. */
  method: string
  /** API path of the request, without the base URL. */
  path: string
  /** HTTP status of the answer; `undefined` when the request never reached Discord. */
  status?: number
  /** JSON `code` of an error answer (`opcodes-and-status-codes#json-json-error-codes`). */
  code?: number
  /** How long to wait before retrying a rate limit. */
  retryAfterMs?: number
  cause?: unknown
}

/** One failed Discord REST call. */
export class DiscordApiError extends Error {
  override name = 'DiscordApiError'
  readonly method: string
  readonly path: string
  readonly status: number | undefined
  readonly code: number | undefined
  readonly retryAfterMs: number | undefined

  /**
   * @param message - human-readable failure, already carrying the method, path and status.
   * @param init - what the call observed.
   */
  constructor(message: string, init: DiscordApiErrorInit) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.method = init.method
    this.path = init.path
    this.status = init.status
    this.code = init.code
    this.retryAfterMs = init.retryAfterMs
  }
}

/**
 * Kinds of the JSON error codes that contradict what their HTTP status alone says
 * (`opcodes-and-status-codes#json-json-error-codes`).
 *
 * Every entry is a refusal of a request Discord understood, so nothing was published. Codes not listed here take the
 * kind of their HTTP status, and an unlisted 4xx code is `invalid` because Discord still answered with a refusal.
 */
const CODE_KINDS: Readonly<Record<number, PlatformErrorKind>> = {
  30015: 'limit', // too many attachments in one message (10)
  30046: 'limit', // edited a message older than one hour too often
  40005: 'limit', // request entity too large (25 MiB per request)
  50045: 'limit', // uploaded file over the size limit (20 MiB per file)
  20028: 'rate-limit', // channel write rate limit, without `retry_after`
  20029: 'rate-limit', // guild write rate limit, without `retry_after`
  50006: 'invalid', // cannot send an empty message
  50035: 'invalid', // invalid form body
  10062: 'invalid', // unknown interaction
  40060: 'invalid', // interaction has already been acknowledged
  10008: 'not-found', // unknown message
  10003: 'not-found', // unknown channel
  10004: 'not-found', // unknown guild
  10013: 'not-found', // unknown user
  50001: 'permission', // missing access
  50013: 'permission', // missing permissions
  50007: 'permission', // cannot send messages to this user
  50083: 'permission', // thread is archived
}

/**
 * Map any failure onto the core platform taxonomy.
 *
 * A refusal Discord named (a status with an error body, or a JSON code) provably published nothing; a transport
 * failure, a 5xx answer and a body that cannot be read leave the outcome unknown.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyDiscordError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof DiscordApiError) {
    const init = {
      ...(error.code === undefined ? {} : { code: error.code }),
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      cause: error,
    }
    if (error.status === undefined) {
      // The call never reached Discord (dial failure, timeout, reset): whether it ran is unknowable.
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    const status = error.status
    if (status === 429)
      return new PlatformError('rate-limit', error.message, {
        ...init,
        published: 'no',
      })
    if (status >= 500)
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    if (status >= 400) {
      const named =
        error.code === undefined ? undefined : CODE_KINDS[error.code]
      const kind = named ?? statusKind(status) ?? 'invalid'
      return new PlatformError(kind, error.message, {
        ...init,
        published: 'no',
      })
    }
    // 1xx/3xx: the request did not reach the API the way it was meant to; whether it ran is unknowable.
    return new PlatformError('retryable', error.message, {
      ...init,
      published: 'unknown',
    })
  }
  if (error instanceof DiscordConfigError) {
    return new PlatformError('fatal', error.message, {
      published: 'no',
      cause: error,
    })
  }
  if (error instanceof DiscordIdentityError) {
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
  return new PlatformError('retryable', `discord request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}

/** The kind of a status Discord answers without a usable `code`. */
function statusKind(status: number): PlatformErrorKind | undefined {
  if (status === 401 || status === 403) return 'permission'
  if (status === 404) return 'not-found'
  if (status === 400 || status === 405) return 'invalid'
  return undefined
}

/** Whether a caught value is an abort, including the `DOMException` an aborted signal produces. */
function isAbortError(error: unknown): error is Error {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}
