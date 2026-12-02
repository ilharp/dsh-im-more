/**
 * Media: the internal `satori:` route that serves an inbound upload, and the outbound upload that turns a prepared
 * resource into an inline link.
 *
 * Zulip's upload files are protected: a message only carries `/user_uploads/…`, and reading it needs either the bot's
 * credentials or a temporary URL from `GET /user_uploads/{realm}/{filename}`. The host never holds those credentials,
 * so inbound sources point at the bot's own route, which asks for and follows a fresh temporary URL on every request
 * (the URL is short-lived, so it is neither cached nor reused).
 */

import type {
  PrepareContext,
  ResolvedResource,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Internal } from './types/internal.ts'
import { downloadTemporary, uploadBytes } from './request.ts'
import type { ZulipRequest } from './request.ts'

/** Everything the media helpers need from the bot. */
export interface ZulipMediaDeps {
  readonly request: ZulipRequest
  readonly internal: Internal
  /** Server root, for the temporary URL (which the API answers as a relative path). */
  readonly baseUrl: string
  /** Log line for a file that could not be served. */
  warn(message: string): void
}

/**
 * Split an upload `path_id` into the realm segment `GET /user_uploads/{realm}/{filename}` expects.
 *
 * @param pathId - the `path_id` (for example `1/4e/m2A3…/zulip.txt`).
 * @returns the realm id and the remaining filename, or undefined for a malformed path.
 */
export function splitUploadPath(
  pathId: string,
): { realm: string; filename: string } | undefined {
  const slash = pathId.indexOf('/')
  if (slash <= 0 || slash === pathId.length - 1) return undefined
  return { realm: pathId.slice(0, slash), filename: pathId.slice(slash + 1) }
}

/**
 * Serve one inbound upload through the bot's credentials.
 *
 * @param deps - the bot's request endpoints and log line.
 * @param pathId - the upload `path_id` carried in the route's `path` query parameter.
 * @returns the file bytes with the server's content type, or a 404/502 refusal.
 */
export async function serveMedia(
  deps: ZulipMediaDeps,
  pathId: string | null,
): Promise<Response> {
  if (pathId === null || pathId === '')
    return new Response(null, { status: 404 })
  const split = splitUploadPath(pathId)
  if (split === undefined) return new Response(null, { status: 404 })
  try {
    const answer = await deps.internal.getFileTemporaryUrl(
      split.realm,
      split.filename,
    )
    const url = answer.url
    if (url === undefined || url === '')
      return new Response(null, { status: 502 })
    const absolute = /^https?:\/\//i.test(url)
      ? url
      : `${deps.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`
    const response = await downloadTemporary(deps.request, absolute)
    if (!response.ok) {
      deps.warn(
        `zulip: the temporary URL for ${pathId} answered ${response.status}`,
      )
      return new Response(null, { status: 502 })
    }
    const headers = new Headers()
    const mime = response.headers.get('content-type')
    if (mime !== null) headers.set('content-type', mime)
    return new Response(response.body, { status: response.status, headers })
  } catch (error) {
    deps.warn(
      `zulip: file ${pathId} could not be served: ${error instanceof Error ? error.message : String(error)}`,
    )
    return new Response(null, { status: 502 })
  }
}

/**
 * Upload one prepared attachment to `POST /user_uploads`.
 *
 * The returned key is the upload's relative URI, which the markdown body embeds as a link; Zulip itself renders the
 * preview of a linked image, so no image syntax is needed.
 *
 * @param deps - the bot's request endpoints.
 * @param ref - the unresolved attachment.
 * @param ctx - prepare context (bytes and cancellation).
 * @returns the resolved resource: `key` is the upload URI.
 */
export async function uploadMedia(
  deps: Pick<ZulipMediaDeps, 'request'>,
  ref: ResourceRef,
  ctx: PrepareContext,
): Promise<ResolvedResource> {
  const fetched = await ctx.fetch(ref.src, ctx.signal)
  const mime = ref.meta.mime ?? fetched.mime
  const name = ref.meta.name ?? fetched.name ?? `zulip-${ref.kind}`
  const uri = await uploadBytes(
    deps.request,
    fetched.data,
    name,
    mime,
    ctx.signal,
  )
  return { key: uri, extra: { name, ...(mime === undefined ? {} : { mime }) } }
}
