/**
 * The transport every WhatsApp Cloud API call shares: API root, bearer authentication, Graph error decoding, JSON
 * unwrapping, and the byte download of an inbound media.
 *
 * `Internal` (the migrated platform API map) and the hand-written calls (identity, media address, upload, download) go
 * through the same class, so they cannot diverge in authentication or failure handling.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import type { Config } from './config.ts'
import { WhatsappApiError } from './errors.ts'

/** How much of a body that carried no Graph error is kept in the error and the log; enough to recognise a gateway page. */
const BODY_PREFIX_BYTES = 512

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
  )
    return true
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

/** The `error` member of a Graph answer, when the answer carries one. */
function errorEnvelopeOf(body: unknown): Record<string, unknown> | undefined {
  return asRecord(asRecord(body)?.error)
}

/**
 * One numeric member of a Graph error envelope; the platform sends a number, an older reply a numeric string.
 * @param value - the member to read.
 * @returns the number, or undefined when the member is absent or not numeric.
 */
function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (
    typeof value === 'string' &&
    value !== '' &&
    Number.isFinite(Number(value))
  )
    return Number(value)
  return undefined
}

/**
 * The Graph API client of one configured phone number.
 *
 * Every call carries `Authorization: Bearer <systemToken>`; a refusal raises {@link WhatsappApiError} carrying the
 * HTTP status and the Graph error `code`, which {@link classifyWhatsappError} maps onto the core taxonomy.
 */
export class WhatsAppRequest {
  /** API root without its trailing slashes (`apiBaseUrl`, or a Graph version pinned into it). */
  readonly baseUrl: string

  constructor(
    readonly ctx: Context,
    readonly config: Config,
  ) {
    this.baseUrl = config.apiBaseUrl.replace(/\/+$/, '')
  }

  /**
   * One endpoint under the API root.
   * @param method - HTTP method.
   * @param path - endpoint path, starting with `/`.
   * @param data - JSON body or multipart form; absent on a read.
   * @param signal - cancellation.
   * @returns the parsed JSON answer.
   * @throws WhatsappApiError when the call failed or did not answer with JSON.
   */
  async invoke<T>(
    method: string,
    path: string,
    data?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`
    let response: Response
    try {
      response = await this.ctx.http(url, {
        method,
        headers: { authorization: `Bearer ${this.config.systemToken}` },
        ...(data === undefined ? {} : { data }),
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (cause) {
      if (isCancellation(cause, signal)) throw cancellation(cause, signal)
      throw new WhatsappApiError(
        `whatsapp: ${method} ${path} request failed: ${messageOf(cause)}`,
        { cause },
      )
    }

    let text: string
    try {
      text = await response.text()
    } catch (cause) {
      // Reading the body fails when the caller cancelled mid-answer; that is still a cancellation.
      if (isCancellation(cause, signal)) throw cancellation(cause, signal)
      throw new WhatsappApiError(
        `whatsapp: ${method} ${path} answered ${response.status} but its body could not be read`,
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
    if (response.status < 200 || response.status >= 300 || nonJson) {
      const envelope = errorEnvelopeOf(body)
      const platformMessage =
        typeof envelope?.message === 'string' ? envelope.message : undefined
      const errorData = asRecord(envelope?.error_data)
      throw new WhatsappApiError(
        `whatsapp: ${method} ${path} answered ${response.status}` +
          (platformMessage === undefined ? '' : `: ${platformMessage}`),
        {
          status: response.status,
          ...(numberOf(envelope?.code) === undefined
            ? {}
            : { code: numberOf(envelope?.code)! }),
          ...(numberOf(envelope?.error_subcode) === undefined
            ? {}
            : { subcode: numberOf(envelope?.error_subcode)! }),
          ...(platformMessage === undefined ? {} : { platformMessage }),
          ...(typeof envelope?.type === 'string'
            ? { type: envelope.type }
            : {}),
          ...(typeof errorData?.details === 'string'
            ? { details: errorData.details }
            : {}),
          ...(text === ''
            ? {}
            : { bodyText: text.slice(0, BODY_PREFIX_BYTES) }),
          nonJson,
        },
      )
    }
    return body as T
  }

  /**
   * Read one endpoint.
   * @param path - endpoint path, starting with `/`.
   * @param params - query parameters, when the endpoint takes any.
   * @param signal - cancellation.
   * @returns the parsed JSON answer.
   */
  async get<T>(
    path: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    let search = ''
    if (params !== undefined) {
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(params))
        query.append(key, String(value))
      search = query.toString()
    }
    return await this.invoke<T>(
      'GET',
      `${path}${search === '' ? '' : `?${search}`}`,
      undefined,
      signal,
    )
  }

  /**
   * Post one JSON body or multipart form to an endpoint.
   * @param path - endpoint path, starting with `/`.
   * @param data - JSON body or {@link FormData}.
   * @param signal - cancellation.
   * @returns the parsed JSON answer.
   */
  async post<T>(path: string, data: unknown, signal?: AbortSignal): Promise<T> {
    return await this.invoke<T>('POST', path, data, signal)
  }

  /**
   * Download the bytes behind a resolved media address.
   *
   * The media address is short-lived and requires the same bearer token as the API itself. The answer is returned as
   * it arrived, whatever its status: the caller maps `200` to the bytes and anything else to "unavailable".
   *
   * @param url - the address `GET /{mediaId}` returned.
   * @param signal - cancellation.
   * @returns the download answer.
   * @throws WhatsappApiError when the request never got an answer.
   */
  async download(url: string, signal?: AbortSignal): Promise<Response> {
    try {
      return await this.ctx.http(url, {
        headers: { authorization: `Bearer ${this.config.systemToken}` },
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (cause) {
      if (isCancellation(cause, signal)) throw cancellation(cause, signal)
      throw new WhatsappApiError(
        `whatsapp: media download failed: ${messageOf(cause)}`,
        { cause },
      )
    }
  }
}
