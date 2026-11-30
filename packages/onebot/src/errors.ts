import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { TimeoutError } from './types.ts'

/**
 * A failed `protocol: 'http'` API call: the status the implementation answered with, or `0` when the request never
 * produced a response.
 */
export class OneBotHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    options: { cause?: unknown } = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    )
    this.name = 'OneBotHttpError'
  }
}

/** Whether a caught value is the abort error of a cancelled request. */
function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

/**
 * The `retcode` a failed action carries.
 *
 * The upstream `SenderError` attaches `code` with `Object.defineProperties` and is not exported, so the classifier
 * reads the field structurally. A transport failure carries a string `code` (`ECONNREFUSED`, …) and is not one.
 *
 * @param error - the caught failure.
 * @returns the numeric `retcode`, or undefined when the failure is not an action refusal.
 */
export function senderCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? code : undefined
}

/**
 * Map any OneBot failure onto the core platform taxonomy.
 *
 * A refusal the implementation answered with is certainly unpublished; transport failures, timeouts and the
 * `status: 'async'` acknowledgement leave the outcome unknown.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyOneBotError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error

  // A `DOMException` carries a numeric `code` too (20 for `AbortError`), so cancellation is recognised before the
  // retcode branch can read it as an implementation refusal.
  if (isAbortError(error))
    return new PlatformError(
      'fatal',
      error instanceof Error ? error.message : 'onebot request aborted',
      { published: 'unknown', cause: error },
    )

  const retcode = senderCodeOf(error)
  if (retcode !== undefined) {
    const message = error instanceof Error ? error.message : String(error)
    const init = { code: retcode, cause: error }
    // 0 never reaches the classifier (`Internal._get` returns it as success); 1 is `status: 'async'`.
    if (retcode === 1)
      return new PlatformError('retryable', message, {
        ...init,
        published: 'unknown',
      })
    if (retcode === 1401 || retcode === 1403)
      return new PlatformError('permission', message, {
        ...init,
        published: 'no',
      })
    if (retcode === 1404)
      return new PlatformError('not-found', message, {
        ...init,
        published: 'no',
      })
    if (retcode === 1400)
      return new PlatformError('invalid', message, { ...init, published: 'no' })
    // Implementation-specific codes (go-cqhttp 100/103/120/200/1500, …) have no standard meaning.
    return new PlatformError('retryable', message, {
      ...init,
      published: 'unknown',
    })
  }

  if (error instanceof OneBotHttpError) {
    const init = { cause: error }
    if (error.status === 401 || error.status === 403)
      return new PlatformError('permission', error.message, {
        ...init,
        published: 'no',
      })
    if (error.status === 404)
      return new PlatformError('not-found', error.message, {
        ...init,
        published: 'no',
      })
    if (error.status >= 500)
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    if (error.status >= 400)
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    return new PlatformError('retryable', error.message, {
      ...init,
      published: 'unknown',
    })
  }

  if (error instanceof TimeoutError)
    return new PlatformError('retryable', error.message, {
      published: 'unknown',
      cause: error,
    })

  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `onebot request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
