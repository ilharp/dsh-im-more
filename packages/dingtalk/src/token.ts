/**
 * The application `accessToken` every `/v1.0/*` request carries.
 *
 * The platform mints one token per application with a two-hour lifetime, and warns against requesting it often, so the
 * cache is lazy (no background timer) and single-flight: concurrent callers share one request. A refusal classified as
 * an authentication failure invalidates the cache and the caller asks again.
 */

/** One answer of `POST /v1.0/oauth2/accessToken`. */
export interface DingtalkAccessToken {
  accessToken?: string
  expireIn?: number
}

/** Seconds shaved off the announced lifetime, so a request never races the expiry. */
const REFRESH_MARGIN_SECONDS = 300

export class AccessTokenCache {
  private current: { value: string; expiresAt: number } | undefined
  private inflight: Promise<string> | undefined

  /**
   * @param mint - requests a new token from the platform.
   * @param now - clock of the expiry check; tests replace it.
   */
  constructor(
    private readonly mint: () => Promise<DingtalkAccessToken>,
    private readonly now: () => number = Date.now,
  ) {}

  /** The cached token, requesting one when none is cached or the cached one is near its expiry. */
  async get(): Promise<string> {
    const current = this.current
    if (current !== undefined && this.now() < current.expiresAt)
      return current.value
    this.inflight ??= this.mint()
      .then((answer) => {
        if (answer.accessToken === undefined || answer.accessToken === '') {
          throw new Error('dingtalk: getAccessToken answered without a token')
        }
        const expireIn = answer.expireIn
        // Without a usable lifetime the token is still returned to this round of callers but not cached: a `NaN`
        // deadline would silently re-request on every call.
        if (typeof expireIn === 'number' && Number.isFinite(expireIn)) {
          this.current = {
            value: answer.accessToken,
            expiresAt: this.now() + (expireIn - REFRESH_MARGIN_SECONDS) * 1_000,
          }
        }
        return answer.accessToken
      })
      .finally(() => {
        this.inflight = undefined
      })
    return await this.inflight
  }

  /** Drop the cached token, so the next {@link get} asks the platform again. */
  invalidate(): void {
    this.current = undefined
  }

  /** The token in the cache, when one is cached; for diagnostics only. */
  get cached(): string | undefined {
    return this.current?.value
  }

  /** Whether a token request is in flight, so the transport can leave the minting request itself unauthenticated. */
  get minting(): boolean {
    return this.inflight !== undefined
  }
}
