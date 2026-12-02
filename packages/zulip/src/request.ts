/**
 * Zulip REST transport: the base URL and Basic credentials, form/query encoding, the JSON envelope and its error
 * codes, credential-free media downloads and the single multipart upload endpoint.
 *
 * The migrated `Internal` class in `types/internal.ts` keeps the complete documented method surface for
 * `bot.internal`; its generated methods call {@link invoke} so every request shares one wire implementation.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Http } from '@deepseek-ai/cordis-plugin-http'

/** Message of any caught value, for a request description. */
function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** The transport error's own cause appended when the http service wrapped it (`fetch … failed`). */
function describeCause(cause: unknown): string {
  const message = messageOf(cause)
  if (
    cause instanceof Error &&
    cause.cause !== undefined &&
    cause.cause !== cause
  ) {
    const inner = messageOf(cause.cause)
    if (inner !== '' && !message.includes(inner)) return `${message}: ${inner}`
  }
  return message
}

/** Whether a caught value is the abort error of a cancelled request. */
export function isAbortError(cause: unknown): boolean {
  return (
    (cause instanceof Error || cause instanceof DOMException) &&
    cause.name === 'AbortError'
  )
}

/** The request data one `Internal` method built: query parameters for GET/DELETE, a body otherwise. */
export interface ZulipRequestConfig {
  params?: Record<string, any>
  data?: any
}

/** Everything one bot needs to make Zulip API requests. */
export interface ZulipRequest {
  readonly ctx: Context
  /** API root without a trailing slash (`https://org.zulipchat.com/api/v1`). */
  readonly base: string
  readonly email: string
  readonly key: string
  readonly userAgent: string
}

/** One documented failure of the Zulip API; the body is `{ result: 'error', msg, code }` when the server sent one. */
export interface ZulipApiErrorInit {
  /** HTTP status of the answer; `0` when the request produced none. */
  status?: number
  /** Parsed JSON body, when the answer carried one. */
  body?: unknown
  /** Delay a 429 asks for, in milliseconds. */
  retryAfterMs?: number
  cause?: unknown
}

/** One failed Zulip API request. */
export class ZulipApiError extends Error {
  readonly status: number
  readonly body: unknown
  readonly retryAfterMs: number | undefined

  constructor(message: string, init: ZulipApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'ZulipApiError'
    this.status = init.status ?? 0
    this.body = init.body
    this.retryAfterMs = init.retryAfterMs
  }

  /** The `code` of the answered error envelope (`BAD_EVENT_QUEUE_ID`, `RATE_LIMIT_HIT`, …). */
  get code(): string | undefined {
    return stringField(this.body, 'code')
  }

  /** The `result` of the answered envelope (`success` / `error`). */
  get result(): string | undefined {
    return stringField(this.body, 'result')
  }
}

/** A string field of a JSON object from the wire, when that value is an object with a string there. */
export function stringField(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const found = (value as Record<string, unknown>)[key]
  return typeof found === 'string' ? found : undefined
}

/** Build the request endpoints of one bot. */
export function createZulipRequest(
  ctx: Context,
  config: { baseUrl: string; email: string; key: string },
): ZulipRequest {
  return {
    ctx,
    base: `${config.baseUrl.replace(/\/+$/, '')}/api/v1`,
    email: config.email,
    key: config.key,
    userAgent: 'dsh-im-zulip/0.1.0',
  }
}

/** The `Authorization` header of the bot's Basic credentials. */
function authorization(request: ZulipRequest): string {
  return `Basic ${Buffer.from(`${request.email}:${request.key}`).toString('base64')}`
}

/**
 * Encode a request body as form fields; arrays (a direct message's recipients) become their JSON text and booleans
 * their lowercase word, as the Zulip API's form encoding expects.
 */
export function encodeForm(data: Record<string, unknown>): URLSearchParams {
  const form = new URLSearchParams()
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) form.append(key, JSON.stringify(value))
    else form.append(key, String(value))
  }
  return form
}

/**
 * A `Retry-After` of a 429 answer, in milliseconds.
 *
 * The value is documented in seconds and may be fractional; the official example puts it in the response body, so
 * both the header and that body field are read.
 */
export function retryAfterOf(
  response: Response,
  body: unknown,
): number | undefined {
  const fromHeader = secondsOf(response.headers.get('retry-after'))
  if (fromHeader !== undefined) return fromHeader
  if (typeof body !== 'object' || body === null) return undefined
  const value = (body as Record<string, unknown>)['retry-after']
  return secondsOf(
    typeof value === 'number'
      ? String(value)
      : typeof value === 'string'
        ? value
        : null,
  )
}

/** Seconds (possibly fractional) as milliseconds, when the text parses as a non-negative number. */
function secondsOf(text: string | null): number | undefined {
  if (text === null) return undefined
  const seconds = Number(text)
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  return seconds * 1000
}

/** Read a JSON body; `undefined` when the answer carried no parseable JSON. */
async function jsonOf(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    // A proxy error page or a truncated answer: the caller reports the status instead of a parse failure.
    error
    return undefined
  }
}

