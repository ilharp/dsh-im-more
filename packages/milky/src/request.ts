/**
 * Milky wire transport: `POST <origin>/api/<name>` with the protocol's JSON envelope and a bearer token.
 *
 * The HTTP and WebSocket addresses are derived from the `origin` of `endpoint` only: the protocol endpoint serves
 * `/api` and `/event` next to each other at its root, so a path, query or hash of the configured URL is ignored (the
 * same rule the upstream adapter applies).
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import { MilkyApiError, MilkyConfigError } from './errors.ts'

/** What every API call and the event socket share. */
export interface MilkyRequest {
  readonly ctx: Context
  /** `access_token` of the protocol endpoint; an empty string sends no `Authorization` header. */
  readonly token: string
  /** Scheme, host and port of `endpoint`; the protocol endpoint's root. */
  readonly origin: string
}

/** The protocol answer envelope every API call is expected to return. */
interface MilkyEnvelope {
  status?: unknown
  retcode?: unknown
  data?: unknown
  message?: unknown
}

/**
 * Normalize the configured endpoint: drop trailing slashes, keep everything else for {@link milkyOrigin} to judge.
 * @param endpoint - `config.endpoint` as given.
 * @returns the endpoint without a trailing slash.
 */
export function normalizeEndpoint(endpoint: string): string {
  return endpoint.replace(/\/+$/, '')
}

/**
 * Origin (scheme + host + port) of the protocol endpoint.
 * @param endpoint - normalized endpoint.
 * @returns the origin both the API and the event socket are built from.
 * @throws MilkyConfigError when the endpoint is not a URL or does not use `http:` / `https:`.
 */
export function milkyOrigin(endpoint: string): string {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch (cause) {
    throw new MilkyConfigError(
      `milky: endpoint "${endpoint}" is not a valid URL`,
      { cause },
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MilkyConfigError(
      `milky: endpoint must use http: or https:, got "${url.protocol}"`,
    )
  }
  return url.origin
}

/**
 * Build the shared request endpoints of one bot.
 * @param ctx - context whose isolated `http` service performs the calls.
 * @param token - configured access token.
 * @param origin - origin of the protocol endpoint.
 * @returns the request endpoints.
 */
export function createMilkyRequest(
  ctx: Context,
  token: string,
  origin: string,
): MilkyRequest {
  return { ctx, token, origin }
}

/**
 * Event socket address of one request endpoint.
 * @param request - request endpoints of the bot.
 * @returns `ws(s)://<origin>/event`.
 */
export function eventUrl(request: MilkyRequest): string {
  const url = new URL(request.origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = '/event'
  return url.href
}

/**
 * Call one Milky API method through the shared envelope and error path.
 *
 * @param request - request endpoints of the bot.
 * @param api - API name (`send_group_message`).
 * @param payload - JSON request body; `{}` for the parameterless APIs.
 * @param signal - cancellation of the caller.
 * @returns the `data` field of a `status: 'ok'` answer.
 * @throws MilkyApiError for every non-ok answer, including an unparsable one.
 */
export async function invoke<T>(
  request: MilkyRequest,
  api: string,
  payload: object = {},
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (request.token !== '') headers.authorization = `Bearer ${request.token}`
  let response: Response
  try {
    response = (await request.ctx.http(`${request.origin}/api/${api}`, {
      method: 'POST',
      data: payload,
      headers,
      ...(signal === undefined ? {} : { signal }),
    })) as unknown as Response
  } catch (cause) {
    if (isCancellation(cause, signal)) throw cancellation(cause, signal)
    throw new MilkyApiError(`milky ${api} request failed`, { api, cause })
  }
  let text: string
  try {
    text = await response.text()
  } catch (cause) {
    if (signal?.aborted === true) throw cancellation(cause, signal)
    throw new MilkyApiError(
      `milky ${api} answered ${response.status} with an unreadable body`,
      {
        api,
        httpStatus: response.status,
        cause,
      },
    )
  }
  if (signal?.aborted === true) throw cancellation(signal.reason, signal)
  const envelope = parseEnvelope(text)
  const reported =
    typeof envelope?.message === 'string' ? envelope.message : undefined
  const retcode =
    typeof envelope?.retcode === 'number' ? envelope.retcode : undefined
  if (response.status < 200 || response.status >= 300) {
    throw new MilkyApiError(
      `milky ${api} answered ${response.status}${reported === undefined ? '' : `: ${reported}`}`,
      {
        api,
        httpStatus: response.status,
        ...(envelope?.status === 'failed' || envelope?.status === 'ok'
          ? { status: envelope.status }
          : {}),
        ...(retcode === undefined ? {} : { retcode }),
      },
    )
  }
  if (envelope === undefined) {
    throw new MilkyApiError(
      `milky ${api} answered ${response.status} without a JSON envelope`,
      {
        api,
        httpStatus: response.status,
      },
    )
  }
  if (envelope.status === 'failed') {
    throw new MilkyApiError(
      `milky ${api} failed${retcode === undefined ? '' : ` with retcode ${retcode}`}${reported === undefined ? '' : `: ${reported}`}`,
      {
        api,
        httpStatus: response.status,
        status: 'failed',
        ...(retcode === undefined ? {} : { retcode }),
      },
    )
  }
  if (envelope.status !== 'ok') {
    throw new MilkyApiError(
      `milky ${api} answered ${response.status} without an envelope status`,
      {
        api,
        httpStatus: response.status,
      },
    )
  }
  return envelope.data as T
}

/** Parse a response body as an envelope object; anything else is `undefined`. */
function parseEnvelope(text: string): MilkyEnvelope | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    // A body that is not JSON is reported as a malformed answer by the caller; the parse failure itself carries nothing.
    void error
    return
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  return value as MilkyEnvelope
}

/**
 * Whether a failed request was cancelled rather than refused by the transport.
 * @param cause - the value `ctx.http` rejected with.
 * @param signal - the cancellation signal handed to the request.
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
  )
    return true
  return signal?.reason !== undefined && cause === signal.reason
}

/**
 * The value a cancelled request rejects with: the signal's reason, so the classifier recognises the cancellation
 * instead of a wrapped transport failure.
 * @param cause - the value `ctx.http` rejected with.
 * @param signal - the cancellation signal handed to the request.
 * @returns the abort error to rethrow.
 */
function cancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): unknown {
  return signal?.aborted === true ? signal.reason : cause
}
