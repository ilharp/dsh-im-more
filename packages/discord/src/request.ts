/**
 * Discord REST transport: `https://discord.com/api/v10` with the bot authorization header, JSON or multipart bodies,
 * and the shared error path.
 *
 * Every call the adapter makes — the typed routes of `types/internal.ts`, the multipart message sends, and the
 * interaction acknowledgement — goes through {@link invoke}, so authentication, rate-limit facts and cancellation are
 * read in one place.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { Dict } from '@deepseek-ai/cordis-plugin-im-core'
import { DiscordApiError, DiscordConfigError } from './errors.ts'

/** What every Discord REST call shares. */
export interface DiscordRequest {
  readonly ctx: Context
  /** Bot token, sent as `Authorization: Bot <token>`. */
  readonly token: string
  /** API base URL without a trailing slash (`https://discord.com/api/v10`). */
  readonly apiBaseUrl: string
  /** `User-Agent` of every call; Discord refuses some user agents with `40333`. */
  readonly userAgent: string
}

/**
 * Discord refuses requests that look like a generic HTTP client (`40333`), so the user agent names this adapter.
 * The version is the package version; it is a constant rather than a configuration field.
 */
const USER_AGENT = 'DiscordBot (https://github.com/ilharp/dsh-im-more, 0.1.1)'

/**
 * Normalize and validate the configured API base URL.
 *
 * @param apiBaseUrl - `config.apiBaseUrl`.
 * @returns the base URL without a trailing slash.
 * @throws DiscordConfigError when the value is not an http(s) URL.
 */
export function normalizeApiBaseUrl(apiBaseUrl: string): string {
  let url: URL
  try {
    url = new URL(apiBaseUrl)
  } catch (cause) {
    throw new DiscordConfigError(
      `discord: apiBaseUrl "${apiBaseUrl}" is not a valid URL`,
      { cause },
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new DiscordConfigError(
      `discord: apiBaseUrl must use http: or https:, got "${url.protocol}"`,
    )
  }
  return apiBaseUrl.replace(/\/+$/, '')
}

/**
 * Build the shared REST endpoints of one bot.
 * @param ctx - context whose isolated `http` service performs the calls.
 * @param token - bot token.
 * @param apiBaseUrl - normalized API base URL.
 * @returns the REST endpoints.
 */
export function createDiscordRequest(
  ctx: Context,
  token: string,
  apiBaseUrl: string,
): DiscordRequest {
  return { ctx, token, apiBaseUrl, userAgent: USER_AGENT }
}

/** One call's optional parts: query parameters of a `GET`/`DELETE`, a JSON/multipart body, and cancellation. */
export interface DiscordRequestConfig {
  /** Query-string parameters; `null`/`undefined` values are dropped. */
  params?: Dict
  /** JSON body, or a `FormData` the transport encodes as multipart. */
  data?: object | FormData
  signal?: AbortSignal
}

/**
 * Absolute URL of one API path, with its query parameters.
 * @param request - REST endpoints of the bot.
 * @param path - API path, starting with `/`.
 * @param params - query parameters; `null`/`undefined` values are dropped.
 * @returns the absolute URL.
 */
export function endpointUrl(
  request: DiscordRequest,
  path: string,
  params?: Dict,
): string {
  const url = new URL(`${request.apiBaseUrl}${path}`)
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null) continue
    url.searchParams.append(key, String(value))
  }
  return url.href
}

/** Read one response body as a typed `Response` instead of the transport's decoded shape. */
const rawResponse = (response: globalThis.Response): globalThis.Response =>
  response

/**
 * Fetch one signed CDN address without any Discord credential, for the `satori:` attachment route.
 *
 * @param request - REST endpoints of the bot (only its context is used).
 * @param url - the signed URL the attachment object reported.
 * @param signal - cancellation of the caller.
 * @returns the raw response, whatever its status.
 */
export async function fetchCdn(
  request: DiscordRequest,
  url: string,
  signal?: AbortSignal,
): Promise<globalThis.Response> {
  return await request.ctx.http.get(url, {
    validateStatus: () => true,
    responseType: rawResponse,
    ...(signal === undefined ? {} : { signal }),
  })
}

/**
 * Call one Discord REST endpoint through the shared envelope and error path.
 *
 * @param request - REST endpoints of the bot.
 * @param method - HTTP method (`GET`, `POST`, `PATCH`, `DELETE`, …).
 * @param path - API path, starting with `/`.
 * @param config - query parameters, body and cancellation.
 * @returns the parsed JSON body, or `undefined` for a `204` answer.
 * @throws DiscordApiError for every non-2xx answer and every transport failure.
 */
