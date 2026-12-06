/**
 * Types and accessors of the platform field metadata.
 *
 * One `PlatformDescriptor` per `@im-more` platform drives three consumers from
 * one source: the connector's `options` schema (host), the WebUI forms
 * (browser), and the tests that keep both in step. Scalars only — the official
 * connector snapshot returns scalar options to the browser, and nested values
 * would be dropped on the way.
 */

/** Control the WebUI renders a field with. */
export type FieldKind = 'text' | 'url' | 'number' | 'boolean' | 'select'

/** One option of a `select` field. */
export interface FieldChoice {
  readonly value: string
  readonly label: string
}

/** Optional front-end pre-validation of a text field. */
export interface FieldPattern {
  readonly regexp: string
  readonly message: string
}

/**
 * One field of a platform. Secret fields go into the bot's JSON secret; the
 * rest go into the bot record's scalar `options`.
 */
export interface PlatformField {
  /** Key in the options record; a secret field's key inside the JSON secret. */
  readonly key: string
  /** Chinese label shown in the form. */
  readonly label: string
  readonly kind: FieldKind
  readonly required: boolean
  /** `true` stores the value inside the bot's JSON secret, never in options. */
  readonly secret?: boolean
  /**
   * `true` marks the one field whose value is the official bot record's
   * `appId`. Exactly one field per platform is primary.
   */
  readonly primary?: boolean
  readonly default?: string | number | boolean
  readonly placeholder?: string
  /** One-line explanation under the field. */
  readonly help?: string
  readonly choices?: readonly FieldChoice[]
  /**
   * `select` values that need the profile's inbound `webServer`; the WebUI
   * shows its notice when the chosen value hits one of these.
   */
  readonly needsWebServerWhen?: readonly string[]
  readonly pattern?: FieldPattern
}

/** One `@im-more` platform as both the connector and the WebUI describe it. */
export interface PlatformDescriptor {
  /** Platform registration id, also every bot's `platform`. */
  readonly id: string
  /** Chinese display name. */
  readonly name: string
  /** One-liner in the add wizard's platform list. */
  readonly intro: string
  /** First field is `primary`. */
  readonly fields: readonly PlatformField[]
  /** `true` when any bot of this platform needs the profile's inbound `webServer`. */
  readonly needsWebServer?: boolean
  /** Where the platform hands out credentials. */
  readonly helpUrl?: string
}

/** Field that is the platform's `appId` — the first one, by contract. */
export function primaryFieldOf(descriptor: PlatformDescriptor): PlatformField {
  const field = descriptor.fields[0]
  if (field === undefined || field.primary !== true) {
    throw new Error(
      `platform ${descriptor.id}: the first field must be primary`,
    )
  }
  return field
}

/** Fields whose values go into the JSON secret. */
export function secretFieldsOf(
  descriptor: PlatformDescriptor,
): readonly PlatformField[] {
  return descriptor.fields.filter((field) => field.secret === true)
}

/** Fields whose values go into the bot record's scalar options. */
export function optionFieldsOf(
  descriptor: PlatformDescriptor,
): readonly PlatformField[] {
  return descriptor.fields.filter((field) => field.secret !== true)
}

/** One field by key, or undefined. */
export function fieldOf(
  descriptor: PlatformDescriptor,
  key: string,
): PlatformField | undefined {
  return descriptor.fields.find((field) => field.key === key)
}

/**
 * Whether a chosen `select` value (or the platform itself) needs the profile's
 * inbound `webServer`.
 * @param descriptor - the platform.
 * @param options - the platform's resolved options.
 */
export function needsWebServer(
  descriptor: PlatformDescriptor,
  options: Readonly<Record<string, unknown>>,
): boolean {
  if (descriptor.needsWebServer === true) return true
  return optionFieldsOf(descriptor).some((field) => {
    if (field.needsWebServerWhen === undefined) return false
    return field.needsWebServerWhen.includes(
      String(options[field.key] ?? field.default ?? ''),
    )
  })
}
