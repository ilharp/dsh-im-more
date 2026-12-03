/**
 * Media: the outbound upload endpoint and the inbound `downloadCode` exchange.
 *
 * DingTalk has a standalone upload (`/media/upload`) whose `media_id` is reusable across chats, so outbound media
 * uploads once per content and the per-kind `sample*` template then carries the id. Inbound media is served from the
 * bot's own `satori:` route: a `downloadCode` is exchanged for a short-lived signed `downloadUrl` at read time, so a
 * message read later still resolves while the code is valid.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  PrepareContext,
  ResolvedResource,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { DingtalkBot } from './bot.ts'
import { DingtalkApiError } from './errors.ts'
import { invoke } from './request.ts'

/** One answer of `POST /media/upload`. */
export interface DingtalkMediaUploadAnswer {
  errcode?: number
  errmsg?: string
  media_id?: string
  type?: string
  created_at?: number
}

/** The platform's upload `type` of a MIME type: `image`, `voice`, `video` or `file`. */
export function mediaTypeOf(mime: string | undefined): string {
  if (mime === undefined) return 'file'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'voice'
  return 'file'
}

/** File name of a source, for the multipart part of an upload. */
function fileNameOf(
  ref: ResourceRef,
  fetchedName: string | undefined,
  mime: string | undefined,
): string {
  if (ref.meta.name !== undefined && ref.meta.name !== '') return ref.meta.name
  if (fetchedName !== undefined && fetchedName !== '') return fetchedName
  const kind = ref.kind
  const subtype = mime?.split('/')[1]?.split(';')[0]
  return `dingtalk-${kind}${subtype === undefined ? '' : `.${subtype}`}`
}

/**
 * Upload one outbound attachment and return its `media_id`.
 *
 * The endpoint is a legacy `oapi` multipart call: the `access_token` rides the query string (the transport adds it) and
 * the `type` + `media` fields are the body.
 *
 * @param bot - the adapter whose credentials and transport the upload uses.
 * @param ref - the unresolved resource.
 * @param ctx - fetch context of the send pipeline.
 * @returns the platform media key.
 */
export async function uploadMedia(
  bot: DingtalkBot,
  ref: ResourceRef,
  ctx: PrepareContext,
): Promise<ResolvedResource> {
  const fetched = await ctx.fetch(ref.src, ctx.signal)
  const mime = ref.meta.mime ?? fetched.mime
  const name = fileNameOf(ref, fetched.name, mime)
  const form = new FormData()
  form.append('type', mediaTypeOf(mime))
  form.append(
    'media',
    new Blob([fetched.data], mime === undefined ? {} : { type: mime }),
    name,
  )
  const answer = await invoke<DingtalkMediaUploadAnswer>(
    bot,
    'oapi',
    'POST',
    '/media/upload',
    { data: form, signal: ctx.signal },
  )
  if (answer.media_id === undefined || answer.media_id === '') {
    // The request reached the platform and it accepted the call, but no reusable key came back.
    throw new PlatformError(
      'invalid',
      'dingtalk: /media/upload answered without a media_id',
      { published: 'unknown' },
    )
  }
  return {
    key: answer.media_id,
    extra: { name, ...(mime === undefined ? {} : { mime }) },
  }
}

/**
 * Exchange an inbound `downloadCode` for the signed URL of its bytes.
 *
 * The URL is short-lived, so the route calls this per read instead of baking the URL into the decoded element.
 *
 * @param bot - the receiving adapter.
 * @param downloadCode - the code the callback carried.
 * @returns the signed download URL.
 */
export async function downloadUrlOf(
  bot: DingtalkBot,
  downloadCode: string,
): Promise<string> {
  const answer = await bot.internal.robotMessageFileDownload({
    downloadCode,
    robotCode: bot.config.appkey,
  })
  if (answer.downloadUrl === '') {
    throw new DingtalkApiError(
      'dingtalk: messageFiles/download answered without a downloadUrl',
      { status: 200 },
    )
  }
  return answer.downloadUrl
}

/**
 * The `satori:` source of one inbound media element.
 *
 * The platform's own `downloadCode` rides the query string, so a stored message stays readable with no adapter state: a
 * restart, another process of the same profile and a read days later all resolve while the code is valid. The path keeps
 * the message id and the media position, which name the element in a log line or a stored message.
 *
 * @param bot - the receiving adapter.
 * @param messageId - platform message id the element belongs to.
 * @param index - position of the media element in the message content.
 * @param code - the `downloadCode` the route exchanges for a signed URL.
 * @returns the internal URL the host downloads through.
 */
export function mediaSource(
  bot: DingtalkBot,
  messageId: string,
  index: number,
  code: string,
): string {
  // The id is encoded because it is an opaque platform value: a character the route grammar reserves would otherwise
  // split the path. The query helper encodes the code, which is base64 and may carry `/`, `+` and `=`.
  return bot.getInternalUrl(
    `/messages/${encodeURIComponent(messageId)}/resources/${index}`,
    { code },
  )
}
