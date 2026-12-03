/**
 * Slack failures and their mapping onto the core platform taxonomy.
 *
 * A Slack Web API answer reports failure in two unrelated ways: an HTTP status (429 with `Retry-After`, 5xx, a
 * transport failure that produced no status at all) and a JSON envelope that says `ok: false` with a symbolic `error`.
 * Only the second is a certain refusal; the first can leave the outcome unknown, so the two are classified separately.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

/** Fields a failed Slack call carries for classification. */
export interface SlackApiErrorInit {
  /** Slack method whose call failed (`chat.postMessage`). */
  method: string
  /** HTTP status of the answer; `0` when the request produced none. */
  status?: number
  /** Slack's `error` string of an `ok: false` answer. */
  code?: string
  /** `Retry-After` of a 429 answer, in milliseconds. */
  retryAfterMs?: number
  cause?: unknown
}

/** One failed Slack Web API call. */
export class SlackApiError extends Error {
  readonly method: string
  readonly status: number
  readonly code: string | undefined
  readonly retryAfterMs: number | undefined

  constructor(message: string, init: SlackApiErrorInit) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'SlackApiError'
    this.method = init.method
    this.status = init.status ?? 0
    this.code = init.code
    this.retryAfterMs = init.retryAfterMs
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
 * A refusal that only an account or app change can fix.
 *
 * The socket transport stops its reconnect loop on one of these instead of dialing again, because the same credential
 * would be refused again.
 */
export class SlackFatalError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    )
    this.name = 'SlackFatalError'
  }
}

/** How one Slack `error` code is classified. */
type Verdict = Pick<PlatformError, 'kind' | 'published'>

const RATE_LIMIT = new Set(['ratelimited', 'rate_limited'])

const RETRYABLE_UNKNOWN = new Set([
  'fatal_error',
  'internal_error',
  'service_unavailable',
  'request_timeout',
])

const PERMISSION = new Set([
  'not_authed',
  'invalid_auth',
  'token_expired',
  'token_revoked',
  'account_inactive',
  'not_allowed_token_type',
  'missing_scope',
  'no_permission',
  'not_in_channel',
  'ekm_access_denied',
  'team_access_not_granted',
  'org_login_required',
  'enterprise_is_restricted',
  'two_factor_setup_required',
  'messages_tab_disabled',
  'posting_to_channel_denied',
])

const NOT_FOUND = new Set([
  'channel_not_found',
  'invalid_channel_id',
  'message_not_found',
  'team_not_found',
  'file_not_found',
  'file_is_deleted',
  'file_deleted',
])

const LIMIT = new Set([
  'no_text',
  'msg_too_long',
  'msg_blocks_too_long',
  'too_many_attachments',
  'too_many_contact_cards',
  'attachment_payload_limit_exceeded',
  'message_limit_exceeded',
])

const INVALID = new Set([
  'invalid_arguments',
  'invalid_arg_name',
  'invalid_array_arg',
  'invalid_blocks',
  'invalid_blocks_format',
  'invalid_attachments',
  'invalid_form_data',
  'invalid_post_type',
  'invalid_charset',
  'invalid_name',
  'missing_argument',
  'missing_post_type',
  'cant_broadcast_message',
  'is_inactive',
  'is_archived',
  'duplicate_channel_not_found',
  'duplicate_message_not_found',
  'deprecated_endpoint',
  'method_deprecated',
  'restricted_action_thread_only_channel',
  'restricted_action_read_only_channel',
  'restricted_action_non_threadable_channel',
  'restricted_action_thread_locked',
])

/**
 * Classify one Slack `error` code.
 *
 * A code the platform documented as "the operation may have partly succeeded" leaves the outcome unknown; every other
 * listed code was refused before anything was written. An unlisted code is not guessed: it is retryable with an
 * unknown outcome, because turning it into a safe retry would duplicate a message the platform may have accepted.
 *
 * @param code - Slack's `error` string.
 * @returns the platform error kind and whether anything was published.
 */
export function classifyCode(code: string): Verdict {
  if (RATE_LIMIT.has(code)) return { kind: 'rate-limit', published: 'no' }
  if (RETRYABLE_UNKNOWN.has(code))
    return { kind: 'retryable', published: 'unknown' }
  if (PERMISSION.has(code)) return { kind: 'permission', published: 'no' }
  if (NOT_FOUND.has(code)) return { kind: 'not-found', published: 'no' }
  if (LIMIT.has(code)) return { kind: 'limit', published: 'no' }
  if (INVALID.has(code)) return { kind: 'invalid', published: 'no' }
  // `restricted_action…` is Slack's family of policy refusals; the four thread variants above are argument refusals.
  if (code.startsWith('restricted_action')) {
    return { kind: 'permission', published: 'no' }
  }
  return { kind: 'retryable', published: 'unknown' }
}

/**
 * Map any Slack failure onto the core platform taxonomy.
 *
 * @param error - the caught failure.
 * @returns the classified platform error.
 */
export function classifySlackError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error

  if (isAbortError(error)) {
    return new PlatformError(
      'fatal',
      error instanceof Error ? error.message : 'slack request aborted',
      { published: 'unknown', cause: error },
    )
  }

  if (error instanceof SlackApiError) {
    const init = {
      ...(error.code === undefined ? {} : { code: error.code }),
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      cause: error,
    }
    // A 429 is the rate limiter refusing the call, whatever the envelope below it says.
    if (error.status === 429) {
      return new PlatformError('rate-limit', error.message, {
        ...init,
        published: 'no',
      })
    }
    if (error.code !== undefined) {
      const verdict = classifyCode(error.code)
      return new PlatformError(verdict.kind, error.message, {
        ...init,
        published: verdict.published,
      })
    }
    if (error.status >= 500) {
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (error.status >= 400) {
      return new PlatformError('invalid', error.message, {
        ...init,
        published: 'no',
      })
    }
    // No status (the request never completed) or a 2xx without an envelope: the platform may have acted.
    return new PlatformError('retryable', error.message, {
      ...init,
      published: 'unknown',
    })
  }

  const message = error instanceof Error ? error.message : String(error)
  return new PlatformError('retryable', `slack request failed: ${message}`, {
    published: 'unknown',
    cause: error,
  })
}
