/**
 * Inbound media: the `satori:` route behind an image, video, audio or file element.
 *
 * LINE serves the bytes of a received message from its content API, with the channel's own credentials, and deletes
 * them after a while. The route therefore downloads on demand instead of baking a URL into the stored message.
 */

import type { LineBot } from './bot.ts'
import { downloadContent } from './request.ts'

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Serve the bytes of one inbound message.
 *
 * The content API answers `202` while a large video or audio is still being transcoded, `404` for an unknown id and
 * `410` for a message the user unsent; the host treats the first as "not available yet" and the second pair as "gone".
 *
 * @param bot - the receiving adapter.
 * @param messageId - platform message id of the media.
 * @returns the bytes, or the status the host reads as unavailable.
 */
export async function serveMessageContent(
  bot: LineBot,
  messageId: string,
): Promise<Response> {
  let response: Response
  try {
    response = await downloadContent(bot.request, messageId)
  } catch (error) {
    bot.ctx.logger.warn(
      'line: media %s could not be downloaded: %s',
      messageId,
      messageOf(error),
    )
    return new Response(null, { status: 502 })
  }
  switch (response.status) {
    case 200: {
      const headers = new Headers()
      const mime = response.headers.get('content-type')
      if (mime !== null) headers.set('content-type', mime)
      const cacheControl = response.headers.get('cache-control')
      if (cacheControl !== null) headers.set('cache-control', cacheControl)
      return new Response(response.body, { status: 200, headers })
    }
    case 202:
      // The transcoding is not finished; polling it would need a timer this adapter does not own.
      bot.ctx.logger.warn('line: media %s is still being transcoded', messageId)
      return new Response(null, { status: 503 })
    case 404:
    case 410:
      // `410` means the user unsent the message; both are "these bytes no longer exist".
      return new Response(null, { status: 404 })
    default:
      bot.ctx.logger.warn(
        'line: media %s answered %s',
        messageId,
        String(response.status),
      )
      return new Response(null, { status: 502 })
  }
}
