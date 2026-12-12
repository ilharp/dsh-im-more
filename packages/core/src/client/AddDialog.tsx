/**
 * The Add bot wizard of the im-more page: choose a platform, fill its fields
 * from the shared metadata (appId, secrets, options), set the answering agent
 * and the initial enabled state, then see the created bot and its setup check.
 * Every platform here connects with credentials the user already has; none
 * offers a scanning flow.
 */
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useCallback, useMemo, useState } from 'react'
import type { PlatformClient } from '../shared/imMore.ts'
import { needsWebServer, primaryFieldOf } from '../shared/fields.ts'
import { encodeSecretJson } from '../shared/secret.ts'
import type { ImMoreActions } from './actions.ts'
import type { Translate } from './copy.ts'
import css from './dialog.module.scss'
import type { ChoiceGroup } from './DialogParts.tsx'
import {
  ChoiceCards,
  ChoiceField,
  DialogFrame,
  Failure,
  PrimaryButton,
  SecondaryButton,
  TextField,
} from './DialogParts.tsx'
import type { DispatchDraft, WorkspaceChoice } from './DispatchFields.tsx'
import {
  DispatchFields,
  dispatchDraft,
  dispatchOf,
  dispatchProblem,
} from './DispatchFields.tsx'
import type { FieldValues } from './formValues.ts'
import {
  fieldProblem,
  fieldProblemText,
  optionsOf,
  secretsOf,
  textOf,
} from './formValues.ts'
import { PlatformIcon } from './PlatformIcon.tsx'
import { Readiness, useReadinessCheck } from './Readiness.tsx'
import type { ImBotView } from './types.ts'

/** The wizard's steps, in order. */
type Step = 'platform' | 'basics' | 'done'

/** Props of {@link AddBotDialog}. */
export interface AddBotDialogProps {
  readonly t: Translate
  readonly actions: Pick<ImMoreActions, 'create' | 'check' | 'dispatchChoices'>
  /** Descriptors of the registered platforms, offered in this order. */
  readonly descriptors: readonly PlatformClient[]
  readonly workspaces: readonly WorkspaceChoice[]
  /** Close the dialog. */
  readonly onClose: () => void
}

/**
 * Walk the user through adding one bot with credentials it already has.
 * @param props - the platforms, the callbacks and the close callback.
 * @returns the open dialog.
 */
