/**
 * Slack Web API transport: one request path for every method the adapter calls, the `ok` envelope, `Retry-After`,
 * credential-scoped file downloads and the two-step file upload.
 *
 * The migrated `Internal` class in `types/internal.ts` keeps the complete documented method surface for
 * `bot.internal`; the adapter's own calls go through this module because `Internal` hands back the parsed envelope
 * only, while classification needs the one thing the envelope does not carry: the HTTP status and `Retry-After` of a
 * 429 answer.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import { SlackApiError } from './errors.ts'

/** Everything one bot needs to make Slack Web API requests. */
export interface SlackApi {
  readonly ctx: Context
  /** Web API root, without a trailing slash (`https://slack.com/api`). */
  readonly base: string
  /** `xoxb-…`: every method except `apps.connections.open`. */
  readonly botToken: string
  /** `xapp-…`: only `apps.connections.open`. */
  readonly appToken: string
}

/** One request body: flat values, with arrays sent as their JSON text in a form field. */
export type SlackParams = Record<string, unknown>

/** One Web API endpoint this adapter calls. */
interface SlackRoute {
  path: string
  method: 'GET' | 'POST'
  /** Whether a POST body is JSON; otherwise it is form-encoded (the flag `Internal.define`'s table carries). */
  json: boolean
}

/**
 * The endpoints the adapter calls, keyed by method name.
 *
 * The method → path/method/body mapping is the one `Internal.define` installs for the migrated declarations; the two
 * `files.*` upload methods are absent from those 2023 declarations, so their entries are the current API's.
 */
export const ROUTES = {
  authTest: { path: '/auth.test', method: 'GET', json: false },
  appsConnectionsOpen: {
    path: '/apps.connections.open',
    method: 'POST',
    json: false,
  },
  chatDelete: { path: '/chat.delete', method: 'POST', json: true },
  chatPostMessage: { path: '/chat.postMessage', method: 'POST', json: true },
  conversationsHistory: {
    path: '/conversations.history',
    method: 'GET',
    json: false,
  },
  filesInfo: { path: '/files.info', method: 'GET', json: false },
  reactionsAdd: { path: '/reactions.add', method: 'POST', json: true },
  reactionsRemove: { path: '/reactions.remove', method: 'POST', json: true },
  usersList: { path: '/users.list', method: 'GET', json: false },
  getUploadUrlExternal: {
    path: '/files.getUploadURLExternal',
    method: 'POST',
    json: false,
  },
  completeUploadExternal: {
    path: '/files.completeUploadExternal',
    method: 'POST',
    json: false,
  },
} as const satisfies Record<string, SlackRoute>

/** One Web API method this adapter calls. */
export type SlackMethod = keyof typeof ROUTES

/** The fields every Slack answer carries, plus the two warning carriers. */
export interface SlackEnvelope {
  ok?: boolean
  error?: string
  /** `chat.*` reports a single warning here (`message_truncated`). */
  warning?: string
  /** Other methods report warnings here. */
  response_metadata?: { next_cursor?: string; warnings?: string[] }
}

export interface CallOptions {
  /** Use the app-level token (`apps.connections.open`) instead of the bot token. */
  app?: boolean
  signal?: AbortSignal
}

/**
 * Build the request endpoints of one bot.
 * @param ctx - the context whose `http` service performs the requests.
 * @param config - `apiBaseUrl` of the profile row.
 * @param botToken - the bot token.
 * @param appToken - the app-level token.
 * @returns the request dependencies, shared by every call of the bot.
 */
export function createSlackApi(
  ctx: Context,
  config: { apiBaseUrl: string; botToken: string; token: string },
): SlackApi {
  return {
    ctx,
    base: config.apiBaseUrl.replace(/\/+$/, ''),
    botToken: config.botToken,
    appToken: config.token,
  }
}

/**
 * A request body encoded as form fields; an array becomes its JSON text, as Slack's file methods expect.
 * @param params - the request body.
 * @returns the body to send with `application/x-www-form-urlencoded`.
 */
export function encodeForm(params: SlackParams): URLSearchParams {
  const form = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    form.append(
      key,
      typeof value === 'object' ? JSON.stringify(value) : String(value),
    )
  }
  return form
}

/** Whether a caught value is the abort error of a cancelled request. */
function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

/**
 * `Retry-After` of a 429 answer, in milliseconds.
 * @param response - the answer.
 * @returns the delay in milliseconds, or undefined when the header is absent or unreadable.
 */
