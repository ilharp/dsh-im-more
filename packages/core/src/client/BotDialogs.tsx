/**
 * The dialogs one stored bot opens from its row: Edit (name, options, access
 * and answering agent), Check setup, Replace secret (every secret field of the
 * platform) and Remove. The access choices and the option fields follow the
 * shared metadata; the access cards copy the official connector page's three
 * choices.
 */
import {
  Checkbox,
  IconUserOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ReactNode } from 'react'
import { useCallback, useMemo, useState } from 'react'
import type { PlatformDescriptor, PlatformField } from '../shared/fields.ts'
import {
  needsWebServer,
  optionFieldsOf,
  primaryFieldOf,
  secretFieldsOf,
} from '../shared/fields.ts'
import { encodeSecretJson } from '../shared/secret.ts'
import type { ImMoreActions } from './actions.ts'
import type { AccessKind, Translate } from './copy.ts'
import { accessKind } from './copy.ts'
import css from './dialog.module.scss'
import type { ChoiceCard, ChoiceGroup } from './DialogParts.tsx'
import {
  ChoiceCards,
  ChoiceField,
  DialogFrame,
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
import type { ReadinessCheck } from './Readiness.tsx'
import { Readiness } from './Readiness.tsx'
import type { ImBotOptions, ImBotUpdateRequest, ImBotView } from './types.ts'

/** Every field's draft value; booleans keep their kind, the rest are strings. */
type FieldValues = Readonly<Record<string, string | boolean>>

/** Props shared by the row dialogs. */
interface RowDialogProps {
  readonly t: Translate
  readonly bot: ImBotView
  readonly onClose: () => void
}

/** Non-boolean draft value as text. */
function textOf(value: string | boolean | undefined): string {
  return typeof value === 'string' ? value : ''
}

/** Whether a field's draft satisfies its requiredness, kind and pattern (the add wizard's rule). */
function fieldProblem(
  field: PlatformField,
  values: FieldValues,
): string | undefined {
  if (field.kind === 'boolean') return undefined
  const text = textOf(values[field.key]).trim()
  if (text === '') return field.required ? `请填写${field.label}` : undefined
  if (field.kind === 'number') {
    const number = Number(text)
    if (!Number.isSafeInteger(number) || number < 0)
      return `${field.label} 必须是不小于 0 的整数`
    return undefined
  }
  if (field.kind === 'url') {
    if (!/^https?:\/\/.+/.test(text))
      return `${field.label} 必须是 http(s) 地址`
    return undefined
  }
  if (
    field.pattern !== undefined &&
    !new RegExp(field.pattern.regexp).test(text)
  )
    return field.pattern.message
  return undefined
}

/** The options record a filled form sends: non-empty scalars only, booleans always. */
function optionsOf(
  descriptor: PlatformDescriptor,
  values: FieldValues,
): ImBotOptions {
  const options: Record<string, string | number | boolean> = {}
  for (const field of optionFieldsOf(descriptor)) {
    const value = values[field.key]
    if (field.kind === 'boolean') {
      options[field.key] = value === true
    } else {
      const text = textOf(value).trim()
      if (text === '') continue
      options[field.key] = field.kind === 'number' ? Number(text) : text
    }
  }
  return options
}

/** The secret values a filled form sends, keyed by field key; empty strings encode as absent. */
function secretsOf(
  descriptor: PlatformDescriptor,
  values: FieldValues,
): Readonly<Record<string, string>> {
  const secret: Record<string, string> = {}
  for (const field of secretFieldsOf(descriptor)) {
    secret[field.key] = textOf(values[field.key])
  }
  return secret
}

/**
 * Draft values of one bot's option fields, as the edit dialog starts them.
 * @param descriptor - the platform.
 * @param bot - the bot whose stored options seed the draft.
 */
function initialValuesOf(
  descriptor: PlatformDescriptor,
  bot: ImBotView,
): FieldValues {
  const values: Record<string, string | boolean> = {}
  for (const field of optionFieldsOf(descriptor)) {
    const stored = bot.options[field.key]
    if (field.kind === 'boolean') {
      values[field.key] =
        typeof stored === 'boolean' ? stored : field.default === true
    } else {
      values[field.key] =
        typeof stored === 'string' || typeof stored === 'number'
          ? String(stored)
          : field.default === undefined
            ? ''
            : String(field.default)
    }
  }
  return values
}

/**
 * The access a choice saves. Agents may always publish into the admitted chats, since the bot's own agent answers
 * through that right; a kept list keeps its users and chats.
 */
function accessOf(
  bot: ImBotView,
  kind: AccessKind,
): Pick<ImBotView['access'], 'users' | 'chats' | 'writable'> {
  switch (kind) {
    case 'owner':
      return {
        users: bot.owner === undefined ? [] : [bot.owner],
        chats: [],
        writable: true,
      }
    case 'anyone':
      return { users: [], chats: [], writable: true }
    case 'limited':
      return {
        users: [...bot.access.users],
        chats: [...bot.access.chats],
        writable: true,
      }
  }
}

/** The owner's avatar, or the person glyph when the platform derives none or it fails to load. */
function OwnerMark({ avatar }: { readonly avatar: string | undefined }) {
  const [failed, setFailed] = useState(false)
  if (avatar === undefined || failed)
    return <IconUserOutlineRegular size={20} />
  return (
    <img
      src={avatar}
      className={css.ownerAvatar}
      alt=""
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => {
        setFailed(true)
      }}
    />
  )
}

