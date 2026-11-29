import { invoke, type TelegramRequest } from '../request.ts'
import type {
  EditMessageCaptionPayload,
  EditMessageTextPayload,
  GetUpdatesPayload,
  Message,
  SendMessagePayload,
  Update,
} from './index.ts'

/**
 * Augmentation target for the typed Bot API methods registered by the
 * declaration files in this directory.
 */
export interface Internal {
  /** Cancellable overloads for the generated methods the adapter awaits with a signal. */
  sendMessage(
    payload: SendMessagePayload,
    signal?: AbortSignal,
  ): Promise<Message>
  editMessageText(
    payload: EditMessageTextPayload,
    signal?: AbortSignal,
  ): Promise<Message>
  editMessageCaption(
    payload: EditMessageCaptionPayload,
    signal?: AbortSignal,
  ): Promise<Message>
  getUpdates(
    payload: GetUpdatesPayload,
    signal?: AbortSignal,
  ): Promise<Update[]>
}

/**
 * Client for every Bot API method declared in this directory.
 *
 * Each declaration file ends with `Internal.define('methodName')` calls; this
 * class turns them into prototype methods over the shared transport in
 * `request.ts`, so the full upstream method surface stays callable
 * without duplicating method bodies. The `declare module './internal.ts'`
 * blocks in those files provide the parameter and return types.
 */
export class Internal {
  constructor(private readonly request: TelegramRequest) {}

  /**
   * Register one Bot API method from a declaration file.
   * @param method - Bot API method name.
   */
  static define(method: string): void {
    Object.defineProperty(Internal.prototype, method, {
      configurable: true,
      writable: true,
      value: async function (
        this: Internal,
        data: object = {},
        signal?: AbortSignal,
      ) {
        return await invoke(this.request, method, data, signal)
      },
    })
  }
}
