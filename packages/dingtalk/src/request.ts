/**
 * The two-root transport every DingTalk REST call shares: URL and version resolution, access-token authentication,
 * envelope unwrapping, and the failure an `errors.ts` verdict classifies.
 *
 * The typed method surface lives on `Internal`; the generated route table calls {@link invoke}, so the migrated layer
 * and the hand-written calls (the Stream registration, the media upload) cannot diverge in authentication or failure
 * handling.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { Config } from './config.ts'
import { DingtalkApiError, isAuthFailure } from './errors.ts'

/** One request body: JSON-shaped data or a multipart form. */
export type DingtalkRequestBody = object | FormData

/**
 * Which of the two roots a request uses.
 *
 * `api` is the `/v1.0/*` OpenAPI (`api.dingtalk.com`): the access token travels in `x-acs-dingtalk-access-token`.
 * `oapi` is the legacy `oapi.dingtalk.com` surface, which takes `access_token` (and the endpoint's own `method`) as
 * query parameters.
 */
export type DingtalkBase = 'api' | 'oapi'

/** One request, as the generated route table describes it. */
export interface DingtalkRequestConfig {
  data?: DingtalkRequestBody
  params?: Record<string, unknown> | undefined
  signal?: AbortSignal | undefined
}

/** What one call needs from the adapter. */
export interface DingtalkRequestEndpoint {
  readonly ctx: Context
  readonly config: Config
  readonly tokens: {
    get(): Promise<string>
    invalidate(): void
    readonly minting: boolean
  }
}

/**
 * Endpoints that authenticate with the application credentials in their own body, because they mint the token every
 * other `/v1.0/*` call carries. The generated route table keys them without the version segment.
 */
const CREDENTIAL_PATHS: ReadonlySet<string> = new Set(['/oauth2/accessToken'])

/** How much of a non-JSON body is kept in the error and the log; enough to recognise a gateway page. */
const BODY_PREFIX_BYTES = 512

/** One JSON object, when the value is a plain object. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The full request URL of one endpoint.
 *
 * The generated route table keys paths without the version segment (`/robot/groupMessages/send`), while the
 * hand-written calls name the version root themselves (`/v1.0/gateway/connections/open`); both resolve here.
 *
 * @param config - the adapter configuration holding both roots.
 * @param base - which root the path belongs to.
 * @param path - endpoint path.
 * @returns the absolute request URL.
 */
export function endpointOf(
  config: Config,
  base: DingtalkBase,
  path: string,
): string {
  if (base === 'oapi') return `${config.oapiBaseUrl.replace(/\/+$/, '')}${path}`
  const root = config.apiBaseUrl.replace(/\/+$/, '')
  return `${root}${path.startsWith('/v1.0/') ? path : `/v1.0${path}`}`
}

/**
 * Whether a failed `ctx.http` call was the caller's cancellation rather than a transport failure.
 * @param cause - the value `ctx.http` rejected with.
 * @param signal - the call's signal.
 * @returns true when the caller cancelled the request.
 */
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

/**
 * The access token of one request, or undefined for the endpoints that mint it.
 * @param bot - the adapter whose token cache the call uses.
 * @param base - which root the request uses.
 * @param path - the endpoint path.
 * @returns the token to carry, if the endpoint needs one.
 */
async function authorization(
  bot: DingtalkRequestEndpoint,
  base: DingtalkBase,
  path: string,
): Promise<string | undefined> {
  if (base === 'api') {
    // The version root may or may not be part of the path the caller handed over.
    const endpoint = path.startsWith('/v1.0/')
      ? path.slice('/v1.0'.length)
      : path
    if (CREDENTIAL_PATHS.has(endpoint)) return undefined
    // The request that mints the token must not wait for the token it is minting.
    if (bot.tokens.minting) return undefined
  }
  return await bot.tokens.get()
}

