import type { ResolvedResource } from '@deepseek-ai/cordis-plugin-im-core'
import { randomUUID } from 'node:crypto'

/** Bytes staged for one outbound attachment. */
export interface StagedMedia {
  data: Uint8Array
  /** Name the source suggested, if any; the payload decides the final file name. */
  name: string
  mime?: string | undefined
}

/** What a staged resource carries beyond its key. */
export interface StagedMediaExtra {
  name?: string | undefined
  mime?: string | undefined
}

interface Entry {
  media: StagedMedia
  bytes: number
  expiresAt: number
}

/**
 * Bounded in-memory staging for outbound attachments.
 *
 * SMTP has no upload step: the bytes must ride the MIME body of the message that references them, and `serialize` is
 * pure, so `upload` fetches and stages the bytes and `sendPayload` reads them back by key. Entries expire and the
 * whole store is bounded. A key is the Content-ID of its attachment (and the `cid:` target of the HTML part), which
 * makes it safe inside a `Message-ID`-style bracket.
 *
 * A key is single-use: the resolved resource carries `expiresAt: 0`, so the pipeline cache never reuses a key whose
 * bytes a successful send released.
 */
export class MediaStaging {
  private readonly entries = new Map<string, Entry>()
  private bytes = 0

  constructor(
    private readonly ttlMs: number,
    private readonly maxBytes: number,
  ) {}

  /**
   * Stage bytes under a fresh Content-ID.
   * @param media - the bytes, their suggested name and MIME type.
   * @returns the resource key `prepare` hands to `serialize`; it is also the `cid`.
   */
  stage(media: StagedMedia): ResolvedResource {
    const now = Date.now()
    this.prune(now)
    const key = randomUUID().replaceAll('-', '')
    const bytes = media.data.byteLength
    this.entries.set(key, { media, bytes, expiresAt: now + this.ttlMs })
    this.bytes += bytes
    this.evict()
    const extra: StagedMediaExtra = { name: media.name, mime: media.mime }
    return { key, expiresAt: 0, extra }
  }

  /**
   * Read staged bytes without releasing them.
   * @param key - a key returned by {@link stage}.
   * @returns the staged media, or undefined once expired, evicted or released.
   */
  get(key: string): StagedMedia | undefined {
    this.prune(Date.now())
    return this.entries.get(key)?.media
  }

  /**
   * Read staged bytes and release them (a published message needs them no more).
   * @param key - a key returned by {@link stage}.
   * @returns the staged media, or undefined once expired, evicted or released.
   */
  take(key: string): StagedMedia | undefined {
    this.prune(Date.now())
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    this.entries.delete(key)
    this.bytes -= entry.bytes
    return entry.media
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt > now) continue
      this.entries.delete(key)
      this.bytes -= entry.bytes
    }
  }

  private evict(): void {
    while (this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next()
      if (oldest.done === true) return
      const entry = this.entries.get(oldest.value)
      this.entries.delete(oldest.value)
      if (entry !== undefined) this.bytes -= entry.bytes
    }
  }
}