export async function invoke<T>(
  request: DiscordRequest,
  method: string,
  path: string,
  config: DiscordRequestConfig = {},
): Promise<T> {
  const url = endpointUrl(request, path, config.params)
  const headers: Dict = {
    authorization: `Bot ${request.token}`,
    'user-agent': request.userAgent,
  }
  let response: globalThis.Response
  try {
    response = await call(
      request,
      method,
      url,
      config.data,
      headers,
      config.signal,
    )
  } catch (cause) {
    if (isCancellation(cause, config.signal))
      throw cancellation(cause, config.signal)
    throw new DiscordApiError(`discord ${method} ${path} request failed`, {
      method,
      path,
      cause,
    })
  }
  let text: string
  try {
    text = await response.text()
  } catch (cause) {
    if (config.signal?.aborted === true)
      throw cancellation(cause, config.signal)
    throw new DiscordApiError(
      `discord ${method} ${path} answered ${response.status} with an unreadable body`,
      {
        method,
        path,
        status: response.status,
        cause,
      },
    )
  }
  if (config.signal?.aborted === true)
    throw cancellation(config.signal.reason, config.signal)
  const body = parseBody(text)
  if (response.status < 200 || response.status >= 300) {
    const failure = body as { code?: unknown; message?: unknown } | undefined
    const reported =
      typeof failure?.message === 'string' ? failure.message : undefined
    const retryAfterMs = retryAfterOf(response, failure)
    throw new DiscordApiError(
      `discord ${method} ${path} answered ${response.status}${reported === undefined ? '' : `: ${reported}`}`,
      {
        method,
        path,
        status: response.status,
        ...(typeof failure?.code === 'number' ? { code: failure.code } : {}),
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
    )
  }
  return body as T
}

/**
 * Perform one request and hand back the raw response.
 *
 * The transport's callable returns its decoded shape to a typed caller, so each method family goes through the typed
 * helpers with a `responseType` that passes the `Response` through unchanged.
 *
 * @param request - REST endpoints of the bot.
 * @param method - HTTP method.
 * @param url - absolute URL.
 * @param data - JSON body or multipart form.
 * @param headers - request headers.
 * @param signal - cancellation.
 * @returns the raw response.
 */
async function call(
  request: DiscordRequest,
  method: string,
  url: string,
  data: object | FormData | undefined,
  headers: Dict,
  signal: AbortSignal | undefined,
): Promise<globalThis.Response> {
  const http = request.ctx.http
  // Every status is ours to classify: 4xx answers carry the JSON `code` and `retry_after` the classifier needs.
  const config = {
    headers,
    validateStatus: () => true,
    responseType: rawResponse,
    ...(signal === undefined ? {} : { signal }),
  }
  switch (method.toUpperCase()) {
    case 'GET':
      return await http.get(url, config)
    case 'DELETE':
      return await http.delete(url, config)
    case 'POST':
      return await http.post(url, data, config)
    case 'PATCH':
      return await http.patch(url, data, config)
    case 'PUT':
      return await http.put(url, data, config)
    default:
      throw new DiscordConfigError(
        `discord: unsupported HTTP method "${method}"`,
      )
  }
}

/** Parse a response body as JSON; an empty body (`204`) and a non-JSON body are `undefined`. */
function parseBody(text: string): unknown {
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch (error) {
    // A body that is not JSON cannot be the answer of the API; callers treat `undefined` as an empty receipt.
    void error
    return undefined
  }
}

/** How long a rate-limited call has to wait, from the body's `retry_after` (seconds) or the `Retry-After` header. */
function retryAfterOf(
  response: globalThis.Response,
  body: unknown,
): number | undefined {
  const rateLimit = body as { retry_after?: unknown } | undefined
  if (typeof rateLimit?.retry_after === 'number')
    return rateLimit.retry_after * 1000
  const header = Number(response.headers.get('retry-after'))
  if (Number.isFinite(header) && header >= 0) return header * 1000
  return undefined
}

/**
 * Whether a failed request was cancelled rather than refused by the transport.
 * @param cause - the value the transport rejected with.
 * @param signal - the cancellation signal handed to the request.
 * @returns true when the caller cancelled the request.
 */
function isCancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): boolean {
  if (signal?.aborted === true) return true
  if (cause instanceof Error && cause.name === 'AbortError') return true
  return signal?.reason !== undefined && cause === signal.reason
}

/**
 * The value a cancelled request rejects with: the signal's reason, so the classifier recognises the cancellation
 * instead of a wrapped transport failure.
 *
 * @param cause - the value the transport rejected with.
 * @param signal - the cancellation signal handed to the request.
 * @returns the abort error to rethrow.
 */
function cancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): unknown {
  return signal?.aborted === true ? signal.reason : cause
}
