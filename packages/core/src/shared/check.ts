/**
 * Readiness-check helpers for the platform connectors: issue constructors and
 * one JSON fetch over the global `fetch`, mapped onto the `ImBotReadiness`
 * shapes the official connector returns to the page.
 *
 * Issue `code`s this project defines; the WebUI translates them to Chinese
 * titles and falls back to the English `message` for anything else:
 *
 * - `credentials` — the platform rejected the credentials.
 * - `mismatch` — the credentials belong to another application than the bot's
 *   `appId`.
 * - `config` — the application exists but is missing a setting the adapter
 *   needs.
 */
import type { ImBotIssue, ImBotReadiness } from '@deepseek-ai/dsh-im-connector'

/** The platform rejected the credentials. */
export const ISSUE_CREDENTIALS = 'credentials'

/** The credentials belong to another application than the bot's `appId`. */
export const ISSUE_MISMATCH = 'mismatch'

/** The application exists but is missing a setting the adapter needs. */
export const ISSUE_CONFIG = 'config'

/** @returns a full readiness report. */
export function readinessReady(): ImBotReadiness {
  return { kind: 'ready' }
}

/**
 * One readiness issue.
 * @param code - one of the `ISSUE_*` codes, or a platform-specific one.
 * @param message - English description for surfaces that do not know the code.
 * @param extra - the items the issue is about and the page that resolves it.
 */
export function readinessIssue(
  code: string,
  message: string,
  extra: { items?: readonly string[]; url?: string } = {},
): ImBotIssue {
  return {
    code,
    message,
    ...(extra.items !== undefined ? { items: [...extra.items] } : {}),
    ...(extra.url !== undefined ? { url: extra.url } : {}),
  }
}

/** @returns an `incomplete` report listing what is missing. */
export function readinessIncomplete(
  issues: readonly ImBotIssue[],
): ImBotReadiness {
  return { kind: 'incomplete', issues: [...issues] }
}

/** @returns an `unknown` report saying why the application cannot be inspected. */
export function readinessUnknown(error: string): ImBotReadiness {
  return { kind: 'unknown', error }
}

/** Result of one JSON request the checks make. */
export interface JsonResponse {
  /** The HTTP status code. */
  readonly status: number
  /** The decoded JSON body; an empty body decodes as `undefined`. */
  readonly json: unknown
}

/**
 * One JSON request of a readiness check. Network failures and non-JSON
 * responses reject, so callers can turn them into `unknown` reports; HTTP
 * error statuses resolve, because several platforms answer useful error JSON.
 * @param url - the endpoint.
 * @param init - `signal` is required; method, headers and body are optional.
 * @returns the status and decoded body.
 */
export async function fetchJson(
  url: string,
  init: {
    signal: AbortSignal
    method?: string
    headers?: Readonly<Record<string, string>>
    body?: string
  },
): Promise<JsonResponse> {
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    ...(init.headers === undefined ? {} : { headers: { ...init.headers } }),
    ...(init.body === undefined ? {} : { body: init.body }),
    signal: init.signal,
  })
  const text = await response.text()
  if (text === '') return { status: response.status, json: undefined }
  try {
    return { status: response.status, json: JSON.parse(text) as unknown }
  } catch (error) {
    throw new Error(
      `The response of ${url} is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}
