import type { TelegramApi } from '../api.ts'

/**
 * Augmentation target for the typed Bot API methods registered by the
 * declaration files in this directory.
 */
export interface Internal {}

/**
 * Client for every Bot API method declared in this directory.
 *
 * Each declaration file ends with `Internal.define('methodName')` calls; this
 * class turns them into prototype methods over the adapter's
 * {@link TelegramApi}, so the full upstream method surface stays callable
 * without duplicating method bodies. The `declare module './internal.ts'`
 * blocks in those files provide the parameter and return types.
 */
export class Internal {
  constructor(private readonly api: TelegramApi) {}

  /**
   * Register one Bot API method from a declaration file.
   * @param method - Bot API method name.
   */
  static define(method: string): void {
    Object.defineProperty(Internal.prototype, method, {
      configurable: true,
      writable: true,
      value: async function (this: Internal, data: object = {}) {
        return await this.api.invoke(method, data)
      },
    })
  }
}
