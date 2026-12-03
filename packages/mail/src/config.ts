import z from '@deepseek-ai/schemastery'

/** One mail account: IMAP credentials and the two transport endpoints. */
export interface Config {
  /** Login name of the account (usually the address); used by both IMAP `LOGIN` and SMTP `AUTH`. */
  username: string
  /** Password or application password. */
  password: string
  /** The address this bot answers as; defaults to {@link Config.username}. */
  selfId?: string | null
  /** Display name of the `From:` header. */
  name?: string | null
  /** Subject of a message that does not answer another one. */
  subject: string
  /** Mailbox the inbound scan watches. */
  mailbox: string
  imap: {
    host: string
    /** Implicit TLS. With `port: 143` this asks `node-imap` to upgrade via STARTTLS. */
    tls: boolean
    port: number
  }
  smtp: {
    host: string
    /** Implicit TLS (`secure`). */
    tls: boolean
    port: number
  }
  retry: {
    /** Fast-retry budget of the reconnect timer; it never gives up. */
    times: number
    /** Delay between dials while the fast-retry budget lasts. */
    interval: number
    /** Delay between dials once the fast-retry budget is spent. */
    lazy: number
  }
  media: {
    /** How long outbound attachment bytes stay staged for a retry. */
    stagingTtlMs: number
    /** Upper bound of all staged bytes; the oldest entries are evicted first. */
    maxStagedBytes: number
  }
}

/** Validated Mail adapter configuration. */
export const Config: z<Config> = z.object({
  username: z.string().required(),
  password: z.string().role('secret').required(),
  selfId: z.string(),
  name: z.string(),
  subject: z.string().default('Koishi'),
  mailbox: z.string().default('INBOX'),
  imap: z.intersect([
    z.object({
      host: z.string().required(),
      tls: z.boolean().default(true),
    }),
    z.union([
      z.object({ tls: z.const(true), port: z.natural().default(993) }),
      z.object({ tls: z.const(false), port: z.natural().default(143) }),
    ]),
  ]),
  smtp: z.intersect([
    z.object({
      host: z.string().required(),
      tls: z.boolean().default(true),
    }),
    z.union([
      z.object({ tls: z.const(true), port: z.natural().default(465) }),
      z.object({ tls: z.const(false), port: z.natural().default(25) }),
    ]),
  ]),
  retry: z
    .object({
      times: z.natural().default(6),
      interval: z.natural().role('ms').default(5_000),
      lazy: z.natural().role('ms').default(60_000),
    })
    .default({}),
  media: z
    .object({
      stagingTtlMs: z
        .natural()
        .role('ms')
        .default(10 * 60_000),
      maxStagedBytes: z.natural().default(64 * 1024 * 1024),
    })
    .default({}),
})

/**
 * The address this bot answers as: `selfId` when given, else the login name.
 * @param config - the validated adapter configuration.
 * @returns the bot's own address.
 */
export function addressOf(config: Config): string {
  return config.selfId || config.username
}
