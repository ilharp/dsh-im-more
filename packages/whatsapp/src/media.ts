/**
 * Inbound media: the `satori:` route behind an image, audio, video or document element.
 *
 * The webhook names a media id, never a URL. Reading the bytes takes two requests: `GET /{mediaId}` resolves a
 * short-lived address, and fetching that address — still with the bearer token — returns the bytes. The address is
 * therefore resolved per request instead of being baked into the stored message.
 */

import type { WhatsappBot } from './bot.ts'

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Serve the bytes of one received media object.
 *
 * @param bot - the receiving adapter.
 * @param mediaId - the media id the webhook named.
 * @returns the download answer, status and content headers included, or `502` when either step failed.
 */
export async function serveMedia(
  bot: WhatsappBot,
  mediaId: string,
): Promise<Response> {
  let address: string
  try {
    const resolved = await bot.internal.getMedia(mediaId)
    address = resolved.url
  } catch (error) {
    bot.ctx.logger.warn(
      'whatsapp: media %s could not be resolved: %s',
      mediaId,
      messageOf(error),
    )
    return new Response(null, { status: 502 })
  }
  let downloaded: Response
  try {
    downloaded = await bot.request.download(address)
  } catch (error) {
    bot.ctx.logger.warn(
      'whatsapp: media %s could not be downloaded: %s',
      mediaId,
      messageOf(error),
    )
    return new Response(null, { status: 502 })
  }
  const headers = new Headers()
  const mime = downloaded.headers.get('content-type')
  if (mime !== null) headers.set('content-type', mime)
  const length = downloaded.headers.get('content-length')
  if (length !== null) headers.set('content-length', length)
  return new Response(downloaded.status === 200 ? downloaded.body : null, {
    status: downloaded.status,
    headers,
  })
}
