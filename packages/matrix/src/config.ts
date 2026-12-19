/**
 * The Application Service configuration: the registration credentials, the virtual user, the inbound route and the
 * media request defaults. There is no transport switch — the homeserver's transaction push is the only intake.
 *
 * `endpoint` defaults to `https://<host>`; trailing slashes are removed so the client can append `/_matrix` once.
 */

import z from '@deepseek-ai/schemastery'
import type { ThreadScope } from 'dsh-im-more/shared'

/** A schema-required field, narrowed from the transform's nullable view of an object schema. */
function required(value: string | null | undefined, field: string): string {
  if (value === undefined || value === null || value === '') {
    throw new Error(`matrix: ${field} is required`)
  }
  return value
}

/** One Matrix Application Service bot. */
export interface Config {
  /** Homeserver root (`https://<host>` unless the homeserver lives elsewhere); `/_matrix` is appended. */
  endpoint: string
  /** Homeserver server name; the virtual user is `@<id>:<host>`. */
  host: string
  /** Localpart of the AS virtual user; it must fall inside the registration's users namespace. */
  id: string
  /** The registration's `as_token` (`role('secret')`). */
  asToken: string
  /** The registration's `hs_token`, used to verify inbound transactions (`role('secret')`). */
  hsToken: string
  /** Prefix of the inbound Application Service route; the registration's `url` points at it. */
  path: string
  /** Display name written to the AS user when set. */
  name?: string | null
  /** Avatar URL downloaded and written to the AS user when set. */
  avatar?: string | null
  /** Join a room the bot is invited to (an AS virtual user has no second login entry). */
  autoJoin: boolean
  /** Thread replies become their own chats (`thread`) or merge into the room (`chat`). */
  threadScope: ThreadScope
}

/** Validated Matrix adapter configuration; `endpoint` is always resolved. */
export const Config = z.transform(
  z.object({
    endpoint: z.string().role('url'),
    host: z.string().required(),
    id: z.string().required(),
    asToken: z.string().role('secret').required(),
    hsToken: z.string().role('secret').required(),
    path: z.string().default('/matrix'),
    name: z.string(),
    avatar: z.string(),
    autoJoin: z.boolean().default(true),
    threadScope: z.union(['chat', 'thread']).default('thread'),
  }),
  (value): Config => ({
    ...value,
    endpoint: (
      value.endpoint ?? `https://${required(value.host, 'host')}`
    ).replace(/\/+$/, ''),
    host: required(value.host, 'host'),
    id: required(value.id, 'id'),
    asToken: required(value.asToken, 'asToken'),
    hsToken: required(value.hsToken, 'hsToken'),
    path: value.path ?? '/matrix',
    autoJoin: value.autoJoin ?? true,
    threadScope: (value.threadScope ?? 'thread') as ThreadScope,
  }),
)

/** Validated Matrix adapter configuration, also exported as `MatrixConfig`. */
export type MatrixConfig = Config

/**
 * The endpoint the adapter refuses to start with.
 *
 * The schema marks `endpoint` as a URL for profile renderers, but only this check makes a malformed root fail before
 * the first request instead of on every call.
 *
 * @param config - the validated configuration.
 * @returns the configuration error, or undefined when the endpoint is usable.
 */
export function configError(config: Config): Error | undefined {
  let url: URL
  try {
    url = new URL(config.endpoint)
  } catch {
    return new Error('matrix: endpoint must be an absolute http(s) URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return new Error('matrix: endpoint must be an absolute http(s) URL')
  }
  return undefined
}

/**
 * Normalize an inbound route path: absolute, no trailing slash.
 * @param path - the configured `path`.
 * @returns the pathname to register.
 */
export function routePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
}
