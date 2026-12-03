/**
 * Outbound media: the public route LINE fetches staged bytes from.
 *
 * The Messaging API has no endpoint that uploads message media; an image, video or audio message carries only HTTPS URLs
 * that the LINE servers fetch themselves. The adapter therefore stages the bytes of every non-HTTPS source in memory
 * and serves them from an anonymous, unguessable URL for the lifetime of the process.
 */

import { randomBytes } from 'node:crypto'
import type { LineBot } from '../bot.ts'
import { routePath } from '../config.ts'
import type { WebServerLike } from './webhook.ts'

/** One staged attachment. */
export interface StagedMedia {
  data: Uint8Array
  mime?: string
  name?: string
}

/**
 * Staged bytes by opaque token.
 *
 * Entries live until the process exits: the platform may fetch a URL minutes after a send, and the W1 rule forbids
 * inventing a TTL or a byte cap the platform does not document. The `prepare` cache means the same media is staged
 * once, not once per send.
 */
export class MediaStaging {
  private readonly entries = new Map<string, StagedMedia>()

  constructor(
    private readonly base: string,
    private readonly prefix: string,
  ) {}

  /**
   * Stage one attachment.
   *
   * @param media - the bytes, their MIME type and name.
   * @returns the public URL LINE fetches the bytes from.
   */
  stage(media: StagedMedia): string {
    // 128 random bits: the route is anonymous, so the URL is the only thing keeping unrelated readers out.
    const token = randomBytes(16).toString('base64url')
    this.entries.set(token, media)
    return `${this.base}${this.prefix}/${token}`
  }

  /**
   * Read staged bytes back.
   *
   * @param token - the last path segment of a URL returned by {@link stage}.
   * @returns the staged attachment, or undefined for an unknown token.
   */
  get(token: string): StagedMedia | undefined {
    return this.entries.get(token)
  }

  /** The number of attachments currently staged, for tests and diagnostics. */
  get size(): number {
    return this.entries.size
  }
}

/**
 * The public media route.
 *
 * It is registered as a `prefix` resource, so the web server hands it a Fetch `Request` and takes the `Response` back;
 * the route is anonymous because LINE's servers carry no DSH peer credential.
 */
export class LineMediaRoute {
  private dispose: (() => void) | undefined

  constructor(
    private readonly bot: LineBot,
    private readonly webServer: WebServerLike,
  ) {}

  /** Register the prefix route. */
  start(): void {
    const path = routePath(this.bot.config.media.path)
    this.dispose = this.webServer.register({
      kind: 'prefix',
      path,
      auth: 'anonymous',
      resource: (request) => this.serve(request),
    })
  }

  /** Release the route. */
  stop(): void {
    this.dispose?.()
    this.dispose = undefined
  }

  private async serve(request: Request): Promise<Response> {
    const prefix = `${routePath(this.bot.config.media.path)}/`
    const { pathname } = new URL(request.url)
    if (!pathname.startsWith(prefix)) {
      return new Response(null, { status: 404 })
    }
    const segment = pathname.slice(prefix.length)
    let token: string
    try {
      token = decodeURIComponent(segment)
    } catch {
      // The web server answers a malformed escape before this route runs; a token it still cannot decode names nothing.
      return new Response(null, { status: 404 })
    }
    const media = this.bot.staging.get(token)
    if (media === undefined) return new Response(null, { status: 404 })
    const headers = new Headers()
    headers.set('content-type', media.mime ?? 'application/octet-stream')
    headers.set('content-length', String(media.data.byteLength))
    return new Response(media.data, { status: 200, headers })
  }
}
