import type { Dict } from '@deepseek-ai/cosmokit'
import type { OneBotBot } from './bot.ts'
import type { Response as OneBotResponse } from './types.ts'
import { TimeoutError } from './types.ts'

/** One action call sent to the implementation. */
export interface ActionFrame {
  action: string
  params: Dict
  /** Answer correlation id, unique per connection. */
  echo: number
}

interface Pending {
  resolve: (response: OneBotResponse) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Action calls over one WebSocket connection.
 *
 * The implementation answers an action with the envelope it was sent, in `echo`; the pending table is per connection
 * so a reconnect can never deliver an answer to the previous socket. A request that is not answered within
 * `ws.responseTimeout` is rejected with the upstream `TimeoutError` and forgotten, and closing the connection rejects
 * everything still waiting.
 */
export class ActionRequests {
  private echo = 0
  private readonly pending = new Map<number, Pending>()
  private closed: Error | undefined

  constructor(
    private readonly send: (frame: ActionFrame) => void,
    private readonly timeoutMs: number,
  ) {}

  /**
   * Send one action and wait for its answer.
   * @param action - OneBot 11 action name (`send_group_msg`, …).
   * @param params - action parameters.
   * @returns the answer envelope (the caller reads `retcode` / `data`).
   */
  request = (action: string, params: Dict): Promise<OneBotResponse> => {
    if (this.closed !== undefined) return Promise.reject(this.closed)
    const echo = ++this.echo
    const frame: ActionFrame = { action, params, echo }
    return new Promise<OneBotResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo)
        reject(new TimeoutError(params, action))
      }, this.timeoutMs)
      this.pending.set(echo, { resolve, reject, timer })
      try {
        this.send(frame)
      } catch (error) {
        this.settle(echo, error)
      }
    })
  }

  /**
   * Deliver one answer to its waiting call.
   * @param response - the parsed frame.
   * @returns whether an outstanding call was waiting for it.
   */
  resolve(response: OneBotResponse): boolean {
    if (typeof response.echo !== 'number') return false
    const pending = this.pending.get(response.echo)
    if (pending === undefined) return false
    this.pending.delete(response.echo)
    clearTimeout(pending.timer)
    pending.resolve(response)
    return true
  }

  /**
   * Refuse every waiting call; calls made afterwards fail immediately.
   * @param error - the failure to reject with.
   */
  rejectAll(error: Error): void {
    this.closed = error
    for (const [echo, pending] of this.pending) {
      this.pending.delete(echo)
      clearTimeout(pending.timer)
      pending.reject(error)
    }
  }

  private settle(echo: number, error: unknown): void {
    const pending = this.pending.get(echo)
    if (pending === undefined) return
    this.pending.delete(echo)
    clearTimeout(pending.timer)
    pending.reject(error instanceof Error ? error : new Error(String(error)))
  }
}

/**
 * Make a connection's `request` the bot's action entry point (`bot.internal._request`).
 * @param bot - the adapter instance.
 * @param request - action caller of the live connection.
 */
export function installRequest(
  bot: OneBotBot,
  request: (action: string, params: Dict) => Promise<OneBotResponse>,
): void {
  bot.internal._request = request
}

/**
 * Make every action call of the bot fail without a connection.
 * @param bot - the adapter instance.
 * @param error - the failure calls report.
 */
export function rejectRequests(bot: OneBotBot, error: Error): void {
  bot.internal._request = () => Promise.reject(error)
}

/**
 * Whether a parsed frame is one action answer.
 * @param value - a parsed JSON frame from the implementation.
 * @returns whether it carries an `echo`.
 */
export function isResponse(value: unknown): value is OneBotResponse {
  if (typeof value !== 'object' || value === null) return false
  return typeof (value as { echo?: unknown }).echo === 'number'
}
