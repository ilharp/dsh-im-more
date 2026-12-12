/** The browser-side implementation of the `imMore` service the im-more page reads. */
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type { ImMore, PlatformClient } from '../shared/imMore.ts'

/**
 * The `imMore` service: the platform registry the im-more page renders from.
 * Registrations are keyed by platform id and ride the registering plugin's
 * fiber; a duplicate id is a composition error and throws, so the offending
 * client plugin fails loudly.
 */
export class ImMoreService extends Service implements ImMore {
  private readonly platforms = new Map<string, PlatformClient>()
  private readonly listeners = new Set<() => void>()
  private snapshotValue: readonly PlatformClient[] = []

  /**
   * Register the service on its provider's context; consumers reach it as
   * `ctx.imMore`.
   * @param ctx - the context the service is provided on.
   */
  constructor(ctx: Context) {
    super(ctx, 'imMore')
  }

  /**
   * The registered platforms, in registration order; the same array until a
   * registration changes. A field so the page can pass it to
   * `useSyncExternalStore` as a bare function.
   * @returns the snapshot.
   */
  readonly snapshot = (): readonly PlatformClient[] => this.snapshotValue

  /**
   * Follow registration changes.
   * @param listener - runs after each change.
   * @returns the function that stops following.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * The platform one registration carries.
   * @param id - the platform id.
   * @returns the platform, or undefined when no client plugin registered it.
   */
  platformOf(id: string): PlatformClient | undefined {
    return this.platforms.get(id)
  }

  /**
   * Add one platform until the returned disposer removes it or the registering
   * plugin unloads.
   * @param platform - the platform to register.
   * @returns the disposer.
   * @throws when another registration already uses the platform id.
   */
  register(platform: PlatformClient): () => void {
    return this.ctx.effect(() => {
      if (this.platforms.has(platform.id)) {
        throw new Error(
          `im-more: platform ${platform.id} is already registered`,
        )
      }
      this.platforms.set(platform.id, platform)
      this.changed()
      return () => {
        if (this.platforms.delete(platform.id)) this.changed()
      }
    }, `imMore.register(${platform.id})`)
  }

  /** Rebuild the snapshot and wake the listeners after a registration change. */
  private changed(): void {
    this.snapshotValue = [...this.platforms.values()]
    for (const listener of this.listeners) listener()
  }
}