/**
 * The access choices of one bot, as the official connector page draws them:
 * only its owner when it has one, everyone, and its current list when it has
 * one neither choice describes.
 */
function accessCards(
  bot: ImBotView,
  t: Translate,
): readonly ChoiceCard<AccessKind>[] {
  const cards: ChoiceCard<AccessKind>[] = []
  if (bot.owner !== undefined) {
    cards.push({
      value: 'owner',
      title: t('accessChoiceOwner'),
      description: t('accessChoiceOwnerDescription'),
      icon: <OwnerMark avatar={bot.ownerAvatar} />,
    })
  }
  cards.push({
    value: 'anyone',
    title: t('accessChoiceAnyone'),
    description: t('accessChoiceAnyoneDescription'),
    icon: <IconUsersOutlineRegular size={20} />,
  })
  if (accessKind(bot) === 'limited') {
    cards.push({
      value: 'limited',
      title: t('accessChoiceKeep'),
      description: t('accessChoiceKeepDescription', {
        users: String(bot.access.users.length),
        chats: String(bot.access.chats.length),
      }),
    })
  }
  return cards
}

/**
 * One platform field as the edit dialog renders it: a checkbox, a choice menu
 * or a text field, with the field's help under it.
 * @param props - the field, the draft and the change callback.
 * @returns the field control.
 */
