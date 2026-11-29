import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

/** Fields a failed Bot API call carries for classification. */
export interface TelegramApiErrorInit {
  method: string
  status?: number
  errorCode?: number
  description?: string
  retryAfterMs?: number
  cause?: unknown
}

/** One failed Telegram Bot API call, with the fields `classify` needs. */
export class TelegramApiError extends Error {
  readonly method: string
  readonly status: number | undefined
  readonly errorCode: number | undefined
  readonly description: string | undefined
  readonly retryAfterMs: number | undefined

  constructor(message: string, init: TelegramApiErrorInit) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'TelegramApiError'
    this.method = init.method
    this.status = init.status
    this.errorCode = init.errorCode
    this.description = init.description
    this.retryAfterMs = init.retryAfterMs
  }
}

/**
 * Map any failure onto the core platform taxonomy.
 *
 * Telegram answers content and permission refusals with a JSON error code, so
 * those are certainly unpublished; transport failures and 5xx answers leave
 * the outcome unknown.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyTelegramError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof TelegramApiError) {
    const code = error.errorCode ?? error.status
    const init = {
      ...(code === undefined ? {} : { code }),
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      cause: error,
    }
    if (code === 429)
      return new PlatformError('rate-limit', error.message, {
        ...init,
        published: 'no',
      })
    if (code === 401 || code === 403)
      return new PlatformError('permission', error.message, {
        ...init,
        published: 'no',
      })
    if (code === 404)
      return new PlatformError('not-found', error.message, {
        ...init,
        published: 'no',
      })
    if (code !== undefined && code >= 500)
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    if (code !== undefined && code >= 400)
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    return new PlatformError('retryable', error.message, {
      ...init,
      published: 'unknown',
    })
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new PlatformError('fatal', error.message, {
      published: 'unknown',
      cause: error,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `telegram request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}

/** Whether an API failure means the requested edit changed nothing. */
export function isNotModified(error: unknown): boolean {
  return (
    error instanceof TelegramApiError &&
    error.errorCode === 400 &&
    (error.description ?? '').includes('message is not modified')
  )
}