export function retryAfterOf(response: Response): number | undefined {
  const header = response.headers.get('retry-after')
  if (header === null) return undefined
  const seconds = Number(header)
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  return seconds * 1000
}

/** Read a JSON answer; an unreadable body is reported as absence rather than a parse error. */
async function jsonOf(response: Response): Promise<SlackEnvelope | undefined> {
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    // The answer carried no JSON (a proxy error page, an empty body): the caller reports the status instead.
    void error
    return undefined
  }
  if (typeof body !== 'object' || body === null) return undefined
  return body
}

/**
 * Refuse an answer that does not say `ok: true`.
 *
 * `Internal` hands the raw envelope back, so every call site used to have to remember this check. A successful answer
 * may still carry a warning (`message_truncated`), which is logged: the text was accepted but shortened, so it is not
 * an error and must not fail the send.
 *
 * @param api - the request dependencies, for the logger.
 * @param method - Slack method name, for the message.
 * @param body - the parsed envelope.
 * @param status - HTTP status of the answer.
 * @returns the same envelope, for the caller to read its payload.
 * @throws SlackApiError when the platform refused the call.
 */
export function ensureOk<V extends SlackEnvelope>(
  api: SlackApi,
  method: SlackMethod,
  body: V,
  status = 200,
): V {
  const name = ROUTES[method].path.slice(1)
  if (body.ok !== true) {
    throw new SlackApiError(
      `slack ${name} failed: ${body.error ?? 'the answer does not say ok'}`,
      {
        method: name,
        status,
        ...(body.error === undefined ? {} : { code: body.error }),
      },
    )
  }
  const warnings = [
    ...(body.warning === undefined ? [] : [body.warning]),
    ...(body.response_metadata?.warnings ?? []),
  ]
  if (warnings.length > 0) {
    api.ctx.logger.warn(
      'slack %s answered warnings: %s',
      name,
      warnings.join(', '),
    )
  }
  return body
}

/**
 * Call one Web API method and return its `ok: true` answer.
 *
 * @param api - the request dependencies.
 * @param method - Slack method name.
 * @param params - query parameters of a GET, or the request body.
 * @param options - app-token selection and cancellation.
 * @returns the parsed answer.
 * @throws SlackApiError for a status, a refusal or an unreadable answer.
 */
