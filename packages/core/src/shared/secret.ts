/**
 * The JSON secret every bot of this project stores in the official credential
 * store: `{ v: 1, secret: { <field>: value, … } }`. The official Remote never
 * returns a secret, so the WebUI always edits the full field set and replaces
 * the whole JSON; decoding is strict so a bot whose secret drifted fails loud
 * with an actionable Chinese message instead of a cryptic adapter error.
 */
import type { PlatformDescriptor, PlatformField } from './fields.ts'
import { fieldOf, secretFieldsOf } from './fields.ts'

/** Version of the JSON secret format; bump only with a migration plan. */
export const SECRET_JSON_VERSION = 1

/** Decoded values of one bot's secret fields, keyed by field key. */
export type SecretValues = Readonly<Record<string, string>>

/** A secret the connector cannot decode; the message is user-facing Chinese. */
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
      `${name} 的密钥不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SecretFormatError(`${name} 的密钥格式不正确：应为一个 JSON 对象`)
  }
  const record = parsed as Record<string, unknown>
  if (record.v !== SECRET_JSON_VERSION) {
    throw new SecretFormatError(
      `${name} 的密钥版本不受支持（期望 v=${SECRET_JSON_VERSION}，实际 ${JSON.stringify(record.v)}）；请在本页重新保存密钥`,
    )
  }
  if (
    typeof record.secret !== 'object' ||
    record.secret === null ||
    Array.isArray(record.secret)
  ) {
    throw new SecretFormatError(
      `${name} 的密钥缺少 secret 字段；请在本页重新保存密钥`,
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
          `${name} 的密钥缺少「${field.label}」；请在本页重新保存密钥`,
        )
      continue
    }
    if (typeof value !== 'string') {
      throw new SecretFormatError(
        `${name} 的密钥字段「${field.label}」不是字符串；请在本页重新保存密钥`,
      )
    }
    if (value === '') {
      throw new SecretFormatError(
        `${name} 的密钥字段「${field.label}」不能为空；请在本页重新保存密钥`,
      )
    }
    decoded[field.key] = value
  }
  const known = new Set(fields.map((field) => field.key))
  for (const key of Object.keys(values)) {
    if (!known.has(key))
      throw new SecretFormatError(
        `${name} 的密钥包含无法识别的字段「${key}」；请在本页重新保存密钥`,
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
      `${descriptor.name} 的密钥缺少「${field?.label ?? key}」；请在本页重新保存密钥`,
    )
  }
  return value
}

/** One field the WebUI renders as a secret input. */
export type SecretField = PlatformField & { readonly secret: true }
