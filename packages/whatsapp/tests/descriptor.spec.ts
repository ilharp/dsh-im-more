/** The WhatsApp descriptor: the fields the page renders, their defaults and the host schema generated from them. */
import { describe, expect, it } from 'vitest'
import type { PlatformField } from 'dsh-im-more/shared'
import {
  optionFieldsOf,
  optionsSchemaOf,
  primaryFieldOf,
  secretFieldsOf,
} from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'

/** A value the page could have written into one option field. */
function seedOf(field: PlatformField): string | number | boolean {
  if (field.default !== undefined) return field.default
  switch (field.kind) {
    case 'boolean':
      return true
    case 'number':
      return 1
    case 'url':
      return 'https://example.com'
    case 'select':
      return field.choices?.[0]?.value ?? ''
    case 'text':
      return '1'
  }
}

/** The options a bot of this platform needs, one value per required non-secret field. */
function requiredSeed(): Record<string, string | number | boolean> {
  const seed: Record<string, string | number | boolean> = {}
  for (const field of optionFieldsOf(descriptor)) {
    if (field.required) seed[field.key] = seedOf(field)
  }
  return seed
}

describe('whatsapp descriptor', () => {
  it('names the platform and gives it a non-empty form', () => {
    expect(descriptor.id).toBe('whatsapp')
    expect(descriptor.name).not.toBe('')
    expect(descriptor.intro).not.toBe('')
    expect(descriptor.fields.length).toBeGreaterThan(0)
    expect(new Set(descriptor.fields.map((field) => field.key)).size).toBe(
      descriptor.fields.length,
    )
    expect(descriptor.fields.every((field) => field.label !== '')).toBe(true)
  })

  it('marks exactly the first field primary and keeps it out of the secret group', () => {
    const primary = primaryFieldOf(descriptor)
    expect(descriptor.fields[0]).toBe(primary)
    expect(
      descriptor.fields.filter((field) => field.primary === true),
    ).toHaveLength(1)
    expect(secretFieldsOf(descriptor).length).toBeGreaterThan(0)
    expect(
      secretFieldsOf(descriptor).every((field) => field.primary === undefined),
    ).toBe(true)
    expect(
      optionFieldsOf(descriptor).some((field) => field.secret === true),
    ).toBe(false)
  })

  it('generates a schema the page payload satisfies, with every default filled in', () => {
    const schema = optionsSchemaOf(descriptor)
    const seed = requiredSeed()
    const resolved = schema(seed)
    for (const field of optionFieldsOf(descriptor)) {
      if (field.required) expect(resolved[field.key]).toEqual(seed[field.key])
      else if (field.default !== undefined)
        expect(resolved[field.key]).toEqual(field.default)
    }
  })

  it('refuses a payload that drops a required option', () => {
    const schema = optionsSchemaOf(descriptor)
    for (const field of optionFieldsOf(descriptor).filter(
      (field) => field.required,
    )) {
      const seed = requiredSeed()
      delete seed[field.key]
      expect(() => schema(seed)).toThrow()
    }
  })

  it('refuses a value the field metadata rejects', () => {
    const schema = optionsSchemaOf(descriptor)
    const seed = requiredSeed()
    for (const field of optionFieldsOf(descriptor)) {
      if (field.kind === 'url')
        expect(() => schema({ ...seed, [field.key]: 'not a url' })).toThrow()
      if (field.kind === 'text' && field.pattern !== undefined) {
        expect(() => schema({ ...seed, [field.key]: '!invalid!' })).toThrow()
      }
    }
  })
})
