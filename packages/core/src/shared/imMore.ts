/**
 * Contract of the `imMore` browser service: the registry of platforms the
 * im-more page renders from. Each platform package's client plugin registers
 * its platform here; the page reads the registry to list platforms, filter
 * bots and render forms.
 *
 * The service is provided by the im-more client plugin; platform client
 * plugins inject it.
 */
import type { PlatformShared } from './fields.ts'

/**
 * One platform as the browser half registers it: the metadata both halves
 * share, plus what only the page draws. The connector keeps the shared
 * metadata alone, so a browser-only field never reaches the Host.
 */
export interface PlatformClient extends PlatformShared {
  /**
   * The platform's own icon, as an image source. The client bundle inlines the
   * artwork, so this is a `data:` URL; absent, the page draws the im-more mark
   * instead.
   */
  readonly icon?: string
}

/**
 * The im-more service of the browser half. Platform client plugins register
 * their platform here; the page lists platforms, filters bots and renders
 * forms from the registry.
 */
export interface ImMore {
  /**
   * Add one platform until the returned disposer removes it.
   * @param platform - the platform to register.
   * @returns the disposer.
   * @throws when another registration already uses the platform id.
   */
  register(platform: PlatformClient): () => void
  /**
   * The platform one registration carries.
   * @param id - the platform id.
   * @returns the platform, or undefined when no client plugin registered it.
   */
  platformOf(id: string): PlatformClient | undefined
  /**
   * The registered platforms, in registration order; the same array until a
   * registration changes.
   * @returns the snapshot.
   */
  snapshot(): readonly PlatformClient[]
  /**
   * Follow registration changes.
   * @param listener - runs after each change.
   * @returns the function that stops following.
   */
  subscribe(listener: () => void): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Platforms of the client plugins; provided by the im-more client plugin. */
    imMore: ImMore
  }
}
