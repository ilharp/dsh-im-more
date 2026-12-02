/**
 * The failure shape of one Graph call and its mapping onto the core platform taxonomy.
 *
 * Meta rejects a message in one atomic request — authentication, the recipient, the 24-hour window, template
 * parameters and media ids are all checked before anything is delivered — so an answer carrying an error code means
 * nothing was published. Only a failure whose answer itself is inconclusive leaves the outcome unknown.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

/** Fields a failed Graph call carries for classification and logs. */
export interface WhatsappApiErrorInit {
  /** HTTP status, absent when the request never got an answer. */
  status?: number
  /** Graph error `code` (`190`, `131047`, `130429`, …). */
  code?: number
  /** Graph error `error_subcode`. */
  subcode?: number
  /** Graph error `message`. */
  platformMessage?: string
  /** Graph error `type` (`OAuthException`, `GraphMethodException`, …). */
  type?: string
  /** Graph error `error_data.details`, which names the offending field or the window state. */
  details?: string
  /** Start of the answer body, for a refusal that carried no JSON. */
  bodyText?: string
  /** The answer body was not JSON, so the status alone does not explain the outcome. */
  nonJson?: boolean
  cause?: unknown
}

/**
 * One failed Graph call.
 *
 * The Graph API answers a refusal with `{ error: { message, type, code, error_subcode?, fbtrace_id,
 * error_data? } }`, or with a page no proxy should produce.
 */
export class WhatsappApiError extends Error {
  readonly status: number | undefined
  readonly code: number | undefined
  readonly subcode: number | undefined
  readonly platformMessage: string | undefined
  readonly type: string | undefined
  readonly details: string | undefined
  readonly bodyText: string | undefined
  readonly nonJson: boolean

  constructor(message: string, init: WhatsappApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'WhatsappApiError'
    this.status = init.status
    this.code = init.code
    this.subcode = init.subcode
    this.platformMessage = init.platformMessage
    this.type = init.type
    this.details = init.details
    this.bodyText = init.bodyText
    this.nonJson = init.nonJson ?? false
  }
}

/** One classification of the Graph error table. */
interface CodeRule {
  kind: PlatformError['kind']
  published: 'no' | 'unknown'
}

/**
 * The Graph codes that override the status-based default (§7.2).
 *
 * The `132xxx` entries are template errors: this adapter sends no template, and the table stays for a caller of
 * `bot.internal.sendMessage` and for a future template mode.
 */
const CODE_RULES: ReadonlyMap<number, CodeRule> = new Map<number, CodeRule>([
  // The bearer token is invalid, expired or revoked.
  [190, { kind: 'permission', published: 'no' }],
  // Invalid or missing request parameters.
  [100, { kind: 'invalid', published: 'no' }],
  [131008, { kind: 'invalid', published: 'no' }],
  [131009, { kind: 'invalid', published: 'no' }],
  [131021, { kind: 'invalid', published: 'no' }],
  // The recipient cannot receive a message.
  [131026, { kind: 'not-found', published: 'no' }],
  // The 24-hour customer service window is closed; the message is refused for re-engagement.
  [131047, { kind: 'invalid', published: 'no' }],
  // Throughput and pair rate limits.
  [4, { kind: 'rate-limit', published: 'no' }],
  [80007, { kind: 'rate-limit', published: 'no' }],
  [130429, { kind: 'rate-limit', published: 'no' }],
  [131048, { kind: 'rate-limit', published: 'no' }],
  [131056, { kind: 'rate-limit', published: 'no' }],
  // The business account is restricted, locked or unqualified.
  [368, { kind: 'permission', published: 'no' }],
  [131031, { kind: 'permission', published: 'no' }],
  [131042, { kind: 'permission', published: 'no' }],
  [133004, { kind: 'permission', published: 'no' }],
  [133005, { kind: 'permission', published: 'no' }],
  [133006, { kind: 'permission', published: 'no' }],
  [133008, { kind: 'permission', published: 'no' }],
  [133010, { kind: 'permission', published: 'no' }],
  // The platform itself reports an unknown failure: it may have published the message.
  [131000, { kind: 'retryable', published: 'unknown' }],
  [131016, { kind: 'retryable', published: 'unknown' }],
  // Template parameters, template state.
  [132000, { kind: 'invalid', published: 'no' }],
  [132001, { kind: 'invalid', published: 'no' }],
  [132005, { kind: 'invalid', published: 'no' }],
  [132007, { kind: 'invalid', published: 'no' }],
  [132012, { kind: 'invalid', published: 'no' }],
  [132015, { kind: 'invalid', published: 'no' }],
  [132016, { kind: 'invalid', published: 'no' }],
])

/** The message of a re-engagement refusal names the window and the only way out of it. */
const CLOSED_WINDOW =
  'whatsapp: the 24-hour customer service window is closed (131047): a free-form message ' +
  'cannot be sent until the recipient writes again, and only a template message could reach them before that'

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
export function classifyWhatsappError(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error
  if (error instanceof WhatsappApiError) {
    // The Graph `code` is the platform's own identity of the failure; the HTTP status is only the transport's view.
    const code = error.code ?? error.status
    const init = {
      ...(code === undefined ? {} : { code }),
      cause: error,
    }
    // No answer at all, or an answer that is not the Graph JSON envelope (a proxy page, a cut-off reply): the status
    // alone cannot say whether the request was rejected or half-processed.
    if (error.status === undefined || error.nonJson) {
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    if (error.code === 131047) {
      return new PlatformError('invalid', CLOSED_WINDOW, {
        code: error.code,
        published: 'no',
        cause: error,
      })
    }
    const rule =
      error.code === undefined ? undefined : CODE_RULES.get(error.code)
    if (rule !== undefined) {
      return new PlatformError(rule.kind, error.message, {
        ...init,
        published: rule.published,
      })
    }
    if (error.status >= 500) {
      return new PlatformError('retryable', error.message, {
        ...init,
        published: 'unknown',
      })
    }
    // Every other answered 4xx: the request was refused before delivery, so nothing was published.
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
  return new PlatformError(
    'retryable',
    `whatsapp: request failed: ${message}`,
    { published: 'unknown', cause: error },
  )
}
