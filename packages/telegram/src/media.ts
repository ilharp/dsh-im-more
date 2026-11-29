import type { ResolvedResource } from '@deepseek-ai/cordis-plugin-im-core'
import { randomUUID } from 'node:crypto'

/** Bytes staged for one outbound media part. */
export interface StagedMedia {
  data: Uint8Array
  name: string
  mime?: string | undefined
}

interface Entry {
  media: StagedMedia
  bytes: number
  expiresAt: number
}

/**
 * Bounded in-memory staging for outbound media.
 *
 * Telegram has no standalone upload endpoint: bytes must ride the `sendPhoto`
 * / `sendMediaGroup` multipart request. `upload` fetches and stages them, and
 * `sendPayload` reads them back by key. Entries expire and the whole store is
 * bounded, so a long-lived bot cannot grow without limit; a retried send still
 * finds its bytes until the TTL elapses.
 */
export class MediaStaging {
  private readonly entries = new Map<string, Entry>()
  private bytes = 0

  constructor(
    private readonly ttlMs: number,
    private readonly maxBytes: number,
  ) {}

  /**
   * Stage bytes under a fresh opaque key.
   * @param media - the bytes and their display name.
   * @returns the resource key `prepare` hands to `serialize`.
   */
  stage(media: StagedMedia): ResolvedResource {
    const now = Date.now()
    this.prune(now)
    const key = `tg-media:${randomUUID()}`
    const bytes = media.data.byteLength
    this.entries.set(key, { media, bytes, expiresAt: now + this.ttlMs })
    this.bytes += bytes
    this.evict(now)
    return { key, expiresAt: now + this.ttlMs }
  }

  /**
   * Read staged bytes back.
   * @param key - a key returned by {@link stage}.
   * @returns the staged media, or undefined once expired or evicted.
   */
  get(key: string): StagedMedia | undefined {
    this.prune(Date.now())
    return this.entries.get(key)?.media
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt > now) continue
      this.entries.delete(key)
      this.bytes -= entry.bytes
    }
  }

  private evict(now: number): void {
    while (this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next()
      if (oldest.done === true) return
      const entry = this.entries.get(oldest.value)
      this.entries.delete(oldest.value)
      if (entry !== undefined) this.bytes -= entry.bytes
    }
    this.prune(now)
  }
}
