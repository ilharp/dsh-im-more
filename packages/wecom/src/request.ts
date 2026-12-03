import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { Config } from './config.ts'
import { isTokenFailure, isTokenFailureCode, WecomApiError } from './errors.ts'

/** Endpoints that mint a token themselves and therefore carry no `access_token`. */
const CREDENTIAL_PATHS: ReadonlySet<string> = new Set(['/cgi-bin/gettoken'])

/** How much of a non-JSON answer is kept in the error and the log; enough to recognise a gateway page. */
const BODY_PREFIX_BYTES = 512

/** One request body, query and cancellation. */
export interface WecomRequestConfig {
  /** A JSON body, or the multipart form of the media upload. */
  data?: object | FormData
  params?: Record<string, string | number | undefined>
  signal?: AbortSignal | undefined
}

/** What one call needs from the adapter. */
export interface WecomRequestEndpoint {
  readonly ctx: Context
  readonly config: Config
  readonly tokens: {
    get(): Promise<string>
    invalidate(): void
  }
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

/**
 * The absolute URL of one endpoint.
 *
 * @param config - the adapter configuration holding the API root.
 * @param path - endpoint path under the root, e.g. `/cgi-bin/message/send`.
 * @returns the absolute request URL.
 */
export function endpointOf(config: Config, path: string): string {
  return `${config.apiBaseUrl.replace(/\/+$/, '')}${path}`
}

/** The request URL with the token and the query parameters applied. */
function urlOf(
  endpoint: WecomRequestEndpoint,
  path: string,
  params: Record<string, string | number | undefined> | undefined,
  token: string | undefined,
): URL {
  const url = new URL(endpointOf(endpoint.config, path))
  if (token !== undefined) url.searchParams.set('access_token', token)
  for (const [name, value] of Object.entries(params ?? {})) {
    if (value !== undefined) url.searchParams.set(name, String(value))
  }
  return url
}

/**
 * The access token of one request, or undefined for the endpoint that mints it.
 *
 * @param endpoint - the adapter whose token cache the call uses.
 * @param path - endpoint path.
 * @returns the token to carry, if the endpoint needs one.
 */
async function authorization(
  endpoint: WecomRequestEndpoint,
  path: string,
): Promise<string | undefined> {
  if (CREDENTIAL_PATHS.has(path)) return undefined
  return await endpoint.tokens.get()
}

/** Read one answer body as text, turning a cancelled read into a cancellation. */
async function readText(
  response: Response,
  path: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  try {
    return await response.text()
  } catch (cause) {
    // Reading the body fails when the caller cancelled mid-answer; that is still a cancellation.
    if (isCancellation(cause, signal)) throw cancellation(cause, signal)
    throw new WecomApiError(
      `wecom: ${path} answered ${response.status} but its body could not be read`,
      { status: response.status, cause },
    )
  }
}

/** Send one request and unwrap its `{ errcode, errmsg }` envelope. */
async function send<T>(
  endpoint: WecomRequestEndpoint,
  method: string,
  path: string,
  config: WecomRequestConfig,
  token: string | undefined,
): Promise<T> {
  let response: Response
  try {
    response = await endpoint.ctx.http(
      urlOf(endpoint, path, config.params, token),
      {
        method,
        ...(config.data === undefined ? {} : { data: config.data }),
        ...(config.signal === undefined ? {} : { signal: config.signal }),
      },
    )
  } catch (cause) {
    if (isCancellation(cause, config.signal)) {
      throw cancellation(cause, config.signal)
    }
    throw new WecomApiError(
      `wecom: ${method} ${path} request failed: ${messageOf(cause)}`,
      { cause },
    )
  }

  const text = await readText(response, path, config.signal)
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
  const errcode =
    record?.errcode === undefined ? undefined : Number(record.errcode)
  const errmsg = typeof record?.errmsg === 'string' ? record.errmsg : undefined
  const suffix =
    (errcode === undefined ? '' : ` (${errcode})`) +
    (errmsg === undefined ? '' : `: ${errmsg}`)
  const detail = {
    status: response.status,
    ...(text === '' ? {} : { bodyText: text.slice(0, BODY_PREFIX_BYTES) }),
    ...(errmsg === undefined ? {} : { errmsg }),
  }
  if (response.status < 200 || response.status >= 300 || nonJson) {
    throw new WecomApiError(
      `wecom: ${method} ${path} answered ${response.status}${suffix}`,
      { ...detail, nonJson },
    )
  }
  if (errcode !== undefined && errcode !== 0) {
    // A business refusal arrives as HTTP 200; reading that as a success would lose the refusal.
    throw new WecomApiError(
      `wecom: ${method} ${path} answered ${response.status}${suffix}`,
      { ...detail, errcode },
    )
  }
  return body as T
}

/**
 * Call one WeCom endpoint.
 *
 * A call refused for its `access_token` re-mints the token and is retried once; every other failure is thrown as the
 * `WecomApiError` `classify` maps. A cancelled call rejects with the cancellation itself.
 *
 * @param endpoint - the adapter whose configuration and token cache the call uses.
 * @param method - HTTP method.
 * @param path - endpoint path under the API root.
 * @param config - body, query parameters and cancellation of the call.
 * @returns the unwrapped JSON answer.
 * @throws WecomApiError when the platform refused the call or did not answer with JSON.
 */
export async function invoke<T>(
  endpoint: WecomRequestEndpoint,
  method: string,
  path: string,
  config: WecomRequestConfig = {},
): Promise<T> {
  const token = await authorization(endpoint, path)
  try {
    return await send<T>(endpoint, method, path, config, token)
  } catch (error) {
    // The platform documents that a token may be invalidated early, so a refused call is retried once with a fresh one.
    if (!isTokenFailure(error) || token === undefined) throw error
    endpoint.tokens.invalidate()
    return await send<T>(
      endpoint,
      method,
      path,
      config,
      await authorization(endpoint, path),
    )
  }
}

/** One download attempt with one token. */
async function attempt(
  endpoint: WecomRequestEndpoint,
  path: string,
  params: Record<string, string | number | undefined>,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const token = await endpoint.tokens.get()
  try {
    return await endpoint.ctx.http(urlOf(endpoint, path, params, token), {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (cause) {
    if (isCancellation(cause, signal)) throw cancellation(cause, signal)
    throw new WecomApiError(
      `wecom: GET ${path} request failed: ${messageOf(cause)}`,
      { cause },
    )
  }
}

/**
 * Whether a download answer is the platform's token refusal rather than bytes.
 *
 * `media/get` answers the bytes on success and an `{ errcode }` JSON envelope on a refusal, still with HTTP 200, so the
 * token races the same invalidation a JSON call does.
 */
async function isTokenRefusal(response: Response): Promise<boolean> {
  const type = response.headers.get('content-type') ?? ''
  if (!type.includes('application/json')) return false
  try {
    const body = asRecord(await response.clone().json())
    const errcode =
      body?.errcode === undefined ? undefined : Number(body.errcode)
    return isTokenFailureCode(errcode)
  } catch {
    // An unreadable answer is not a token refusal; the caller maps it as a failed download.
    return false
  }
}

/**
 * Download the bytes of one inbound media object.
 *
 * `media/get` answers the bytes themselves on success and a JSON `{ errcode }` envelope on failure, so the answer is
 * returned as it arrived and mapped by the caller. A refusal for the `access_token` re-mints it and retries once. A
 * cancelled download rejects with the cancellation itself.
 *
 * @param endpoint - the adapter whose credentials the download uses.
 * @param path - endpoint path under the API root.
 * @param params - query parameters of the download.
 * @param signal - cancellation.
 * @returns the answer, status and headers included.
 */
export async function download(
  endpoint: WecomRequestEndpoint,
  path: string,
  params: Record<string, string | number | undefined>,
  signal?: AbortSignal,
): Promise<Response> {
  const response = await attempt(endpoint, path, params, signal)
  if (!(await isTokenRefusal(response))) return response
  endpoint.tokens.invalidate()
  return await attempt(endpoint, path, params, signal)
}
