/**
 * KOOK API transport: one request path for every v3 endpoint, the `{ code, message, data }` envelope and its error
 * classification input, and the rate-limit headers.
 *
 * The typed method surface lives on `Internal` (`types.ts`); this module owns the wire mechanics so the migrated
 * client and the adapter's own calls cannot diverge.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import { KookApiError } from './errors.ts'

/** Endpoints and credentials shared by every KOOK API request of one bot. */
export interface KookRequest {
  readonly ctx: Context
  /** API root without a trailing slash. */
  readonly baseUrl: string
  /** Bot token, sent as `Authorization: Bot <token>`. */
  readonly token: string
}

/** The KOOK response envelope: `code === 0` means the call succeeded and `data` carries its answer. */
export interface KookEnvelope<T = unknown> {
  code?: number
  message?: string
  data?: T
}

/**
 * Build the request endpoints for one bot.
 * @param ctx - context whose `http` service performs requests.
 * @param apiBaseUrl - API root (`https://www.kookapp.cn/api/v3`).
 * @param token - bot token.
 * @returns the shared request endpoints.
 */
export function createKookRequest(
  ctx: Context,
  apiBaseUrl: string,
  token: string,
): KookRequest {
  return { ctx, baseUrl: apiBaseUrl.replace(/\/+$/, ''), token }
}

/** Whether a caught value is the abort error of a cancelled request. */
function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

/**
 * Deliver the cancellation of a request: the signal's reason when it aborted, else the error `ctx.http` produced.
 * @param cause - the value `ctx.http` rejected with.
 * @param signal - the cancellation signal handed to the request.
 * @returns the error to rethrow.
 */
function cancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): unknown {
  return signal?.aborted === true ? signal.reason : cause
}

/** Whether a failed request was cancelled, by its signal or by the error the transport produced. */
function isCancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): boolean {
  if (signal?.aborted === true) return true
  if (isAbortError(cause)) return true
  return signal?.reason !== undefined && cause === signal.reason
}

/**
 * Delay a rate-limited answer asked for, in milliseconds.
 *
 * KOOK documents `X-Rate-Limit-Reset` (seconds) and says nothing about `Retry-After`; both are read, the standard
 * header first, because an undocumented one is only useful while it is present.
 *
 * @param response - the answer.
 * @returns the delay in milliseconds, or undefined when neither header is present or readable.
 */
export function retryAfterOf(response: Response): number | undefined {
  const standard = response.headers.get('retry-after')
  if (standard !== null) {
    const seconds = Number(standard)
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000
  }
  const reset = response.headers.get('x-rate-limit-reset')
  if (reset !== null) {
    const seconds = Number(reset)
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000
  }
  return undefined
}

/** Read a JSON answer; an unreadable body is reported as absence rather than a parse error. */
async function jsonOf(response: Response): Promise<KookEnvelope | undefined> {
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    // The answer carried no JSON (a proxy error page, a compressed body): the caller reports the status instead.
    error
    return undefined
  }
  if (typeof body !== 'object' || body === null) return undefined
  return body
}

/** The URL of one request. */
function urlOf(request: KookRequest, path: string): string {
  return `${request.baseUrl}${path.startsWith('/') ? path : `/${path}`}`
}

/**
 * Call one KOOK API endpoint and return its envelope's `data`.
 *
 * @param request - endpoints for this bot.
 * @param method - HTTP method (`GET`, `POST`, `DELETE`).
 * @param path - endpoint below the API root (`/message/create`).
 * @param payload - query parameters of `GET`/`DELETE`, else the request body (JSON or a multipart form).
 * @param signal - cancellation.
 * @returns the endpoint's `data` field.
 * @throws KookApiError for a transport failure, a non-2xx answer or a non-zero business code.
 */
export async function invoke<T = unknown>(
  request: KookRequest,
  method: string,
  path: string,
  payload?: object,
  signal?: AbortSignal,
): Promise<T> {
  const config: {
    method: string
    headers: Record<string, string>
    params?: object
    data?: object
    signal?: AbortSignal
  } = {
    method,
    headers: { authorization: `Bot ${request.token}` },
  }
  if (method === 'GET' || method === 'DELETE') config.params = payload ?? {}
  else config.data = payload ?? {}
  if (signal !== undefined) config.signal = signal

  let response: Response
  try {
    response = await request.ctx.http(urlOf(request, path), config)
  } catch (cause) {
    if (isCancellation(cause, signal)) throw cancellation(cause, signal)
    throw new KookApiError(`kook ${method} ${path} request failed`, { cause })
  }

  const status = response.status
  const retryAfterMs = retryAfterOf(response)
  const body = await jsonOf(response)
  if (body === undefined) {
    // Reading the body fails when the answer is cut short by cancellation; that is still a cancellation.
    if (signal?.aborted === true) throw signal.reason
    throw new KookApiError(
      `kook ${method} ${path} answered ${status} without a JSON envelope`,
      { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
    )
  }
  if (status === 429) {
    throw new KookApiError(`kook ${method} ${path} was rate limited`, {
      status,
      ...(typeof body.code === 'number' ? { code: body.code } : {}),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    })
  }
  if (body.code !== 0) {
    throw new KookApiError(
      `kook ${method} ${path} failed: ${body.message ?? 'the answer carries no success code'}`,
      {
        status,
        ...(typeof body.code === 'number' ? { code: body.code } : {}),
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
    )
  }
  if (status >= 400) {
    throw new KookApiError(
      `kook ${method} ${path} answered ${status} with a success envelope`,
      {
        status,
        code: body.code,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
    )
  }
  return body.data as T
}
