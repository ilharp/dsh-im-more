/**
 * The `options` schema of one platform, generated from its field metadata.
 *
 * The official connector calls this schema against the bot's stored options
 * before every adapter start, so the generated schema is the single source of
 * host-side validation: kinds, defaults, requiredness, URL and pattern checks
 * all follow the descriptor. Secret fields never appear here — they live in
 * the JSON secret and are decoded by `decodeSecretJson`.
 */
import z from '@deepseek-ai/schemastery'
import type { PlatformDescriptor, PlatformField } from './fields.ts'
import { optionFieldsOf } from './fields.ts'

/** Resolved scalar options of one platform's bot, as `adapterConfig` reads them. */
export type ResolvedPlatformOptions = Readonly<
  Record<string, string | number | boolean>
>

/** One schema node for a scalar field, before requiredness and defaults attach. */
function scalarSchemaOf(field: PlatformField): z {
  switch (field.kind) {
    case 'text':
      return z.string()
    // role('url') is renderer metadata; the pattern is the actual host-side check. Platform-specific
    // requirements (https-only callbacks, loopback endpoints) stay with each connector's mapping.
    case 'url':
      return z
        .string()
        .role('url')
        .pattern(/^https?:\/\/\S+$/)
    case 'number':
      return z.natural()
    case 'boolean':
      return z.boolean()
    case 'select': {
      const values = (field.choices ?? []).map((choice) => choice.value)
      if (values.length === 0)
        throw new Error(`field ${field.key}: a select field requires choices`)
      return z.union(values)
    }
  }
}

/** One field's schema with its requiredness, default, pattern and description attached. */
function fieldSchemaOf(field: PlatformField): z {
  let schema: z = scalarSchemaOf(field)
  if (field.kind === 'text' && field.pattern !== undefined) {
    schema = (schema as z<string>).pattern(new RegExp(field.pattern.regexp))
  }
  if (field.default !== undefined) schema = schema.default(field.default)
  else if (field.required) schema = schema.required()
  const description =
    field.help === undefined ? field.label : `${field.label}。${field.help}`
  return schema.description(description)
}

/**
 * Build the platform's options schema from its descriptor.
 * @param descriptor - the platform whose non-secret fields to encode.
 * @returns the schema the `ImConnectorPlatform.options` slot takes.
 */
export function optionsSchemaOf(
  descriptor: PlatformDescriptor,
): z<Record<string, unknown>, ResolvedPlatformOptions> {
  const dict: Record<string, z> = {}
  for (const field of optionFieldsOf(descriptor)) {
    dict[field.key] = fieldSchemaOf(field)
  }
  // The mapped object type carries `& Dict` noise the connector seam does not need; the generated
  // runtime schema validates the same value either way.
  return z.object(dict)
}
