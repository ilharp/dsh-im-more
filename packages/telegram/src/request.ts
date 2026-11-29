/**
 * Telegram Bot API transport: one POST path for every method, envelope and
 * error handling, multipart bodies, and file download.
 *
 * The typed method surface lives on `Internal`; this module owns the shared
 * wire mechanics so the generated client and the upload paths cannot diverge.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-http'
import { TelegramApiError } from './errors.ts'
import type { Message, TelegramResponse } from './types/index.ts'

/** One Bot API method request body: JSON-shaped data or a multipart form. */
export type TelegramRequestBody = object | FormData

/** Endpoints and dependencies shared by every Bot API request. */
export interface TelegramRequest {
  readonly ctx: Context
  readonly token: string
  readonly origin: string
  readonly filesBase: string
}

/**
 * Build the request endpoints for one bot token.
 *
 * @param ctx - context whose `http` service performs requests.
 * @param token - bot token, appended to the API origin.
 * @param apiBaseUrl - Bot API base URL.
 * @param filesBaseUrl - file download base URL.
 * @returns the shared request endpoints.
 */
export function createTelegramRequest(
  ctx: Context,
  token: string,
  apiBaseUrl: string,
  filesBaseUrl: string,
): TelegramRequest {
  const base = apiBaseUrl.replace(/\/+$/, '')
  return {
    ctx,
    token,
    origin: `${base}/bot${token}`,
    filesBase: filesBaseUrl.replace(/\/+$/, ''),
  }
}

/**
 * Invoke one Bot API method through the shared envelope and error path.
 *
 * @param request - endpoints for this bot.
 * @param method - Bot API method name.
 * @param payload - JSON body or multipart form.
 * @param signal - cancellation.
 * @returns the method's `result` field.
 */
export async function invoke<T>(
  request: TelegramRequest,
  method: string,
  payload?: TelegramRequestBody,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response
  try {
    response = (await request.ctx.http(`${request.origin}/${method}`, {
      method: 'POST',
      data: payload ?? {},
      ...(signal === undefined ? {} : { signal }),
    })) as unknown as Response
  } catch (cause) {
    if (isCancellation(cause, signal)) throw cancellation(cause, signal)
    const failed = responseOf(cause)
    if (failed !== undefined) {
      const failedBody = (await failed.json().catch(() => undefined)) as
        | TelegramResponse<T>
        | undefined
      if (failedBody !== undefined && typeof failedBody === 'object')
        throw failure(method, failed.status, failedBody)
    }
    throw new TelegramApiError(`telegram ${method} request failed`, {
      method,
      cause,
    })
  }
  const body = (await response.json().catch(() => undefined)) as
    | TelegramResponse<T>
    | undefined
  if (body === undefined || typeof body !== 'object') {
    // Reading the body fails when the answer is cut short by cancellation; that is still a cancellation.
    if (signal?.aborted === true) throw signal.reason
    throw new TelegramApiError(
      `telegram ${method} answered ${response.status} without a JSON envelope`,
      {
        method,
        status: response.status,
      },
    )
  }
  if (!body.ok) throw failure(method, response.status, body)
  return body.result as T
}

/**
 * Download one file the platform hosts.
 *
 * @param request - endpoints for this bot.
 * @param filePath - `file_path` of a `getFile` answer.
 * @param signal - cancellation.
 * @returns the response whose body is the file.
 */
export async function downloadFile(
  request: TelegramRequest,
  filePath: string,
  signal?: AbortSignal,
): Promise<Response> {
  const url = `${request.filesBase}/file/bot${request.token}/${filePath.replace(/^\/+/, '')}`
  return (await request.ctx.http(
    url,
    signal === undefined ? {} : { signal },
  )) as unknown as Response
}

/**
 * Send one multipart media form (`sendPhoto`, `sendVideo`, …).
 *
 * @param request - endpoints for this bot.
 * @param method - Bot API send method.
 * @param form - multipart body.
 * @param signal - cancellation.
 * @returns the sent message.
 */
export function sendMedia(
  request: TelegramRequest,
  method: string,
  form: FormData,
  signal?: AbortSignal,
): Promise<Message> {
  return invoke<Message>(request, method, form, signal)
}

/**
 * Send one `sendMediaGroup` multipart form.
 *
 * @param request - endpoints for this bot.
 * @param form - multipart body.
 * @param signal - cancellation.
 * @returns the sent messages.
 */
export function sendMediaGroup(
  request: TelegramRequest,
  form: FormData,
  signal?: AbortSignal,
): Promise<Message[]> {
  return invoke<Message[]>(request, 'sendMediaGroup', form, signal)
}

function failure<T>(
  method: string,
  status: number,
  body: TelegramResponse<T>,
): TelegramApiError {
  const retryAfter = body.parameters?.retry_after
  return new TelegramApiError(
    `telegram ${method} answered ${body.error_code ?? status}${body.description === undefined ? '' : `: ${body.description}`}`,
    {
      method,
      status,
      ...(body.error_code === undefined ? {} : { errorCode: body.error_code }),
      ...(body.description === undefined
        ? {}
        : { description: body.description }),
      ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter * 1000 }),
    },
  )
}

/**
 * Whether a failed request was cancelled, either because its signal is aborted or because the failure it produced is
 * an abort.
 *
 * @param cause - the value `ctx.http` rejected with.
 * @param signal - the cancellation signal handed to the request.
 * @returns true when the request was cancelled rather than rejected by the transport.
 */
function isCancellation(
  cause: unknown,
  signal: AbortSignal | undefined,
): boolean {
  if (signal?.aborted === true) return true
  if (isAbortError(cause)) return true
  return signal?.reason !== undefined && cause === signal.reason
}

/**
 * The value a cancelled request rejects with: the signal's reason, so the classifier recognises the cancellation
 * instead of a wrapped transport failure.
 *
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

/** Whether a caught value is an abort error, including the `DOMException` a signal produces. */
function isAbortError(cause: unknown): boolean {
  return (
    (cause instanceof Error || cause instanceof DOMException) &&
    cause.name === 'AbortError'
  )
}

/** The HTTP service's failure carries the response it refused; recover it structurally. */
function responseOf(cause: unknown): Response | undefined {
  if (typeof cause !== 'object' || cause === null || !('response' in cause))
    return undefined
  const response = (cause as { response?: unknown }).response
  return response instanceof Response ? response : undefined
}
