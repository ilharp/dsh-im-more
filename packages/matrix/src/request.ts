/**
 * Matrix Client-Server transport: one HTTP path for every endpoint the adapter calls, the standard error envelope
 * (`errcode` / `error`), rate-limit fields, upload bytes and authenticated media download.
 *
 * `Internal` (the migrated upstream client) keeps its upstream method bodies and calls this class through
 * `bot.http`; the adapter's own send/media paths call it directly, so both cannot diverge on base URL or auth.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import { MatrixApiError } from './errors.ts'

/** Optional inputs of one Matrix request. */
export interface MatrixRequestOptions {
  /** Query parameters appended to the path. */
  params?: Record<string, string | number | boolean>
  /** Extra headers (an upload's `content-type`). */
  headers?: Record<string, string>
  signal?: AbortSignal
}

/** The standard Matrix error envelope. */
interface MatrixErrorEnvelope {
  errcode?: unknown
  error?: unknown
  retry_after_ms?: unknown
}

/** Delay asked for by a `Retry-After` response header (seconds or HTTP-date). */
function retryAfterHeader(response: Response): number | undefined {
  const header = response.headers.get('retry-after')
  if (header === null) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000
  const date = Date.parse(header)
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now())
  return undefined
}

/** The retry delay of one failed answer: the body field first, then the standard header. */
function retryAfterOf(
  body: MatrixErrorEnvelope | undefined,
  response: Response,
): number | undefined {
  const bodyDelay = body?.retry_after_ms
  if (
    typeof bodyDelay === 'number' &&
    Number.isFinite(bodyDelay) &&
    bodyDelay >= 0
  )
    return bodyDelay
  return retryAfterHeader(response)
}

/** Whether a caught value is an abort error, including the `DOMException` a signal produces. */
function isAbortError(value: unknown): boolean {
  return (
    (value instanceof Error || value instanceof DOMException) &&
    value.name === 'AbortError'
  )
}

/** The abort reason carried by a failure, unwrapping a transport error's `cause` chain. */
function abortReasonOf(error: unknown): unknown {
  if (isAbortError(error)) return error
  if (typeof error === 'object' && error !== null && 'cause' in error) {
    return abortReasonOf((error as { cause?: unknown }).cause)
  }
  return undefined
}

/** A message for a failed call, naming status and the server's own error text when it sent one. */
function failureMessage(
  method: string,
  path: string,
  status: number,
  body: MatrixErrorEnvelope | undefined,
): string {
  const code = typeof body?.errcode === 'string' ? body.errcode : undefined
  const detail = typeof body?.error === 'string' ? body.error : undefined
  const suffix =
    code === undefined && detail === undefined
      ? ''
      : `: ${[code, detail].filter((part): part is string => part !== undefined).join(' ')}`
  return `matrix ${method} ${path} answered ${status}${suffix}`
}

/**
 * The Client-Server client of one bot.
 *
 * Requests are relative to the homeserver root with `/_matrix` already appended. The access token is set after
 * `register`/`login`; `register`/`login` themselves go through `ctx.http` with the application service token.
 */
export class MatrixClient {
  /** The user access token every Client-Server call carries; empty until `connect` logged in. */
  token: string | undefined

  /** @param ctx - context whose `http` service performs requests. @param endpoint - homeserver root plus `/_matrix`. */
  constructor(
    readonly ctx: Context,
    readonly endpoint: string,
  ) {}

  /** Set the user access token minted by `m.login.application_service`. */
  setToken(token: string): void {
    this.token = token
  }

  /** The absolute URL of one endpoint path. */
  url(path: string): string {
    return `${this.endpoint}${path.startsWith('/') ? path : `/${path}`}`
  }

  /**
   * Call one GET endpoint.
   * @param path - endpoint below the Matrix root.
   * @param options - query parameters, headers and cancellation.
   * @returns the parsed JSON answer.
   */
  async get<T = any>(
    path: string,
    options: MatrixRequestOptions = {},
  ): Promise<T> {
    return await this.decode<T>(
      await this.send('GET', path, undefined, options),
      'GET',
      path,
    )
  }

