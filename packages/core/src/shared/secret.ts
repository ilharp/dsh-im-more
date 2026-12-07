/**
 * The JSON secret every bot of this project stores in the official credential
 * store: `{ v: 1, secret: { <field>: value, … } }`. The official Remote never
 * returns a secret, so the WebUI always edits the full field set and replaces
 * the whole JSON; decoding is strict so a bot whose secret drifted fails loud
 * with an actionable message instead of a cryptic adapter error.
 */
import type { PlatformDescriptor, PlatformField } from './fields.ts'
import { fieldOf, secretFieldsOf } from './fields.ts'

/** Version of the JSON secret format; bump only with a migration plan. */
export const SECRET_JSON_VERSION = 1

/** Decoded values of one bot's secret fields, keyed by field key. */
export type SecretValues = Readonly<Record<string, string>>

/** A secret the connector cannot decode; the message says what is wrong with it. */
export class SecretFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SecretFormatError'
  }
}

/**
 * Encode one bot's secret fields into the JSON the credential store takes.
 * Empty values are omitted; optional fields left empty stay absent.
 * @param descriptor - the platform whose secret fields to encode.
 * @param values - field values keyed by field key; extra keys are ignored.
 * @returns the JSON string.
 */
export function encodeSecretJson(
  descriptor: PlatformDescriptor,
  values: Readonly<Record<string, string>>,
): string {
  const secret: Record<string, string> = {}
  for (const field of secretFieldsOf(descriptor)) {
    const value = values[field.key]
    if (value !== undefined && value.trim() !== '') secret[field.key] = value
  }
  return JSON.stringify({ v: SECRET_JSON_VERSION, secret })
}

/**
 * Decode one bot's stored secret into its field values.
 * @param descriptor - the platform whose secret fields to read.
 * @param secret - the stored secret string.
 * @returns the values of every present field; required-but-absent fields throw.
 * @throws {SecretFormatError} when the JSON is not the format this project
 *   writes: unparseable, wrong version, `secret` not an object, a required
 *   field missing, an unknown field present, or a present value empty.
 */
export function decodeSecretJson(
  descriptor: PlatformDescriptor,
  secret: string,
): SecretValues {
  const name = descriptor.name
  let parsed: unknown
  try {
    parsed = JSON.parse(secret)
  } catch (error) {
    throw new SecretFormatError(
      `The ${name} secret is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SecretFormatError(
      `The ${name} secret is malformed: it must be a JSON object`,
    )
  }
  const record = parsed as Record<string, unknown>
  if (record.v !== SECRET_JSON_VERSION) {
    throw new SecretFormatError(
      `The ${name} secret has an unsupported version (expected v=${SECRET_JSON_VERSION}, found ${JSON.stringify(record.v)}); save the secret again on this page`,
    )
  }
  if (
    typeof record.secret !== 'object' ||
    record.secret === null ||
    Array.isArray(record.secret)
  ) {
    throw new SecretFormatError(
      `The ${name} secret has no "secret" field; save the secret again on this page`,
    )
  }
  const values = record.secret as Record<string, unknown>
  const fields = secretFieldsOf(descriptor)
  const decoded: Record<string, string> = {}
  for (const field of fields) {
    const value = values[field.key]
    if (value === undefined) {
      if (field.required)
        throw new SecretFormatError(
          `The ${name} secret is missing "${field.label}"; save the secret again on this page`,
        )
      continue
    }
    if (typeof value !== 'string') {
      throw new SecretFormatError(
        `The ${name} secret field "${field.label}" is not a string; save the secret again on this page`,
      )
    }
    if (value === '') {
      throw new SecretFormatError(
        `The ${name} secret field "${field.label}" is empty; save the secret again on this page`,
      )
    }
    decoded[field.key] = value
  }
  const known = new Set(fields.map((field) => field.key))
  for (const key of Object.keys(values)) {
    if (!known.has(key))
      throw new SecretFormatError(
        `The ${name} secret carries an unknown field "${key}"; save the secret again on this page`,
      )
  }
  return decoded
}

/**
 * The value of one decoded secret field.
 * @param values - the decoded secret.
 * @param key - the field key.
 * @returns the value, or an empty string when the optional field is absent.
 */
export function secretValue(values: SecretValues, key: string): string {
  return values[key] ?? ''
}

/**
 * Read one decoded secret field as a required value.
 * @param values - the decoded secret.
 * @param descriptor - the platform, for the error message.
 * @param key - the field key.
 * @returns the value.
 * @throws {SecretFormatError} when the field is absent (a descriptor drift the
 *   decoder should have caught).
 */
export function requiredSecretValue(
  values: SecretValues,
  descriptor: PlatformDescriptor,
  key: string,
): string {
  const value = values[key]
  if (value === undefined) {
    const field = fieldOf(descriptor, key)
    throw new SecretFormatError(
      `The ${descriptor.name} secret is missing "${field?.label ?? key}"; save the secret again on this page`,
    )
  }
  return value
}

/** One field the WebUI renders as a secret input. */
export type SecretField = PlatformField & { readonly secret: true }
