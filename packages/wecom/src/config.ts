import z from '@deepseek-ai/schemastery'

/**
 * One WeCom self-built application: the `AgentID` of the application page, its secret, and the callback credentials of
 * the app's receive-message page.
 *
 * There is no transport switch: a self-built application can only be reached through the encrypted XML callback, so a
 * profile without `webServer` cannot use this adapter at all.
 */
export interface Config {
  /** Enterprise id (`ww…`): the `corpid` of `gettoken` and the `receiveid` a callback must decrypt to. */
  corpId: string
  /** Application `AgentID`: `selfId`, `bot.id`, the `agentid` of every send and the outer `AgentID` filter. */
  agentId: string
  /** Application secret (`corpsecret`). */
  secret: string
  /** Callback token: one component of `msg_signature`. */
  token: string
  /** Callback `EncodingAESKey`: 43 characters, decoded to the 32-byte AES key. */
  aesKey: string
  /** Inbound callback path, absolute and without a trailing slash. */
  path: string
  /** API root every `cgi-bin` call is made against. */
  apiBaseUrl: string
}

/** Validated WeCom adapter configuration. */
export const Config: z<Config> = z.object({
  corpId: z.string().required(),
  agentId: z.string().required(),
  secret: z.string().role('secret').required(),
  token: z.string().role('secret').required(),
  aesKey: z.string().role('secret').required(),
  path: z.string().default('/wecom'),
  apiBaseUrl: z.string().role('url').default('https://qyapi.weixin.qq.com'),
})

/** Length of an `EncodingAESKey`, which is the Base64 form of the 32-byte AES key without its padding. */
export const AES_KEY_CHARS = 43

/** Maximum length of a callback `Token` the platform accepts. */
export const TOKEN_MAX_CHARS = 32

/** The alphanumerical alphabet both callback credentials are drawn from. */
const CREDENTIAL_ALPHABET = /^[0-9A-Za-z]+$/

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
 * The check runs when the bot starts, not on the first callback: the callback is the only inbound path, so a profile
 * that cannot answer one has no way to receive anything.
 *
 * @param config - the validated configuration.
 * @returns the configuration error, or undefined when the configuration is usable.
 */
export function configError(config: Config): Error | undefined {
  if (config.corpId === '') {
    return new Error(
      'wecom: corpId is required (the enterprise id "ww…" from the admin console\'s enterprise information page)',
    )
  }
  if (config.agentId === '') {
    return new Error(
      'wecom: agentId is required (the AgentID of the self-built application)',
    )
  }
  if (!/^[1-9][0-9]*$/.test(config.agentId)) {
    return new Error(
      `wecom: agentId must be a positive integer string, got "${config.agentId}" (message/send takes the numeric AgentID)`,
    )
  }
  if (config.secret === '') {
    return new Error(
      'wecom: secret is required (the application secret, which every access_token is minted with)',
    )
  }
  if (config.token === '') {
    return new Error(
      "wecom: token is required (the callback Token from the app's receive-message page)",
    )
  }
  if (config.token.length > TOKEN_MAX_CHARS) {
    return new Error(
      `wecom: token must be at most ${TOKEN_MAX_CHARS} characters, got ${config.token.length}`,
    )
  }
  if (config.aesKey === '') {
    return new Error(
      "wecom: aesKey is required (the EncodingAESKey from the app's receive-message page)",
    )
  }
  if (
    config.aesKey.length !== AES_KEY_CHARS ||
    !CREDENTIAL_ALPHABET.test(config.aesKey)
  ) {
    return new Error(
      `wecom: aesKey must be exactly ${AES_KEY_CHARS} letters or digits, got ${config.aesKey.length} characters`,
    )
  }
  if (!config.apiBaseUrl.startsWith('https://')) {
    return new Error(
      `wecom: apiBaseUrl must be an https URL, got "${config.apiBaseUrl}"`,
    )
  }
  return undefined
}