/** Send one request and unwrap its answer. */
async function send<T>(
  bot: DingtalkRequestEndpoint,
  base: DingtalkBase,
  method: string,
  path: string,
  config: DingtalkRequestConfig,
  token: string | undefined,
): Promise<T> {
  const url = endpointOf(bot.config, base, path)
  const params: Record<string, unknown> = { ...config.params }
  if (token !== undefined && base === 'oapi') params.access_token = token
  const headers: Record<string, string> = {}
  if (token !== undefined && base === 'api') {
    headers['x-acs-dingtalk-access-token'] = token
  }
  let response: Response
  try {
    response = await bot.ctx.http(url, {
      method,
      ...(config.data === undefined ? {} : { data: config.data }),
      ...(Object.keys(params).length === 0 ? {} : { params }),
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      ...(config.signal === undefined ? {} : { signal: config.signal }),
    })
  } catch (cause) {
    if (isCancellation(cause, config.signal)) {
      throw cancellation(cause, config.signal)
    }
    throw new DingtalkApiError(
      `dingtalk: ${method} ${path} request failed: ${messageOf(cause)}`,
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
    throw new DingtalkApiError(
      `dingtalk: ${method} ${path} answered ${response.status} but its body could not be read`,
      { status: response.status, cause },
    )
  }
  let body: unknown
  try {
    body = text === '' ? undefined : JSON.parse(text)
  } catch (error) {
    // The IP-dimension rate limiter answers an HTML page, not JSON; a gateway error page looks the same.
    throw new DingtalkApiError(
      `dingtalk: ${method} ${path} answered ${response.status} without JSON: ${text.slice(0, BODY_PREFIX_BYTES)}`,
      {
        status: response.status,
        nonJson: true,
        bodyText: text.slice(0, BODY_PREFIX_BYTES),
        cause: error,
      },
    )
  }

  const record = asRecord(body)
  const code = record?.code ?? record?.errcode
  const message = record?.message ?? record?.errmsg
  const details = {
    status: response.status,
    ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
    ...(typeof record?.requestid === 'string'
      ? { requestid: record.requestid }
      : {}),
    ...(text === '' ? {} : { bodyText: text.slice(0, BODY_PREFIX_BYTES) }),
  }
  const suffix =
    (code === undefined ? '' : ` (${String(code)})`) +
    (typeof message === 'string' ? `: ${message}` : '')
  if (response.status < 200 || response.status >= 300) {
    throw new DingtalkApiError(
      `dingtalk: ${method} ${path} answered ${response.status}${suffix}`,
      details,
    )
  }
  if (code !== undefined && code !== 0) {
    // The legacy `oapi` endpoints answer HTTP 200 with an `errcode`; reading that as a success would lose the refusal.
    throw new DingtalkApiError(
      `dingtalk: ${method} ${path} answered ${response.status}${suffix}`,
      details,
    )
  }
  return body as T
}

/**
 * Call one DingTalk endpoint.
 *
 * A call refused for its access token re-mints the token and is retried once; every other failure is thrown as the
 * `DingtalkApiError` `classify` maps. A cancelled call rejects with the cancellation itself.
 *
 * @param bot - the adapter whose configuration and token cache the call uses.
 * @param base - which root (`/v1.0` OpenAPI or the legacy `oapi`) the path belongs to.
 * @param method - HTTP method.
 * @param path - endpoint path, with or without the `/v1.0` segment.
 * @param config - body, query parameters and cancellation of the call.
 * @returns the unwrapped JSON answer.
 */
export async function invoke<T>(
  bot: DingtalkRequestEndpoint,
  base: DingtalkBase,
  method: string,
  path: string,
  config: DingtalkRequestConfig = {},
): Promise<T> {
  const token = await authorization(bot, base, path)
  try {
    return await send<T>(bot, base, method, path, config, token)
  } catch (error) {
    if (!isAuthFailure(error) || token === undefined) throw error
    bot.tokens.invalidate()
    const fresh = await authorization(bot, base, path)
    return await send<T>(bot, base, method, path, config, fresh)
  }
}