  /**
   * Call one PUT endpoint.
   * @param path - endpoint below the Matrix root.
   * @param data - JSON body (`t.rn` events, profile writes).
   * @param options - query parameters, headers and cancellation.
   * @returns the parsed JSON answer.
   */
  async put<T = any>(
    path: string,
    data?: unknown,
    options: MatrixRequestOptions = {},
  ): Promise<T> {
    return await this.decode<T>(
      await this.send('PUT', path, data, options),
      'PUT',
      path,
    )
  }

  /**
   * Call one POST endpoint.
   * @param path - endpoint below the Matrix root.
   * @param data - JSON body or raw bytes (upload).
   * @param options - query parameters, headers and cancellation.
   * @returns the parsed JSON answer.
   */
  async post<T = any>(
    path: string,
    data?: unknown,
    options: MatrixRequestOptions = {},
  ): Promise<T> {
    return await this.decode<T>(
      await this.send('POST', path, data, options),
      'POST',
      path,
    )
  }

  /**
   * Upload bytes to the media repository.
   * @param name - file name sent as the `filename` query parameter.
   * @param data - the bytes.
   * @param mimetype - `content-type` of the bytes, when known.
   * @param signal - cancellation.
   * @returns the upload answer (`content_uri` on success).
   */
  async upload(
    name: string,
    data: Uint8Array,
    mimetype: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ content_uri?: string }> {
    return await this.post<{ content_uri?: string }>(
      `/media/v3/upload?filename=${encodeURIComponent(name)}`,
      data,
      {
        ...(mimetype === undefined
          ? {}
          : { headers: { 'content-type': mimetype } }),
        ...(signal === undefined ? {} : { signal }),
      },
    )
  }

  /**
   * Download one media item through the authenticated endpoint (v1.11's recommended path).
   * @param serverName - the server name of the `mxc://` URI.
   * @param mediaId - the media id of the `mxc://` URI.
   * @param fileName - optional file name path segment.
   * @param signal - cancellation.
   * @returns the platform's answer, body included.
   */
  async download(
    serverName: string,
    mediaId: string,
    fileName?: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const suffix = fileName === undefined ? '' : `/${fileName}`
    return await this.send(
      'GET',
      `/client/v1/media/download/${serverName}/${mediaId}${suffix}`,
      undefined,
      signal === undefined ? {} : { signal },
    )
  }

  /** Perform one request and return the raw answer; transport failures become `MatrixApiError`s. */
  private async send(
    method: string,
    path: string,
    data: unknown,
    options: MatrixRequestOptions,
  ): Promise<Response> {
    const headers: Record<string, string> = { ...options.headers }
    if (this.token !== undefined) headers.authorization = `Bearer ${this.token}`
    let response: Response
    try {
      response = await this.ctx.http(this.url(path), {
        method,
        ...(data === undefined ? {} : { data }),
        ...(options.params === undefined ? {} : { params: options.params }),
        headers,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    } catch (cause) {
      if (options.signal?.aborted === true) throw options.signal.reason
      const abort = abortReasonOf(cause)
      if (abort !== undefined) throw abort
      throw new MatrixApiError(`matrix ${method} ${path} request failed`, {
        method,
        path,
        cause,
      })
    }
    if (options.signal?.aborted === true) throw options.signal.reason
    return response
  }

  /** Decode one answer: JSON object on success, `MatrixApiError` for every refusal. */
  private async decode<T>(
    response: Response,
    method: string,
    path: string,
  ): Promise<T> {
    const status = response.status
    let text: string
    try {
      text = await response.text()
    } catch (cause) {
      throw new MatrixApiError('matrix answered without a readable body', {
        status,
        cause,
      })
    }
    let parsed: unknown
    if (text !== '') {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = undefined
      }
    }
    const body =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as MatrixErrorEnvelope)
        : undefined
    if (status >= 400) {
      const retryAfterMs = retryAfterOf(body, response)
      throw new MatrixApiError(failureMessage(method, path, status, body), {
        status,
        ...(typeof body?.errcode === 'string' ? { errcode: body.errcode } : {}),
        ...(typeof body?.error === 'string' ? { error: body.error } : {}),
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      })
    }
    if (parsed === undefined) {
      throw new MatrixApiError(
        `matrix answered ${status} without a JSON body`,
        { status },
      )
    }
    return parsed as T
  }
}