export function AddBotDialog({
  t,
  actions,
  descriptors,
  workspaces,
  onClose,
}: AddBotDialogProps) {
  const [step, setStep] = useState<Step>('platform')
  const [platform, setPlatform] = useState('')
  const [name, setName] = useState('')
  const [values, setValues] = useState<FieldValues>({})
  const [touched, setTouched] = useState<Readonly<Record<string, true>>>({})
  const [enabled, setEnabled] = useState(true)
  const [dispatch, setDispatch] = useState<DispatchDraft>(() =>
    dispatchDraft(undefined),
  )
  const [attempted, setAttempted] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<unknown>()
  const [created, setCreated] = useState<ImBotView | undefined>()
  const [check, startCheck] = useReadinessCheck(actions.check)

  const descriptor = descriptors.find((candidate) => candidate.id === platform)
  const problems = useMemo<Readonly<Record<string, string>>>(() => {
    if (descriptor === undefined) return {}
    const found: Record<string, string> = {}
    for (const field of descriptor.fields) {
      const problem = fieldProblem(field, values)
      if (problem !== undefined)
        found[field.key] = fieldProblemText(problem, field, t)
    }
    return found
  }, [descriptor, t, values])
  const valid =
    descriptor !== undefined &&
    Object.keys(problems).length === 0 &&
    name.trim() !== ''

  const setValue = useCallback((key: string, value: string | boolean): void => {
    setValues((current) => ({ ...current, [key]: value }))
  }, [])
  const markTouched = useCallback((key: string): void => {
    setTouched((current) => ({ ...current, [key]: true }))
  }, [])
  const finish = useCallback(
    (bot: ImBotView): void => {
      setCreated(bot)
      setStep('done')
      startCheck(bot.id)
    },
    [startCheck],
  )
  const submit = useCallback(async (): Promise<void> => {
    if (descriptor === undefined) return
    setAttempted(true)
    if (dispatchProblem(dispatch) !== undefined || !valid) return
    setCreating(true)
    setCreateError(undefined)
    try {
      const appId = textOf(values[primaryFieldOf(descriptor).key]).trim()
      finish(
        await actions.create({
          platform: descriptor.id,
          label: name.trim(),
          appId,
          secret: encodeSecretJson(descriptor, secretsOf(descriptor, values)),
          options: optionsOf(descriptor, values),
          enabled,
          access: {
            users: [],
            chats: [],
            writable: true,
            dispatch: dispatchOf(dispatch),
          },
        }),
      )
    } catch (error) {
      setCreateError(error)
    } finally {
      setCreating(false)
    }
  }, [actions, descriptor, dispatch, enabled, finish, name, values, valid])
  const onSubmit = useCallback((): void => {
    void submit()
  }, [submit])
  const close = useCallback((): void => {
    onClose()
  }, [onClose])
  const showPlatform = useCallback((): void => {
    setStep('platform')
  }, [])
  const showBasics = useCallback((): void => {
    setStep('basics')
  }, [])

  switch (step) {
    case 'platform':
      return (
        <DialogFrame
          title={t('addTitle')}
          description={t('addDescription')}
          closeLabel={t('close')}
          onClose={close}
          footer={
            <>
              <SecondaryButton onClick={close}>{t('cancel')}</SecondaryButton>
              <PrimaryButton disabled={platform === ''} onClick={showBasics}>
                {t('next')}
              </PrimaryButton>
            </>
          }
        >
          <ChoiceCards
            label={t('platform')}
            value={platform}
            onChange={setPlatform}
            autofocus
            cards={descriptors.map((item) => ({
              value: item.id,
              title: item.name,
              description: item.intro,
              icon: <PlatformIcon icon={item.icon} className={css.choiceIconImage} />,
            }))}
          />
        </DialogFrame>
      )
    case 'basics': {
      if (descriptor === undefined) return null
      const warnWebServer = needsWebServer(
        descriptor,
        optionsOf(descriptor, values),
      )
      return (
        <DialogFrame
          title={t('basicsTitle', { platform: descriptor.name })}
          closeLabel={t('close')}
          onClose={close}
          footer={
            <>
              <SecondaryButton onClick={showPlatform}>
                {t('back')}
              </SecondaryButton>
              <PrimaryButton
                disabled={!valid || creating}
                busy={creating}
                busyLabel={t('waiting')}
                onClick={onSubmit}
              >
                {t('addBot')}
              </PrimaryButton>
            </>
          }
        >
          <TextField
            label={t('name')}
            value={name}
            onChange={setName}
            placeholder={t('namePlaceholder')}
            autofocus
          />
          {descriptor.fields.map((field) => {
            const problem =
              attempted || touched[field.key] === true
                ? problems[field.key]
                : undefined
            const value = values[field.key]
            if (field.kind === 'boolean') {
              return (
                <Checkbox
                  key={field.key}
                  label={field.label}
                  checked={value === true}
                  onChange={(checked) => {
                    setValue(field.key, checked)
                  }}
                />
              )
            }
            if (field.kind === 'select') {
              const groups: readonly ChoiceGroup[] = [
                {
                  id: field.key,
                  label: '',
                  options: (field.choices ?? []).map((choice) => ({
                    id: choice.value,
                    label: choice.label,
                  })),
                },
              ]
              return (
                <div key={field.key} className={css.field}>
                  <ChoiceField
                    label={field.label}
                    value={textOf(value)}
                    groups={groups}
                    placeholder={
                      field.default === undefined
                        ? t('choose')
                        : String(field.default)
                    }
                    disabled={creating}
                    onChange={(next) => {
                      setValue(field.key, next)
                    }}
                  />
                  {problem === undefined ? null : (
                    <p className={css.problem}>{problem}</p>
                  )}
                  {field.help === undefined ? null : (
                    <p className={css.fieldHelp}>{field.help}</p>
                  )}
                </div>
              )
            }
            return (
              <TextField
                key={field.key}
                label={field.label}
                value={textOf(value)}
                onChange={(next) => {
                  setValue(field.key, next)
                }}
                onBlur={() => {
                  markTouched(field.key)
                }}
                problem={
                  attempted || touched[field.key] === true ? problem : undefined
                }
                placeholder={
                  field.placeholder ??
                  (field.default === undefined
                    ? undefined
                    : String(field.default))
                }
                disabled={creating}
                secret={field.secret === true}
              />
            )
          })}
          {descriptor.helpUrl === undefined ? null : (
            <p className={css.hint}>
              <a
                className={css.issueLink}
                href={descriptor.helpUrl}
                target="_blank"
                rel="noreferrer"
              >
                {t('helpOnPlatform')}
              </a>
            </p>
          )}
          {warnWebServer ? (
            <p className={css.notice} role="status">
              {t('webServerNotice')}
            </p>
          ) : null}
          <p className={css.notice} role="status">
            {t('accessNotice')}
          </p>
          <DispatchFields
            t={t}
            draft={dispatch}
            onChange={setDispatch}
            loadChoices={actions.dispatchChoices}
            workspaces={workspaces}
            showProblem={attempted}
          />
          <Checkbox
            label={t('enableAfterCreate')}
            checked={enabled}
            onChange={setEnabled}
          />
          {createError === undefined ? null : (
            <Failure error={createError} t={t} />
          )}
        </DialogFrame>
      )
    }
    case 'done': {
      /* The done step is only entered with the created bot. */
      if (created === undefined || check === undefined) return null
      return (
        <DialogFrame
          title={t('doneTitle')}
          description={t('doneDescription', { name: created.label })}
          closeLabel={t('close')}
          onClose={onClose}
          footer={<PrimaryButton onClick={onClose}>{t('done')}</PrimaryButton>}
        >
          <div className={css.botCard}>
            <span className={css.botTitle}>
              {created.label}
              <span className={css.platformTag}>
                {descriptors.find((item) => item.id === created.platform)
                  ?.name ?? created.platform}
              </span>
            </span>
            <span className={css.botMeta}>
              {t('appIdValue', { appId: created.appId })}
            </span>
          </div>
          <Readiness check={check} t={t} />
        </DialogFrame>
      )
    }
  }
}
