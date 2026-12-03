/**
 * Media in both directions.
 *
 * Outbound: Matrix has a standalone upload endpoint, so `upload` fetches the bytes and posts them to
 * `/_matrix/media/v3/upload`, returning the `mxc://` content URI as the platform key. Inbound: an `mxc://` source needs
 * credentials, so decoding rewrites it to the bot's `satori:` route and the route downloads through the authenticated
 * `/_matrix/client/v1/media/download` endpoint (v1.11 retired the unauthenticated form).
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  PrepareContext,
  ResolvedResource,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { MatrixClient } from './request.ts'

/** What the upload knows beyond the resource key: the platform needs a name, MIME type and size in the event. */
export interface MatrixMediaExtra {
  name?: string
  mime?: string
  size?: number
}

/** A parsed `mxc://<server-name>/<media-id>` URI. */
export interface MxcUri {
  serverName: string
  mediaId: string
}

/**
 * Parse one Matrix content URI.
 * @param uri - an `mxc://` URI.
 * @returns its server name and media id, or undefined for any other URI.
 */
export function parseMxc(uri: string): MxcUri | undefined {
  if (!uri.startsWith('mxc://')) return undefined
  const rest = uri.slice('mxc://'.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash === rest.length - 1) return undefined
  return { serverName: rest.slice(0, slash), mediaId: rest.slice(slash + 1) }
}

/** The bot surface the internal source needs (`Bot.getInternalUrl`). */
export interface InternalSourceHost {
  getInternalUrl(path: string, init?: Record<string, string>): string
}

/**
 * The `satori:` source of one content URI, served through the bot's `/media` route.
 * @param host - the receiving bot.
 * @param uri - an `mxc://` URI.
 * @returns the internal source, or undefined when the URI is not a content URI.
 */
export function internalMediaSource(
  host: InternalSourceHost,
  uri: string,
): string | undefined {
  const parsed = parseMxc(uri)
  if (parsed === undefined) return undefined
  return host.getInternalUrl('/media', {
    mxc: `${parsed.serverName}/${parsed.mediaId}`,
  })
}

/**
 * Upload one resource and return its `mxc://` key.
 *
 * @param client - the bot's Client-Server client.
 * @param ref - the resource placeholder produced by a mode handler.
 * @param ctx - prepare context (fetch and cancellation).
 * @returns the platform key and the name/MIME/size the event carries.
 */
export async function uploadResource(
  client: MatrixClient,
  ref: ResourceRef,
  ctx: PrepareContext,
): Promise<ResolvedResource> {
  let fetched
  try {
    fetched = await ctx.fetch(ref.src, ctx.signal)
  } catch (error) {
    // Nothing was uploaded, so nothing can have been published.
    throw new PlatformError(
      'invalid',
      `matrix: the resource "${ref.src}" could not be read`,
      {
        published: 'no',
        cause: error,
      },
    )
  }
  const name = ref.meta.name ?? fetched.name ?? 'file'
  const mime = ref.meta.mime ?? fetched.mime
  const answer = await client.upload(name, fetched.data, mime, ctx.signal)
  const contentUri = answer.content_uri
  if (contentUri === undefined || contentUri === '') {
    throw new PlatformError(
      'invalid',
      'matrix: the upload answered without a content_uri',
      {
        published: 'no',
      },
    )
  }
  return {
    key: contentUri,
    extra: {
      name,
      ...(mime === undefined ? {} : { mime }),
      size: fetched.data.byteLength,
    } satisfies MatrixMediaExtra,
  }
}

/** Response headers a `satori:` media route mirrors from the homeserver. The length is left to the response body. */
const MIRRORED_HEADERS = ['content-type', 'content-disposition'] as const

/**
 * Turn one homeserver media answer into the response the host sees.
 * @param response - the authenticated download answer.
 * @returns the same bytes and metadata, or `502` when the homeserver refused or lost them.
 */
export function mediaResponse(response: Response): Response {
  if (!response.ok) return new Response(null, { status: 502 })
  const headers = new Headers()
  for (const name of MIRRORED_HEADERS) {
    const value = response.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  return new Response(response.body, { status: response.status, headers })
}
