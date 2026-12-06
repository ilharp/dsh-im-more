/** The browser-side implementation of the `imMore` service the im-more page reads. */
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type { PlatformDescriptor } from '../shared/fields.ts'
import type { ImMore } from '../shared/imMore.ts'

/**
 * The `imMore` service: the platform registry the im-more page renders from.
 * Registrations are keyed by platform id and ride the registering plugin's
 * fiber; a duplicate id is a composition error and throws, so the offending
 * client plugin fails loudly.
 */
export class ImMoreService extends Service implements ImMore {
  private readonly descriptors = new Map<string, PlatformDescriptor>()
  private readonly listeners = new Set<() => void>()
  private snapshotValue: readonly PlatformDescriptor[] = []

  /**
   * Register the service on its provider's context; consumers reach it as
   * `ctx.imMore`.
   * @param ctx - the context the service is provided on.
   */
  constructor(ctx: Context) {
    super(ctx, 'imMore')
  }

  /**
   * The registered descriptors, in registration order; the same array until a
   * registration changes. A field so the page can pass it to
   * `useSyncExternalStore` as a bare function.
   * @returns the snapshot.
   */
  readonly snapshot = (): readonly PlatformDescriptor[] => this.snapshotValue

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
   * The descriptor of one platform.
   * @param id - the platform id.
   * @returns the descriptor, or undefined when no client plugin registered it.
   */
  descriptorOf(id: string): PlatformDescriptor | undefined {
    return this.descriptors.get(id)
  }

  /**
   * Add one platform's descriptor until the returned disposer removes it or
   * the registering plugin unloads.
   * @param descriptor - the platform to register.
   * @returns the disposer.
   * @throws when another descriptor already uses the platform id.
   */
  register(descriptor: PlatformDescriptor): () => void {
    return this.ctx.effect(() => {
      if (this.descriptors.has(descriptor.id)) {
        throw new Error(
          `im-more: platform ${descriptor.id} is already registered`,
        )
      }
      this.descriptors.set(descriptor.id, descriptor)
      this.changed()
      return () => {
        if (this.descriptors.delete(descriptor.id)) this.changed()
      }
    }, `imMore.register(${descriptor.id})`)
  }

  /** Rebuild the snapshot and wake the listeners after a registration change. */
  private changed(): void {
    this.snapshotValue = [...this.descriptors.values()]
    for (const listener of this.listeners) listener()
  }
}
