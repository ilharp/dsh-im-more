/**
 * Localized text of bot states, access, answering agents, readiness issues and
 * Remote failures. Platform names come from the registered descriptors, so a
 * platform package needs no copy here.
 */
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PlatformDescriptor } from '../shared/fields.ts'
import type { ImMoreUiKey, NS } from './locales.ts'
import type { ImBotIssueView, ImBotStateView, ImBotView } from './types.ts'
import { errorCodeOf } from './types.ts'

/** The page's translator. */
export type Translate = TranslateNS<typeof NS>

/** Dictionary key of one failure summary. */
export type FailureKey = Extract<ImMoreUiKey, `error${string}`>

/** A failure as a dialog shows it: a localized summary and, for an unrecognized failure, the Host's description. */
export interface FailureText {
  readonly summary: string
  readonly detail: string | undefined
}

/**
 * Name of one platform.
 * @param descriptor - the platform's registered descriptor.
 * @param platform - the platform id.
 * @returns the descriptor's product name, or the id when no descriptor knows the platform.
 */
export function platformName(
  descriptor: PlatformDescriptor | undefined,
  platform: string,
): string {
  return descriptor?.name ?? platform
}

/**
 * Text and dot of one run state.
 * @param state - the bot's run state.
 * @param t - the page's translator.
 * @returns the state's label and the dot that marks it; a failure's reason is shown separately.
 */
export function stateText(
  state: ImBotStateView,
  t: Translate,
): { label: string; dot: StateDotState } {
  switch (state.kind) {
    case 'stopped':
      return { label: t('stateStopped'), dot: 'idle' }
    case 'unavailable':
      return { label: t('stateUnavailable'), dot: 'warning' }
    case 'conflict':
      return { label: t('stateConflict'), dot: 'error' }
    case 'starting':
      return { label: t('stateStarting'), dot: 'ongoing' }
    case 'failed':
      return { label: t('stateFailed'), dot: 'error' }
    case 'running':
      if (state.status === 'online')
        return { label: t('stateOnline'), dot: 'done' }
      if (state.status === 'offline')
        return { label: t('stateOffline'), dot: 'warning' }
      return { label: t('stateConnecting'), dot: 'ongoing' }
  }
}

/** Who may talk to a bot: everyone, only its owner, or a list of users and chats. */
export type AccessKind = 'anyone' | 'owner' | 'limited'

/**
 * Who may talk to one bot.
 * @param bot - the bot's access and owner.
 * @returns `anyone` without allowlists, `owner` when its owner is the only allowed user, else `limited`.
 */
export function accessKind(
  bot: Pick<ImBotView, 'access' | 'owner'>,
): AccessKind {
  const { users, chats } = bot.access
  if (users.length === 0 && chats.length === 0) return 'anyone'
  if (
    chats.length === 0 &&
    users.length === 1 &&
    bot.owner !== undefined &&
    users[0] === bot.owner
  )
    return 'owner'
  return 'limited'
}

/**
 * Who may talk to one bot, as its row says it.
 * @param bot - the bot.
 * @param t - the page's translator.
 * @returns anyone, only its creator, or only the allowed users and chats.
 */
export function accessText(bot: ImBotView, t: Translate): string {
  switch (accessKind(bot)) {
    case 'anyone':
      return t('accessAnyone')
    case 'owner':
      return t('accessOwner')
    case 'limited':
      return t('accessLimited')
  }
}

/**
 * Which agent answers one bot.
 * @param bot - the bot.
 * @param t - the page's translator.
 * @returns the bot's preset and model, or none.
 */
export function agentText(bot: ImBotView, t: Translate): string {
  const { dispatch } = bot.access
  if (dispatch !== undefined)
    return t('agentOwn', {
      preset: dispatch.agentPreset,
      model: `${dispatch.provider}/${dispatch.model}`,
    })
  return t('agentNone')
}

/**
 * Title of one readiness issue.
 * @param issue - the platform's issue.
 * @param t - the page's translator.
 * @returns localized text for the codes this project documents, else the platform's message.
 */
export function issueText(issue: ImBotIssueView, t: Translate): string {
  switch (issue.code) {
    case 'credentials':
      return t('issueCredentials')
    case 'mismatch':
      return t('issueMismatch')
    case 'config':
      return t('issueConfig')
    default:
      return issue.message
  }
}

/**
 * Summary key of one failed action.
 * @param error - what the action threw.
 * @returns the key of the failure code's summary, or the generic one.
 */
export function failureKey(error: unknown): FailureKey {
  switch (errorCodeOf(error)) {
    case 'imConnector/configuration':
      return 'errorConfiguration'
    case 'imConnector/conflict':
      return 'errorConflict'
    case 'imConnector/not-found':
      return 'errorNotFound'
    case 'imConnector/unavailable':
      return 'errorUnavailable'
    default:
      return 'errorGeneric'
  }
}

/**
 * Text of one failed action.
 * @param error - what the action threw.
 * @param t - the page's translator.
 * @returns the localized summary, with the Host's description only when the failure code is not recognized.
 */
export function failureText(error: unknown, t: Translate): FailureText {
  const key = failureKey(error)
  const detail =
    key === 'errorGeneric' && error instanceof Error && error.message !== ''
      ? error.message
      : undefined
  return { summary: t(key), detail }
}
