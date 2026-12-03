/**
 * Media in both directions.
 *
 * Outbound, the platform has a real upload endpoint: the bytes are fetched, posted to `media/upload` as a multipart form
 * and the returned `media_id` is what a `message/send` of type `image`/`voice`/`video`/`file` carries. The id lives three
 * days, so the resolved resource carries an `expiresAt` and the core uploads the same content again after that instead of
 * reusing an id the platform has already dropped.
 *
 * Inbound, the callback names only a `MediaId`; the bytes are read on demand from `media/get` through the bot's own
 * `satori:` route.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  PrepareContext,
  ResolvedResource,
  ResourceKind,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { WecomBot } from './bot.ts'

/** How long a temporary `media_id` stays readable: the platform documents three days. */
export const MEDIA_LIFETIME_MS = 3 * 24 * 60 * 60 * 1_000

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The platform upload type of one resource kind.
 *
 * @param kind - the resource kind of the element.
 * @returns `image`, `voice`, `video` or `file`; the platform names audio `voice`.
 */
export function mediaTypeOf(
  kind: ResourceKind,
): 'image' | 'voice' | 'video' | 'file' {
  switch (kind) {
    case 'image':
      return 'image'
    case 'audio':
      return 'voice'
    case 'video':
      return 'video'
    case 'file':
      return 'file'
  }
}

/** File name of a source, for the multipart part of an upload. */
function fileNameOf(
  ref: ResourceRef,
  fetchedName: string | undefined,
  mime: string | undefined,
): string {
  if (ref.meta.name !== undefined && ref.meta.name !== '') return ref.meta.name
  if (fetchedName !== undefined && fetchedName !== '') return fetchedName
  const subtype = mime?.split('/')[1]?.split(';')[0]
  return `wecom-${ref.kind}${subtype === undefined ? '' : `.${subtype}`}`
}

/**
 * Upload one outbound attachment and return the `media_id` a send references.
 *
 * @param bot - the adapter whose credentials the upload uses.
 * @param ref - the unresolved resource.
 * @param ctx - fetch context of the send pipeline.
 * @returns the platform media key, with the three-day expiry the core caches against.
 * @throws PlatformError with an unknown outcome when the platform accepted the upload without returning an id.
 */
export async function uploadMedia(
  bot: WecomBot,
  ref: ResourceRef,
  ctx: PrepareContext,
): Promise<ResolvedResource> {
  const fetched = await ctx.fetch(ref.src, ctx.signal)
  const mime = ref.meta.mime ?? fetched.mime
  const name = fileNameOf(ref, fetched.name, mime)
  const type = mediaTypeOf(ref.kind)
  const form = new FormData()
  form.append(
    'media',
    new Blob([fetched.data], mime === undefined ? {} : { type: mime }),
    name,
  )
  const answer = await bot.internal.mediaUpload(
    { type, media: form },
    ctx.signal,
  )
  if (answer.media_id === undefined || answer.media_id === '') {
    // The request reached the platform and it answered success, but no reusable key came back.
    throw new PlatformError(
      'invalid',
      'wecom: /cgi-bin/media/upload answered without a media_id',
      { published: 'unknown' },
    )
  }
  const createdAt = answer.created_at
  return {
    key: answer.media_id,
    ...(typeof createdAt === 'number' && Number.isFinite(createdAt)
      ? { expiresAt: createdAt * 1_000 + MEDIA_LIFETIME_MS }
      : {}),
    extra: {
      type,
      name,
      ...(mime === undefined ? {} : { mime }),
      size: fetched.data.byteLength,
    },
  }
}

/**
 * Serve the bytes of one inbound media object.
 *
 * A `media_id` the platform no longer accepts (it lives three days), a file above the 20 MB the plain download serves and
 * a transport failure all answer `502`: the stored element keeps its label, but its bytes are gone.
 *
 * @param bot - the receiving adapter.
 * @param mediaId - the `MediaId` the callback carried.
 * @returns the bytes with their own headers, or the refusal status.
 */
export async function serveMedia(
  bot: WecomBot,
  mediaId: string,
): Promise<Response> {
  let response: Response
  try {
    response = await bot.internal.mediaGet({ media_id: mediaId })
  } catch (error) {
    bot.ctx.logger.warn(
      'wecom: media %s could not be downloaded: %s',
      mediaId,
      messageOf(error),
    )
    return new Response(null, { status: 502 })
  }
  const contentType = response.headers.get('content-type') ?? ''
  if (!response.ok || contentType.includes('application/json')) {
    // A failure of this endpoint is still HTTP 200 with an `{ errcode }` envelope (40007 once the id expired).
    bot.ctx.logger.warn(
      'wecom: media %s answered %s: %s',
      mediaId,
      String(response.status),
      contentType.includes('application/json')
        ? await response.text()
        : contentType,
    )
    return new Response(null, { status: 502 })
  }
  const headers = new Headers()
  if (contentType !== '') headers.set('content-type', contentType)
  const disposition = response.headers.get('content-disposition')
  if (disposition !== null) headers.set('content-disposition', disposition)
  return new Response(response.body, { status: response.status, headers })
}
