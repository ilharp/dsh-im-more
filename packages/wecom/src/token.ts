/**
 * The application `access_token` every `cgi-bin` call carries.
 *
 * The platform mints one token per application with a lifetime of 7,200 seconds, refuses a client that asks too often,
 * and may invalidate a token early. The cache is therefore lazy (no background timer to clear on disconnect),
 * single-flight (concurrent callers share one request) and invalidated by the code of a refused call rather than by a
 * deadline alone.
 */

/** One answer of `GET /cgi-bin/gettoken`. */
export interface WecomTokenAnswer {
  errcode?: number
  errmsg?: string
  access_token?: string
  expires_in?: number
}

/** Seconds shaved off the announced lifetime, so a request never races the expiry. */
const REFRESH_MARGIN_SECONDS = 300

/** The application token, cached until shortly before the platform expires it. */
export class AccessTokenCache {
  private current: { value: string; expiresAt: number } | undefined
  private inflight: Promise<string> | undefined

  /**
   * @param mint - requests a new token from the platform.
   * @param now - clock of the expiry check; tests replace it.
   */
  constructor(
    private readonly mint: () => Promise<WecomTokenAnswer>,
    private readonly now: () => number = Date.now,
  ) {}

  /** The cached token, requesting one when none is cached or the cached one is near its expiry. */
  async get(): Promise<string> {
    const current = this.current
    if (current !== undefined && this.now() < current.expiresAt)
      return current.value
    this.inflight ??= this.mint()
      .then((answer) => {
        if (answer.access_token === undefined || answer.access_token === '') {
          // A refusal must not leave the adapter sending `access_token=` on every later call.
          throw new Error(
            `wecom: gettoken answered without a token${answer.errmsg === undefined ? '' : `: ${answer.errmsg}`}`,
          )
        }
        const expiresIn = answer.expires_in
        // Without a usable lifetime the token still answers this round of callers but is not cached: a `NaN` deadline
        // would silently re-request on every call.
        if (typeof expiresIn === 'number' && Number.isFinite(expiresIn)) {
          this.current = {
            value: answer.access_token,
            expiresAt:
              this.now() + (expiresIn - REFRESH_MARGIN_SECONDS) * 1_000,
          }
        }
        return answer.access_token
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
}
