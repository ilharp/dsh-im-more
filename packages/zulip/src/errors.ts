/**
 * Zulip failures and their mapping onto the core platform taxonomy.
 *
 * A Zulip answer reports failure in two unrelated ways: an HTTP status (429 with `retry-after`, 5xx, a transport
 * failure that produced no status at all) and a JSON envelope whose `code` names the refusal. A reported `code` is a
 * certain refusal; a status without a usable code may leave the outcome unknown, so the two are classified separately.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import { isAbortError, ZulipApiError } from './request.ts'

/** How one Zulip `code` is classified. */
export interface ZulipVerdict {
  kind: PlatformError['kind']
  published: 'no' | 'unknown'
}

/** Business codes documented with the operation they refuse. */
const VERDICTS: Readonly<Record<string, ZulipVerdict>> = {
  RATE_LIMIT_HIT: { kind: 'rate-limit', published: 'no' },
  INVALID_API_KEY: { kind: 'permission', published: 'no' },
  USER_DEACTIVATED: { kind: 'permission', published: 'no' },
  REALM_DEACTIVATED: { kind: 'permission', published: 'no' },
  BAD_EVENT_QUEUE_ID: { kind: 'not-found', published: 'no' },
  REQUEST_VARIABLE_MISSING: { kind: 'invalid', published: 'no' },
  MESSAGE_EDIT_TIME_EXPIRED: { kind: 'permission', published: 'no' },
  MOVE_MESSAGES_TIME_LIMIT_EXCEEDED: { kind: 'permission', published: 'no' },
}

/**
 * Classify one Zulip business code.
 *
 * The official error-handling page tells clients to read `code` and never parse `msg`, so an unlisted code is not
 * guessed here: the caller falls back to the HTTP status.
 */
export function verdictOfCode(code: string): ZulipVerdict | undefined {
  return VERDICTS[code]
}

/**
 * Whether a failure can only be fixed by changing the account or the configuration; the event queue stops on one
 * instead of polling again with the same credentials.
 */
export function isPermanentRefusal(error: unknown): boolean {
  if (!(error instanceof ZulipApiError)) return false
  if (error.status === 401) return true
  const code = error.code
  return (
    code === 'INVALID_API_KEY' ||
    code === 'USER_DEACTIVATED' ||
    code === 'REALM_DEACTIVATED'
  )
}

/** Whether the server refused the queue id because the queue expired or the server restarted. */
export function isQueueExpired(error: unknown): boolean {
  return error instanceof ZulipApiError && error.code === 'BAD_EVENT_QUEUE_ID'
}

/**
 * Map any Zulip failure onto the core platform taxonomy.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifyZulipError(error: unknown): PlatformError {
  if (PlatformError.is(error)) return error

  if (isAbortError(error)) {
    return new PlatformError(
      'fatal',
      error instanceof Error ? error.message : 'zulip request aborted',
      { published: 'unknown', cause: error },
    )
  }

  if (error instanceof ZulipApiError) {
    const init = {
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      cause: error,
    }
    // A 429 is the rate limiter refusing the call, whatever an envelope below it says.
    if (error.status === 429) {
      return new PlatformError('rate-limit', error.message, {
        ...init,
        published: 'no',
      })
    }
    const code = error.code
    if (code !== undefined) {
      const verdict = verdictOfCode(code)
      if (verdict !== undefined) {
        return new PlatformError(verdict.kind, error.message, {
          ...init,
          published: verdict.published,
        })
      }
    }
    if (error.status >= 500) {
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (error.status >= 400) {
      // 4xx = this request was not accepted; Zulip write operations fail before writing anything.
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    }
    // No status (the request never completed) or a non-JSON answer: the platform may have acted.
    return new PlatformError('retryable', error.message, {
      ...init,
      published: 'unknown',
    })
  }

  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `zulip request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
