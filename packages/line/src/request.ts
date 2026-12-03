/**
 * The transport every LINE REST call shares: API root, bearer authentication, JSON unwrapping, the failure
 * `errors.ts` classifies, and content download.
 *
 * The typed method surface lives on `Internal`; the generated route table calls {@link invoke}, so the migrated layer
 * and the hand-written calls (identity, push, members, content download) cannot diverge in authentication or failure
 * handling.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { Config } from './config.ts'
import { LineApiError } from './errors.ts'
import type { LineErrorDetail } from './errors.ts'

/** Root of the messaging API: every method except content download and the two audience uploads. */
export const LINE_API_ORIGIN = 'https://api.line.me'

/** Root of the content API, which serves the bytes of an inbound message. */
export const LINE_DATA_ORIGIN = 'https://api-data.line.me'

/** How much of a body that carried no JSON is kept in the error and the log; enough to recognise a gateway page. */
const BODY_PREFIX_BYTES = 512

/** One request body, query and cancellation, as the generated route table describes it. */
export interface LineRequestConfig {
  data?: object
  params?: Record<string, unknown> | undefined
  signal?: AbortSignal | undefined
}

/** What one call needs from the adapter. */
export interface LineRequest {
  readonly ctx: Context
  readonly config: Config
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether a failed `ctx.http` call was the caller's cancellation rather than a transport failure. */
function isCancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): boolean {
  if (signal?.aborted === true) return true
  if (
    (cause instanceof Error || cause instanceof DOMException) &&
    cause.name === 'AbortError'
  ) {
    return true
  }
  return signal?.reason !== undefined && cause === signal.reason
}

/** A cancelled request rejects with the signal's reason, so the classifier sees the cancellation itself. */
function cancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): unknown {
  return signal?.aborted === true ? signal.reason : cause
}

/** One JSON object, when the value is a plain object. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** The `details` array of a business refusal, keeping only the fields a log or a caller can name. */
function detailsOf(value: unknown): LineErrorDetail[] {
  if (!Array.isArray(value)) return []
  const out: LineErrorDetail[] = []
  for (const item of value) {
    const record = asRecord(item)
    if (record === undefined) continue
    out.push({
      ...(typeof record.property === 'string'
        ? { property: record.property }
        : {}),
      ...(typeof record.message === 'string'
        ? { message: record.message }
        : {}),
    })
  }
  return out
}

/** The field names a business refusal names, for the error message. */
function propertiesOf(details: readonly LineErrorDetail[]): string {
  const names = details
    .map((detail) => detail.property)
    .filter((name): name is string => name !== undefined && name !== '')
  return names.length === 0 ? '' : ` (${names.join(', ')})`
}

/**
 * Call one messaging API endpoint.
 *
 * @param request - the adapter whose credentials and context the call uses.
 * @param method - HTTP method.
 * @param path - endpoint path under {@link LINE_API_ORIGIN}.
 * @param config - body, query parameters and cancellation of the call.
 * @returns the unwrapped JSON answer.
 * @throws LineApiError when the platform refused the call or did not answer with JSON.
 */
export async function invoke<T>(
  request: LineRequest,
  method: string,
  path: string,
  config: LineRequestConfig = {},
): Promise<T> {
  let response: Response
  try {
    response = await request.ctx.http(`${LINE_API_ORIGIN}${path}`, {
      method,
      headers: { authorization: `Bearer ${request.config.token}` },
      ...(config.data === undefined ? {} : { data: config.data }),
      ...(config.params === undefined ? {} : { params: config.params }),
      ...(config.signal === undefined ? {} : { signal: config.signal }),
    })
  } catch (cause) {
    if (isCancellation(cause, config.signal)) {
      throw cancellation(cause, config.signal)
    }
    throw new LineApiError(
      `line: ${method} ${path} request failed: ${messageOf(cause)}`,
      { cause },
    )
  }

  let text: string
  try {
    text = await response.text()
  } catch (cause) {
    // Reading the body fails when the caller cancelled mid-answer; that is still a cancellation.
    if (isCancellation(cause, config.signal)) {
      throw cancellation(cause, config.signal)
    }
    throw new LineApiError(
      `line: ${method} ${path} answered ${response.status} but its body could not be read`,
      { status: response.status, cause },
    )
  }

  let body: unknown
  let nonJson = false
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      nonJson = true
    }
  }
  const record = asRecord(body)
  const platformMessage =
    typeof record?.message === 'string'
      ? record.message
      : typeof record?.error_description === 'string'
        ? record.error_description
        : undefined
  const error = typeof record?.error === 'string' ? record.error : undefined
  const details = detailsOf(record?.details)
  if (response.status < 200 || response.status >= 300 || nonJson) {
    const suffix =
      (platformMessage === undefined ? '' : `: ${platformMessage}`) +
      propertiesOf(details)
    throw new LineApiError(
      `line: ${method} ${path} answered ${response.status}${suffix}`,
      {
        status: response.status,
        ...(platformMessage === undefined ? {} : { platformMessage }),
        ...(error === undefined ? {} : { error }),
        ...(details.length === 0 ? {} : { details }),
        ...(text === '' ? {} : { bodyText: text.slice(0, BODY_PREFIX_BYTES) }),
        nonJson,
      },
    )
  }
  return body as T
}

/**
 * Download the bytes of one inbound message from the content API.
 *
 * The answer is returned as it arrived, whatever its status: the caller maps `200`/`202`/`404`/`410` to the inbound
 * media contract. A request that never got an answer rejects.
 *
 * @param request - the adapter whose credentials and context the download uses.
 * @param messageId - platform message id the bytes belong to.
 * @param signal - cancellation.
 * @returns the content API answer.
 */
export async function downloadContent(
  request: LineRequest,
  messageId: string,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    const response: Response = await request.ctx.http(
      `${LINE_DATA_ORIGIN}/v2/bot/message/${encodeURIComponent(messageId)}/content`,
      {
        headers: { authorization: `Bearer ${request.config.token}` },
        ...(signal === undefined ? {} : { signal }),
      },
    )
    return response
  } catch (cause) {
    if (isCancellation(cause, signal)) throw cancellation(cause, signal)
    throw cause
  }
}
