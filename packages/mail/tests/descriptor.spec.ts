/** The Mail descriptor: the fields the page renders, their defaults and the host schema generated from them. */
import { describe, expect, it } from 'vitest'
import {
  optionFieldsOf,
  primaryFieldOf,
  secretFieldsOf,
  optionsSchemaOf,
} from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'

/** A value for each required option field, so the smallest valid page payload resolves. */
const SEEDS: Record<string, string | number | boolean> = {
  username: 'user@example.com',
  imapHost: 'imap.example.com',
  smtpHost: 'smtp.example.com',
}

/** The smallest options object the page can submit: one valid value per required option field. */
function requiredSeed(): Record<string, string | number | boolean> {
  const seed: Record<string, string | number | boolean> = {}
  for (const field of optionFieldsOf(descriptor)) {
    if (!field.required) continue
    const value = SEEDS[field.key]
    if (value === undefined)
      throw new Error(
        `descriptor.spec: no seed for required field ${field.key}`,
      )
    seed[field.key] = value
  }
  return seed
}

describe('mail descriptor', () => {
  it('names the platform and gives it a non-empty form', () => {
    expect(descriptor.id).toBe('mail')
    expect(descriptor.name).not.toBe('')
    expect(descriptor.intro).not.toBe('')
    expect(descriptor.fields.length).toBeGreaterThan(0)
    expect(new Set(descriptor.fields.map((field) => field.key)).size).toBe(
      descriptor.fields.length,
    )
  })

  it('marks exactly the first field primary and keeps it out of the secret group', () => {
    const primary = primaryFieldOf(descriptor)
    expect(descriptor.fields[0]).toBe(primary)
    expect(
      descriptor.fields.filter((field) => field.primary === true),
    ).toHaveLength(1)
    expect(
      secretFieldsOf(descriptor).every((field) => field.primary !== true),
    ).toBe(true)
  })

  it('generates a schema that accepts the required seed and applies the declared defaults', () => {
    const schema = optionsSchemaOf(descriptor)
    const resolved = schema(requiredSeed())
    for (const field of descriptor.fields) {
      if (field.default === undefined) continue
      expect(resolved[field.key]).toEqual(field.default)
    }
    expect(optionFieldsOf(descriptor).map((field) => field.key)).toEqual(
      descriptor.fields
        .filter((field) => field.secret !== true)
        .map((field) => field.key),
    )
  })

  it('refuses a payload missing a required option field', () => {
    const schema = optionsSchemaOf(descriptor)
    for (const field of optionFieldsOf(descriptor)) {
      if (!field.required) continue
      const payload = requiredSeed()
      delete payload[field.key]
      expect(() => schema(payload)).toThrow()
    }
  })

  it('refuses option values the declared checks reject', () => {
    const schema = optionsSchemaOf(descriptor)
    for (const field of optionFieldsOf(descriptor)) {
      if (field.pattern !== undefined) {
        expect(() =>
          schema({ ...requiredSeed(), [field.key]: 'not-a-match' }),
        ).toThrow()
      }
      if (field.kind === 'url') {
        expect(() =>
          schema({ ...requiredSeed(), [field.key]: 'not-a-url' }),
        ).toThrow()
      }
      if (field.choices !== undefined) {
        expect(() =>
          schema({ ...requiredSeed(), [field.key]: 'not-a-choice' }),
        ).toThrow()
      }
    }
  })
})