export async function callApi<V extends SlackEnvelope>(
  api: SlackApi,
  method: SlackMethod,
  params: SlackParams = {},
  options: CallOptions = {},
): Promise<V> {
  const route: SlackRoute = ROUTES[method]
  const token = options.app === true ? api.appToken : api.botToken
  const config: Http.RequestConfig = {
    method: route.method,
    headers: { authorization: `Bearer ${token}` },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }
  if (route.method === 'GET') config.params = params
  else if (route.json) config.data = params
  else {
    config.data = encodeForm(params)
    config.headers = {
      ...config.headers,
      'content-type': 'application/x-www-form-urlencoded',
    }
  }

  let response: Response
  try {
    response = await api.ctx.http(`${api.base}${route.path}`, config)
  } catch (cause) {
    if (options.signal?.aborted === true) throw options.signal.reason
    if (isAbortError(cause)) throw cause
    throw new SlackApiError(`slack ${route.path.slice(1)} request failed`, {
      method: route.path.slice(1),
      cause,
    })
  }

  const status = response.status
  const retryAfterMs = retryAfterOf(response)
  const body = await jsonOf(response)
  if (body === undefined) {
    throw new SlackApiError(
      `slack ${route.path.slice(1)} answered ${status} without a JSON envelope`,
      {
        method: route.path.slice(1),
        status,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
    )
  }
  if (status === 429) {
    throw new SlackApiError(`slack ${route.path.slice(1)} was rate limited`, {
      method: route.path.slice(1),
      status,
      ...(body.error === undefined ? {} : { code: body.error }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    })
  }
  return ensureOk(api, method, { ...body } as V, status)
}

/**
 * Whether a URL names a host the bot token may be sent to.
 *
 * Slack's guidance is to never send the credentials to a host outside Slack, and a `url_private` of a remote file
 * names an external host. The comparison is exact on the parsed hostname: `files.slack.com.evil.example` and
 * `evil-slack.com` are both refused, and plain HTTP is refused because the token would travel unencrypted.
 *
 * @param url - the file URL.
 * @returns whether the bot token may be presented to it.
 */
export function isSlackFileUrl(url: URL): boolean {
  if (url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase()
  return host === 'slack.com' || host.endsWith('.slack.com')
}

/**
 * Download one Slack-hosted file with the bot token.
 *
 * @param api - the request dependencies.
 * @param src - `url_private` of a `files.info` answer.
 * @param signal - cancellation.
 * @returns the response whose body is the file.
 * @throws SlackApiError when the host is not a Slack file host.
 */
export async function downloadFile(
  api: SlackApi,
  src: string,
  signal?: AbortSignal,
): Promise<Response> {
  let url: URL
  try {
    url = new URL(src)
  } catch (cause) {
    throw new SlackApiError(`slack: "${src}" is not a URL`, {
      method: 'files.info',
      cause,
    })
  }
  if (!isSlackFileUrl(url)) {
    throw new SlackApiError(
      `slack: refusing to send the bot token to ${url.hostname}`,
      { method: 'files.info' },
    )
  }
  try {
    return await api.ctx.http(url, {
      headers: { authorization: `Bearer ${api.botToken}` },
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (cause) {
    if (signal?.aborted === true) throw signal.reason
    if (isAbortError(cause)) throw cause
    throw new SlackApiError('slack file download failed', {
      method: 'files.info',
      cause,
    })
  }
}

/** A ticket of the two-step upload. */
export interface SlackUploadTicket {
  /** Pre-signed URL of the byte upload; it is not on `slack.com/api` and carries no credentials. */
  uploadUrl: string
  fileId: string
}

/**
 * Ask for the upload URL and the file id (`files.getUploadURLExternal`).
 * @param api - the request dependencies.
 * @param file - name and byte length the platform records.
 * @param signal - cancellation.
 * @returns the ticket of the byte upload.
 */
export async function startUpload(
  api: SlackApi,
  file: { name: string; length: number },
  signal?: AbortSignal,
): Promise<SlackUploadTicket> {
  const answer = await callApi<
    SlackEnvelope & { upload_url?: string; file_id?: string }
  >(
    api,
    'getUploadUrlExternal',
    { filename: file.name, length: file.length },
    signal === undefined ? {} : { signal },
  )
  if (answer.upload_url === undefined || answer.file_id === undefined) {
    throw new SlackApiError(
      'slack files.getUploadURLExternal answered without upload_url/file_id',
      { method: 'getUploadUrlExternal' },
    )
  }
  return { uploadUrl: answer.upload_url, fileId: answer.file_id }
}

/**
 * Upload the bytes to the ticket's URL.
 *
 * The URL is pre-signed, so no credential travels with it; the answer is plain text (`OK - <size>`), so a 2xx is the
 * whole success signal.
 *
 * @param api - the request dependencies.
 * @param ticket - what {@link startUpload} returned.
 * @param data - the file bytes.
 * @param signal - cancellation.
 */
export async function putUploadBytes(
  api: SlackApi,
  ticket: SlackUploadTicket,
  data: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response
  try {
    response = await api.ctx.http(ticket.uploadUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      data,
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (cause) {
    if (signal?.aborted === true) throw signal.reason
    if (isAbortError(cause)) throw cause
    throw new SlackApiError('slack file upload failed', {
      method: 'getUploadUrlExternal',
      cause,
    })
  }
  if (!response.ok) {
    throw new SlackApiError(`slack file upload answered ${response.status}`, {
      method: 'getUploadUrlExternal',
      status: response.status,
    })
  }
}

/** One file of the `files.completeUploadExternal` answer. */
export interface SlackUploadedFile {
  id?: string
  created?: number
  shares?: unknown
}

/**
 * Share an uploaded file into a channel (`files.completeUploadExternal`).
 * @param api - the request dependencies.
 * @param files - ids and titles to share.
 * @param channel - channel the file message appears in.
 * @param threadTs - thread to post the file into, when the message answers a thread.
 * @param signal - cancellation.
 * @returns the shared files, from which the message timestamp is read.
 */
export async function finishUpload(
  api: SlackApi,
  files: readonly { id: string; title: string }[],
  channel: string,
  threadTs: string | undefined,
  signal?: AbortSignal,
): Promise<SlackUploadedFile[]> {
  const answer = await callApi<SlackEnvelope & { files?: SlackUploadedFile[] }>(
    api,
    'completeUploadExternal',
    {
      files: [...files],
      channel_id: channel,
      ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
    },
    signal === undefined ? {} : { signal },
  )
  return answer.files ?? []
}
