import z from '@deepseek-ai/schemastery'

/** The only transport this adapter implements: the event queue (`POST /register` + `GET /events`). */
export type ZulipProtocol = 'polling'

/** One Zulip bot. */
export interface Config {
  /** Server root, for example `https://org.zulipchat.com`. `/api/v1/` is appended. */
  baseUrl: string
  /** The bot's Zulip API email (the `email` line of its `zuliprc`). */
  email: string
  /** The bot's API key (the `key` line of its `zuliprc`). */
  key: string
  /** Transport name, kept equal to the upstream adapter's field. */
  protocol: ZulipProtocol
  /** Fast-retry budget: after this many consecutive transport failures the loop retries lazily. */
  retryTimes: number
  /** Delay between transport retries while the fast-retry budget lasts. */
  retryInterval: number
  /** Delay between transport retries once the fast-retry budget is spent. */
  retryLazy: number
  /** `all_public_streams` of `POST /register`: receive public-stream messages the bot is not subscribed to. */
  allPublicStreams: boolean
}

/** Validated Zulip adapter configuration. */
export const Config: z<Config> = z.object({
  baseUrl: z.string().role('url').required(),
  email: z.string().required(),
  key: z.string().role('secret').required(),
  protocol: z.const('polling').default('polling'),
  retryTimes: z.natural().default(6),
  retryInterval: z.natural().role('ms').default(5_000),
  retryLazy: z.natural().role('ms').default(60_000),
  allPublicStreams: z.boolean().default(false),
})
