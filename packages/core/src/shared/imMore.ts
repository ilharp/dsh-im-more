/**
 * Contract of the `imMore` browser service: the registry of platform
 * descriptors the im-more page renders from. Each platform package's client
 * plugin registers its descriptor here; the page reads the registry to list
 * platforms, filter bots and render forms.
 *
 * The service is provided by the im-more client plugin; platform client
 * plugins inject it.
 */
import type { PlatformDescriptor } from './fields.ts'

/**
 * The im-more service of the browser half. Platform client plugins register
 * their descriptor here; the page lists platforms, filters bots and renders
 * forms from the registry.
 */
export interface ImMore {
  /**
   * Add one platform's descriptor until the returned disposer removes it.
   * @param descriptor - the platform to register.
   * @returns the disposer.
   * @throws when another descriptor already uses the platform id.
   */
  register(descriptor: PlatformDescriptor): () => void
  /**
   * The descriptor of one platform.
   * @param id - the platform id.
   * @returns the descriptor, or undefined when no client plugin registered it.
   */
  descriptorOf(id: string): PlatformDescriptor | undefined
  /**
   * The registered descriptors, in registration order; the same array until a
   * registration changes.
   * @returns the snapshot.
   */
  snapshot(): readonly PlatformDescriptor[]
  /**
   * Follow registration changes.
   * @param listener - runs after each change.
   * @returns the function that stops following.
   */
  subscribe(listener: () => void): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Descriptors of the platform client plugins; provided by the im-more client plugin. */
    imMore: ImMore
  }
}