/** A short description of the answered body, for the error message. */
function describeBody(body: unknown): string {
  const message = stringField(body, 'msg')
  const code = stringField(body, 'code')
  if (message !== undefined && code !== undefined) return `${code}: ${message}`
  if (message !== undefined) return message
  if (code !== undefined) return code
  return ''
}

/**
 * Perform one API request and return its parsed JSON body.
 *
 * @param request - endpoints and credentials of the bot.
 * @param method - HTTP method.
 * @param path - path relative to the API root, without a leading slash.
 * @param config - query parameters (GET/DELETE) or body fields (everything else).
 * @param signal - cancellation.
 * @returns the parsed JSON body of a successful answer.
 * @throws ZulipApiError for a refusal, a non-JSON answer or a missing body.
 */
export async function invoke<T = unknown>(
  request: ZulipRequest,
  method: string,
  path: string,
  config: ZulipRequestConfig = {},
  signal?: AbortSignal,
): Promise<T> {
  const headers = new Headers({
    authorization: authorization(request),
    'user-agent': request.userAgent,
  })
  const init: Http.RequestConfig = { method, headers }
  if (signal !== undefined) init.signal = signal
  if (method === 'GET' || method === 'DELETE' || method === 'HEAD') {
    if (config.params !== undefined) init.params = config.params
  } else if (config.data !== undefined) {
    if (config.data instanceof FormData) {
      init.data = config.data
    } else {
      init.data = encodeForm(config.data as Record<string, unknown>)
      headers.set('content-type', 'application/x-www-form-urlencoded')
    }
  }

  let response: Response
  try {
    response = await request.ctx.http(`${request.base}/${path}`, init)
  } catch (cause) {
    if (signal?.aborted === true) throw signal.reason
    if (isAbortError(cause)) throw cause
    throw new ZulipApiError(
      `zulip ${path} request failed: ${describeCause(cause)}`,
      { cause },
    )
  }
  const body = await jsonOf(response)
  const status = response.status
  const retryAfterMs = retryAfterOf(response, body)
  if (body === undefined) {
    throw new ZulipApiError(
      `zulip ${path} answered ${status} without a JSON body`,
      {
        status,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
    )
  }
  if (status >= 400 || stringField(body, 'result') === 'error') {
    const detail = describeBody(body)
    throw new ZulipApiError(
      `zulip ${path} answered ${status}${detail === '' ? '' : `: ${detail}`}`,
      {
        status,
        body,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
    )
  }
  return body as T
}

/**
 * Upload one file's bytes to `POST /user_uploads`.
 *
 * @param request - endpoints and credentials of the bot.
 * @param data - the file bytes.
 * @param name - file name the platform records.
 * @param mime - content type of the bytes.
 * @param signal - cancellation.
 * @returns the uploaded file's relative URI (`/user_uploads/…`).
 * @throws ZulipApiError for a refusal or an answer without `uri`.
 */
export async function uploadBytes(
  request: ZulipRequest,
  data: Uint8Array,
  name: string,
  mime: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  const form = new FormData()
  form.append(
    'file',
    new Blob([data], mime === undefined ? {} : { type: mime }),
    name,
  )
  let response: Response
  try {
    response = await request.ctx.http(`${request.base}/user_uploads`, {
      method: 'POST',
      headers: {
        authorization: authorization(request),
        'user-agent': request.userAgent,
      },
      data: form,
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (cause) {
    if (signal?.aborted === true) throw signal.reason
    if (isAbortError(cause)) throw cause
    throw new ZulipApiError(
      `zulip user_uploads request failed: ${describeCause(cause)}`,
      { cause },
    )
  }
  const body = await jsonOf(response)
  if (body === undefined) {
    throw new ZulipApiError(
      `zulip user_uploads answered ${response.status} without a JSON body`,
      {
        status: response.status,
      },
    )
  }
  if (response.status >= 400 || stringField(body, 'result') === 'error') {
    const detail = describeBody(body)
    throw new ZulipApiError(
      `zulip user_uploads answered ${response.status}${detail === '' ? '' : `: ${detail}`}`,
      { status: response.status, body },
    )
  }
  const uri = stringField(body, 'uri')
  if (uri === undefined) {
    throw new ZulipApiError('zulip user_uploads answered without a uri', {
      status: response.status,
      body,
    })
  }
  return uri
}

/**
 * Download one file from a temporary URL the platform issued.
 *
 * The URL is pre-signed and self-contained, so the bot's credentials are deliberately not sent with it: the bytes are
 * fetched from the same server but as an unauthenticated client.
 *
 * @param request - endpoints of the bot (only its context is used).
 * @param url - absolute temporary URL.
 * @param signal - cancellation.
 * @returns the server's answer, its body still unstreamed.
 */
export async function downloadTemporary(
  request: ZulipRequest,
  url: string,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await request.ctx.http(url, signal === undefined ? {} : { signal })
  } catch (cause) {
    if (signal?.aborted === true) throw signal.reason
    if (isAbortError(cause)) throw cause
    throw new ZulipApiError(
      `zulip temporary download failed: ${describeCause(cause)}`,
      { cause },
    )
  }
}
