import z from '@deepseek-ai/schemastery'

/** One WhatsApp Cloud API phone number. */
export interface Config {
  /** Graph id of the phone number (`metadata.phone_number_id` of every webhook, and the `{phoneNumberId}` of every call). */
  phoneNumberId: string
  /** System user token: the `Authorization: Bearer` value of every Graph call. */
  systemToken: string
  /** The `hub.verify_token` the subscription handshake must present; chosen by hand in the Meta app panel. */
  verifyToken: string
  /** App Secret: the HMAC key of `X-Hub-Signature-256`; no API call uses it. */
  secret: string
  /** Graph API root; pin a version by writing `https://graph.facebook.com/v21.0`. */
  apiBaseUrl: string
  webhook: {
    /** Inbound webhook path: absolute, no trailing slash. */
    path: string
  }
  /** Whether a text message asks the client to render a link preview (`text.preview_url`). */
  linkPreview: boolean
}

/** Validated WhatsApp adapter configuration. */
export const Config: z<Config> = z.object({
  phoneNumberId: z.string().required(),
  systemToken: z.string().role('secret').required(),
  verifyToken: z.string().role('secret').required(),
  secret: z.string().role('secret').required(),
  apiBaseUrl: z.string().role('url').default('https://graph.facebook.com'),
  webhook: z
    .object({
      path: z.string().default('/whatsapp'),
    })
    .default({}),
  linkPreview: z.boolean().default(true),
})

/**
 * Normalize a route path: absolute, no trailing slash.
 *
 * @param path - a configured path.
 * @returns the pathname to register on the web server.
 */
export function routePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
}

/**
 * The configuration the adapter cannot work from, as far as it can tell locally.
 *
 * WhatsApp has only the webhook transport, so a profile without a usable callback path receives nothing; the check
 * runs when the bot starts, not on the first delivery.
 *
 * @param config - the validated configuration.
 * @returns the configuration error, or undefined when the configuration is usable.
 */
export function configError(config: Config): Error | undefined {
  if (config.phoneNumberId === '') {
    return new Error(
      'whatsapp: phoneNumberId is required (the Graph id of the phone number, from the Meta app WhatsApp API setup)',
    )
  }
  if (config.systemToken === '') {
    return new Error(
      'whatsapp: systemToken is required (the system user token that authenticates every Graph call)',
    )
  }
  if (config.verifyToken === '') {
    return new Error(
      'whatsapp: verifyToken is required (the subscription handshake compares it with hub.verify_token)',
    )
  }
  if (config.secret === '') {
    return new Error(
      'whatsapp: secret is required (the App Secret; it verifies X-Hub-Signature-256 of every delivery)',
    )
  }
  if (config.apiBaseUrl === '') {
    return new Error(
      'whatsapp: apiBaseUrl is required (the Graph API root, https://graph.facebook.com by default)',
    )
  }
  let origin: URL
  try {
    origin = new URL(config.apiBaseUrl)
  } catch {
    return new Error(
      `whatsapp: apiBaseUrl must be an absolute URL, got "${config.apiBaseUrl}"`,
    )
  }
  if (origin.protocol !== 'https:') {
    return new Error(
      `whatsapp: apiBaseUrl must be an https URL, got "${config.apiBaseUrl}" (every Graph call carries a bearer token)`,
    )
  }
  return undefined
}
