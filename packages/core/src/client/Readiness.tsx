/** The readiness of one bot's platform application, as the done step and the Check dialog show it. */
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useRef, useState } from 'react'
import type { Translate } from './copy.ts'
import { failureText, issueText } from './copy.ts'
import css from './dialog.module.scss'
import type { ImBotId, ImBotReadinessView } from './types.ts'

/** One readiness check as a dialog holds it. */
export type ReadinessCheck =
  | { readonly kind: 'checking' }
  | { readonly kind: 'done'; readonly readiness: ImBotReadinessView }
  | { readonly kind: 'failed'; readonly error: unknown }

/**
 * Run readiness checks for a dialog: each start supersedes the previous check, and unmounting aborts the running one.
 * @param check - the page's check callback.
 * @returns the latest check, or undefined before the first start, and the function that starts one.
 */
export function useReadinessCheck(
  check: (id: ImBotId, signal: AbortSignal) => Promise<ImBotReadinessView>,
): readonly [ReadinessCheck | undefined, (id: ImBotId) => void] {
  const [state, setState] = useState<ReadinessCheck | undefined>()
  const running = useRef<AbortController | undefined>(undefined)
  useEffect(
    () => () => {
      running.current?.abort()
    },
    [],
  )
  const start = (id: ImBotId): void => {
    running.current?.abort()
    const controller = new AbortController()
    running.current = controller
    setState({ kind: 'checking' })
    check(id, controller.signal).then(
      (readiness) => {
        if (!controller.signal.aborted) setState({ kind: 'done', readiness })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ kind: 'failed', error })
      },
    )
  }
  return [state, start]
}

/**
 * Render one readiness check: checking, ready, the issues with their fix links, or why it could not be checked.
 * @param props.check - the check.
 * @param props.t - the page's translator.
 * @returns the readiness block.
 */
export function Readiness({
  check,
  t,
}: {
  readonly check: ReadinessCheck
  readonly t: Translate
}) {
  switch (check.kind) {
    case 'checking':
      return (
        <p className={css.readinessLine} role="status">
          <StateDot state="ongoing" className={css.readinessDot} />
          {t('checking')}
        </p>
      )
    case 'failed':
      return (
        <p className={css.readinessLine} role="status">
          <StateDot state="warning" className={css.readinessDot} />
          {t('readinessUnknown', {
            error: failureText(check.error, t).summary,
          })}
        </p>
      )
    case 'done': {
      const { readiness } = check
      if (readiness.kind === 'ready')
        return (
          <p className={css.readinessLine} role="status">
            <StateDot state="done" className={css.readinessDot} />
            {t('ready')}
          </p>
        )
      if (readiness.kind === 'unknown') {
        return (
          <p className={css.readinessLine} role="status">
            <StateDot state="warning" className={css.readinessDot} />
            {t('readinessUnknown', { error: readiness.error })}
          </p>
        )
      }
      return (
        <div className={css.readiness}>
          <p className={css.readinessLine} role="status">
            <StateDot state="warning" className={css.readinessDot} />
            {t('issues')}
          </p>
          <ul className={css.issues} aria-label={t('issues')}>
            {readiness.issues.map((issue, index) => (
              <li key={`${issue.code}:${String(index)}`} className={css.issue}>
                <span>{issueText(issue, t)}</span>
                {issue.items !== undefined && issue.items.length > 0 ? (
                  <span className={css.issueItems}>
                    {issue.items.join('、')}
                  </span>
                ) : null}
                {issue.url === undefined || !isOpenable(issue.url) ? null : (
                  <a
                    className={css.issueLink}
                    href={issue.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('resolve')}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )
    }
  }
}

/**
 * Whether the browser may open the page: https anywhere, http only on a loopback host.
 * @param url - the page the platform named.
 */
function isOpenable(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:') return true
    if (parsed.protocol === 'http:') {
      return (
        ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
        parsed.hostname.startsWith('127.')
      )
    }
    return false
  } catch {
    return false
  }
}