function FieldControl({
  field,
  values,
  problems,
  touched,
  disabled,
  onChange,
  onLeave,
}: {
  readonly field: PlatformField
  readonly values: FieldValues
  readonly problems: Readonly<Record<string, string>>
  readonly touched: Readonly<Record<string, true>>
  readonly disabled: boolean
  readonly onChange: (key: string, value: string | boolean) => void
  readonly onLeave: (key: string) => void
}): ReactNode {
  const value = values[field.key]
  const problem = touched[field.key] === true ? problems[field.key] : undefined
  if (field.kind === 'boolean') {
    return (
      <div key={field.key} className={css.field}>
        <Checkbox
          label={field.label}
          checked={value === true}
          disabled={disabled}
          onChange={(checked) => {
            onChange(field.key, checked)
          }}
        />
        {field.help === undefined ? null : (
          <p className={css.fieldHelp}>{field.help}</p>
        )}
      </div>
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
          placeholder={field.default === undefined ? '' : String(field.default)}
          disabled={disabled}
          onChange={(next) => {
            onChange(field.key, next)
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
        onChange(field.key, next)
      }}
      onBlur={() => {
        onLeave(field.key)
      }}
      problem={problem}
      placeholder={
        field.placeholder ??
        (field.default === undefined ? undefined : String(field.default))
      }
      disabled={disabled}
      secret={field.secret === true}
    />
  )
}

/**
 * Edit one bot's name, options, access and answering agent; its row's switch
 * turns it on or off. Changing an option restarts the adapter; a failed save
 * keeps the dialog open and reports its outcome as an app-wide notice either
 * way.
 * @param props - the bot, the save callback, the choice reader, the known Workspaces and the close callback.
 * @returns the open dialog.
 */
export function EditBotDialog({
  t,
  bot,
  descriptor,
  onClose,
  save,
  loadChoices,
  workspaces,
}: RowDialogProps & {
  readonly descriptor: PlatformDescriptor | undefined
  readonly save: (id: string, patch: ImBotUpdateRequest) => Promise<boolean>
  readonly loadChoices: ImMoreActions['dispatchChoices']
  readonly workspaces: readonly WorkspaceChoice[]
}) {
  const [name, setName] = useState(bot.label)
  const [values, setValues] = useState<FieldValues>(() =>
    descriptor === undefined ? {} : initialValuesOf(descriptor, bot),
  )
  const [touched, setTouched] = useState<Readonly<Record<string, true>>>({})
  const [access, setAccess] = useState<AccessKind>(() => accessKind(bot))
  const [dispatch, setDispatch] = useState<DispatchDraft>(() =>
    dispatchDraft(bot.access.dispatch),
  )
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const problems = useMemo<Readonly<Record<string, string>>>(() => {
    if (descriptor === undefined) return {}
    const found: Record<string, string> = {}
    // Only the option fields are editable here; the primary id is shown locked and secrets live in their own dialog.
    for (const field of optionFieldsOf(descriptor)) {
      const problem = fieldProblem(field, values)
      if (problem !== undefined) found[field.key] = problem
    }
    return found
  }, [descriptor, values])
  const valid = descriptor === undefined || Object.keys(problems).length === 0
  const closeUnlessSaving = useCallback((): void => {
    if (!saving) onClose()
  }, [onClose, saving])
  const submit = useCallback(async (): Promise<void> => {
    if (descriptor === undefined) return
    setAttempted(true)
    if (dispatchProblem(dispatch) !== undefined || !valid) return
    setSaving(true)
    const initial = initialValuesOf(descriptor, bot)
    const optionsChanged = optionFieldsOf(descriptor).some(
      (field) => values[field.key] !== initial[field.key],
    )
    const patch: {
      label: string
      access: ImBotUpdateRequest['access']
      options?: ImBotOptions
    } = {
      label: name.trim(),
      access: { ...accessOf(bot, access), dispatch: dispatchOf(dispatch) },
    }
    if (optionsChanged) patch.options = optionsOf(descriptor, values)
    const saved = await save(bot.id, patch)
    setSaving(false)
    if (saved) onClose()
  }, [access, bot, descriptor, dispatch, name, onClose, save, values, valid])
  const saveEdit = useCallback((): void => {
    void submit()
  }, [submit])
  if (descriptor === undefined) return null
  const primary = primaryFieldOf(descriptor)
  return (
    <DialogFrame
      title={t('editTitle', { name: bot.label })}
      closeLabel={t('close')}
      onClose={closeUnlessSaving}
      footer={
        <>
          <SecondaryButton disabled={saving} onClick={onClose}>
            {t('cancel')}
          </SecondaryButton>
          <PrimaryButton
            disabled={name.trim() === '' || !valid}
            busy={saving}
            busyLabel={t('waiting')}
            onClick={saveEdit}
          >
            {t('save')}
          </PrimaryButton>
        </>
      }
    >
      <TextField label={t('name')} value={name} onChange={setName} autofocus />
      <TextField
        label={primary.label}
        value={bot.appId}
        disabled
        onChange={() => {}}
      />
      {optionFieldsOf(descriptor).length === 0 ? null : (
        <section className={css.section} aria-label={t('optionsSection')}>
          <h3 className={css.sectionTitle}>{t('optionsSection')}</h3>
          {optionFieldsOf(descriptor).map((field) => (
            <FieldControl
              key={field.key}
              field={field}
              values={values}
              problems={problems}
              touched={touched}
              disabled={saving}
              onChange={(key, value) => {
                setValues((current) => ({ ...current, [key]: value }))
              }}
              onLeave={(key) => {
                setTouched((current) => ({ ...current, [key]: true }))
              }}
            />
          ))}
          <p className={css.hint}>{t('optionsRestartHint')}</p>
        </section>
      )}
      <section className={css.section} aria-label={t('access')}>
        <h3 className={css.sectionTitle}>{t('access')}</h3>
        <ChoiceCards
          label={t('access')}
          value={access}
          onChange={setAccess}
          cards={accessCards(bot, t)}
        />
      </section>
      <DispatchFields
        t={t}
        draft={dispatch}
        onChange={setDispatch}
        loadChoices={loadChoices}
        workspaces={workspaces}
        showProblem={attempted}
      />
    </DialogFrame>
  )
}

/**
 * Show whether one bot's application is set up; the page starts the check when it opens the dialog.
 * @param props - the bot, the running check, its restart and the close callback.
 * @returns the open dialog.
 */
export function CheckBotDialog({
  t,
  bot,
  onClose,
  check,
  onRetry,
}: RowDialogProps & {
  readonly check: ReadinessCheck
  readonly onRetry: () => void
}) {
  return (
    <DialogFrame
      title={t('checkTitle', { name: bot.label })}
      closeLabel={t('close')}
      onClose={onClose}
      footer={
        <>
          <SecondaryButton
            disabled={check.kind === 'checking'}
            onClick={onRetry}
          >
            {t('retry')}
          </SecondaryButton>
          <PrimaryButton onClick={onClose}>{t('done')}</PrimaryButton>
        </>
      }
    >
      <Readiness check={check} t={t} />
    </DialogFrame>
  )
}

/**
 * Replace one bot's whole JSON secret: every secret field of its platform,
 * empty at first, replaced as one group on submit.
 * @param props - the bot, the replace callback and the close callback.
 * @returns the open dialog.
 */
export function SecretDialog({
  t,
  bot,
  descriptor,
  onClose,
  replaceSecret,
}: RowDialogProps & {
  readonly descriptor: PlatformDescriptor | undefined
  readonly replaceSecret: ImMoreActions['replaceSecret']
}) {
  const fields = descriptor === undefined ? [] : secretFieldsOf(descriptor)
  const [values, setValues] = useState<FieldValues>({})
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const problems = useMemo<Readonly<Record<string, string>>>(() => {
    const found: Record<string, string> = {}
    for (const field of fields) {
      const problem = fieldProblem(field, values)
      if (problem !== undefined) found[field.key] = problem
    }
    return found
  }, [fields, values])
  const valid = fields.every(
    (field) => fieldProblem(field, values) === undefined,
  )
  const closeUnlessSaving = useCallback((): void => {
    if (!saving) onClose()
  }, [onClose, saving])
  const submit = useCallback((): void => {
    if (descriptor === undefined) return
    setAttempted(true)
    if (!valid) return
    setSaving(true)
    void replaceSecret(
      bot.id,
      encodeSecretJson(descriptor, secretsOf(descriptor, values)),
    ).then((saved) => {
      setSaving(false)
      if (saved) onClose()
    })
  }, [bot.id, descriptor, onClose, replaceSecret, values, valid])
  if (descriptor === undefined) return null
  const warnWebServer = needsWebServer(descriptor, bot.options)
  return (
    <DialogFrame
      title={t('secretTitle', { name: bot.label })}
      description={t('secretDescription')}
      closeLabel={t('close')}
      onClose={closeUnlessSaving}
      footer={
        <>
          <SecondaryButton disabled={saving} onClick={onClose}>
            {t('cancel')}
          </SecondaryButton>
          <PrimaryButton
            disabled={!valid}
            busy={saving}
            busyLabel={t('waiting')}
            onClick={submit}
          >
            {t('save')}
          </PrimaryButton>
        </>
      }
    >
      {fields.map((field) => {
        const problem = attempted ? problems[field.key] : undefined
        const value = values[field.key]
        if (field.kind === 'boolean') return null
        return (
          <TextField
            key={field.key}
            label={`${field.label}${field.required ? '' : '（可留空）'}`}
            value={textOf(value)}
            onChange={(next) => {
              setValues((current) => ({ ...current, [field.key]: next }))
            }}
            problem={problem}
            placeholder={field.placeholder}
            secret
            disabled={saving}
          />
        )
      })}
      {warnWebServer ? (
        <p className={css.notice} role="status">
          {t('webServerNotice')}
        </p>
      ) : null}
    </DialogFrame>
  )
}

/**
 * Confirm removing one bot. The removal starts when the dialog closes, and its outcome is an app-wide notice.
 * @param props - the bot, the confirm callback and the close callback.
 * @returns the open dialog.
 */
export function RemoveBotDialog({
  t,
  bot,
  onClose,
  onConfirm,
}: RowDialogProps & { readonly onConfirm: () => void }) {
  const confirm = useCallback((): void => {
    onClose()
    onConfirm()
  }, [onClose, onConfirm])
  return (
    <DialogFrame
      title={t('removeTitle', { name: bot.label })}
      description={t('removeDescription')}
      closeLabel={t('close')}
      onClose={onClose}
      footer={
        <>
          <SecondaryButton onClick={onClose}>{t('cancel')}</SecondaryButton>
          <PrimaryButton danger onClick={confirm}>
            {t('remove')}
          </PrimaryButton>
        </>
      }
    />
  )
}
