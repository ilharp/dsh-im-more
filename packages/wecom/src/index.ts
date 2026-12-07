/**
 * `@im-more/dsh-wecom` — registers the `wecom` platform with the
 * official IM connector. Each bot starts one WeCom self-built-application
 * adapter instance (`wecom:<appId>`); the WebUI of `dsh-im-more` manages its
 * bots.
 *
 * Contract:
 * - **Options.** The bot record carries the application's AgentId (the
 *   descriptor's primary field), the enterprise CorpID and the callback path.
 * - **Secret.** The bot's JSON secret holds the application secret and the
 *   callback credentials (the adapter's `token` / `aesKey`).
 * - **Readiness.** `check` mints an `access_token` with the CorpID/secret and
 *   then queries the application by its AgentId: a refused call answers
 *   `credentials`, an unreachable API an `unknown` report. The requests use
 *   the global fetch — the adapter's own traffic keeps going through the
 *   IM-isolated `http` service.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-im-connector'
import {
  assertPrimaryMatchesAppId,
  defineImMorePlatform,
  fetchJson,
  ISSUE_CREDENTIALS,
  readinessIncomplete,
  readinessIssue,
  readinessReady,
  readinessUnknown,
  requiredSecretValue,
} from 'dsh-im-more/shared'
import { descriptor } from './descriptor.ts'
import { WecomBot } from './bot.ts'

/** The `cgi-bin` API origin the readiness check asks; the adapter's `apiBaseUrl` default. */
const API_ORIGIN = 'https://qyapi.weixin.qq.com'

/**
 * The `errcode` of one WeCom answer, or undefined when the body is unusable.
 * @param json - the decoded answer body.
 * @returns the numeric `errcode`; the adapter reads it the same way.
 */
function errcodeOf(json: unknown): number | undefined {
  if (typeof json !== 'object' || json === null) return undefined
  const errcode = (json as { errcode?: unknown }).errcode
  if (typeof errcode !== 'number' && typeof errcode !== 'string')
    return undefined
  const value = Number(errcode)
  return Number.isNaN(value) ? undefined : value
}

/**
 * The `errmsg` of one WeCom answer, quoted into an issue message.
 * @param json - the decoded answer body.
 * @returns the quoted `errmsg`, or an empty string when it is absent.
 */
function errmsgOf(json: unknown): string {
  if (typeof json !== 'object' || json === null) return ''
  const errmsg = (json as { errmsg?: unknown }).errmsg
  return typeof errmsg === 'string' && errmsg !== ''
    ? `, errmsg "${errmsg}"`
    : ''
}

/** The platform registration `ctx.imConnector.registerPlatform()` accepts. */
export const platform = defineImMorePlatform(descriptor, {
  adapter: WecomBot,
  satoriId: (appId) => `wecom:${appId}`,
  buildConfig({ bot, options, secret }) {
    assertPrimaryMatchesAppId(descriptor, bot, options)
    return {
      corpId: String(options.corpId),
      agentId: bot.appId,
      secret: requiredSecretValue(secret, descriptor, 'secret'),
      token: requiredSecretValue(secret, descriptor, 'callbackToken'),
      aesKey: requiredSecretValue(secret, descriptor, 'encodingAesKey'),
      path: String(options.path ?? '/wecom'),
    }
  },
  async check({ bot, options, secret, signal }) {
    const corpId = String(options.corpId)
    const appSecret = requiredSecretValue(secret, descriptor, 'secret')
    let answer: { status: number; json: unknown }
    try {
      answer = await fetchJson(
        `${API_ORIGIN}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(appSecret)}`,
        { signal },
      )
    } catch (error) {
      return readinessUnknown(
        `无法连接企业微信 API：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const tokenErrcode = errcodeOf(answer.json)
    if (answer.status !== 200 || tokenErrcode === undefined) {
      return readinessUnknown(
        `企业微信 API 应答异常（HTTP ${answer.status}），请稍后重试`,
      )
    }
    if (tokenErrcode !== 0) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          `WeCom rejected the CorpID/secret pair (errcode ${tokenErrcode}${errmsgOf(answer.json)}).`,
        ),
      ])
    }
    const accessToken = (answer.json as { access_token?: unknown }).access_token
    if (typeof accessToken !== 'string') {
      return readinessUnknown(
        '企业微信 API 应答异常：gettoken 未返回 access_token，请稍后重试',
      )
    }
    try {
      answer = await fetchJson(
        `${API_ORIGIN}/cgi-bin/agent/get?access_token=${encodeURIComponent(accessToken)}&agentid=${encodeURIComponent(bot.appId)}`,
        { signal },
      )
    } catch (error) {
      return readinessUnknown(
        `无法连接企业微信 API：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const agentErrcode = errcodeOf(answer.json)
    if (answer.status !== 200 || agentErrcode === undefined) {
      return readinessUnknown(
        `企业微信 API 应答异常（HTTP ${answer.status}），请稍后重试`,
      )
    }
    if (agentErrcode !== 0) {
      return readinessIncomplete([
        readinessIssue(
          ISSUE_CREDENTIALS,
          `WeCom refused the agent query (errcode ${agentErrcode}${errmsgOf(answer.json)}).`,
        ),
      ])
    }
    return readinessReady()
  },
})

export const name = 'im-more-wecom-connector'
export const inject = ['imConnector']

/**
 * Register the `wecom` platform with the IM connector until the plugin is
 * disposed. With no bot of the platform stored, nothing starts.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.imConnector.registerPlatform(platform),
    'imConnector.registerPlatform(wecom)',
  )
}
