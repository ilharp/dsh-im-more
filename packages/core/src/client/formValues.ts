/**
 * Draft values of the Add and Edit dialogs: reading a draft as text, checking it
 * against the platform's field descriptors, and turning it into the options and
 * secret records the Remote takes. Both dialogs share these rules, so a field
 * is checked the same way wherever it is edited.
 */
import type { PlatformDescriptor, PlatformField } from '../shared/fields.ts'
import { optionFieldsOf, secretFieldsOf } from '../shared/fields.ts'
import type { Translate } from './copy.ts'
import type { ImBotOptions, ImBotView } from './types.ts'

/** Every field's draft value; booleans keep their kind, the rest are strings. */
export type FieldValues = Readonly<Record<string, string | boolean>>

/**
 * Why one draft value cannot be sent: copy this page owns (a dictionary key its
 * field label fills in), or the message the platform's descriptor carries.
 */
export type FieldProblem =
  | {
      readonly key: 'validationRequired' | 'validationNumber' | 'validationUrl'
    }
  | { readonly message: string }

/**
 * A draft value as text.
 * @param value - the draft value.
 * @returns the value when it is a string, else the empty string.
 */
export function textOf(value: string | boolean | undefined): string {
  return typeof value === 'string' ? value : ''
}

/**
 * Whether one field's draft satisfies its requiredness, kind and pattern.
 * @param field - the descriptor field to check.
 * @param values - the dialog's draft.
 * @returns why the value cannot be sent, or undefined when it can.
 */
export function fieldProblem(
  field: PlatformField,
  values: FieldValues,
): FieldProblem | undefined {
  if (field.kind === 'boolean') return undefined
  const text = textOf(values[field.key]).trim()
  if (text === '') {
    return field.required ? { key: 'validationRequired' } : undefined
  }
  if (field.kind === 'number') {
    const number = Number(text)
    if (!Number.isSafeInteger(number) || number < 0)
      return { key: 'validationNumber' }
    return undefined
  }
  if (field.kind === 'url') {
    if (!/^https?:\/\/.+/.test(text)) return { key: 'validationUrl' }
    return undefined
  }
  if (
    field.pattern !== undefined &&
    !new RegExp(field.pattern.regexp).test(text)
  )
    return { message: field.pattern.message }
  return undefined
}

/**
 * Text of one problem, as the dialog shows it under the field.
 * @param problem - the problem the check found.
 * @param field - the field it is about, for the label the copy takes.
 * @param t - the page's translator.
 * @returns the localized problem, or the descriptor's own message.
 */
export function fieldProblemText(
  problem: FieldProblem,
  field: PlatformField,
  t: Translate,
): string {
  if ('message' in problem) return problem.message
  return t(problem.key, { label: field.label })
}

/**
 * The options record a filled form sends.
 * @param descriptor - the platform whose option fields to collect.
 * @param values - the dialog's draft.
 * @returns the non-empty scalar options, plus every boolean.
 */
export function optionsOf(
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

/**
 * The secret values a filled form sends.
 * @param descriptor - the platform whose secret fields to collect.
 * @param values - the dialog's draft.
 * @returns the values keyed by field key; empty strings encode as absent.
 */
export function secretsOf(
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
 * @param descriptor - the platform whose option fields to seed.
 * @param bot - the bot whose stored options fill the draft.
 * @returns the draft, with each field's default where the bot stores nothing.
 */
export function initialValuesOf(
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
