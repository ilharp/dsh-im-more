/** The Slack descriptor: the fields the page renders, their defaults and the host schema generated from them. */
import { describe, expect, it } from 'vitest'
import {
  optionFieldsOf,
  primaryFieldOf,
  secretFieldsOf,
  optionsSchemaOf,
} from 'dsh-im-more/shared'
import type { PlatformShared } from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'

/** A sample that satisfies every declared text pattern of this platform. */
const TEXT_SEED = '12345678901234567890'

/** Options that satisfy every required field of the platform. */
function requiredSeedOf(platform: PlatformShared): Record<string, string> {
  const seed: Record<string, string> = {}
  for (const field of optionFieldsOf(platform)) {
    if (!field.required || field.default !== undefined) continue
    if (field.kind === 'url') seed[field.key] = 'https://example.com'
    else if (field.kind === 'select')
      seed[field.key] = String(field.default ?? field.choices![0]!.value)
    else seed[field.key] = TEXT_SEED
  }
  return seed
}

describe('slack descriptor', () => {
  it('names the platform and gives it a non-empty form', () => {
    expect(descriptor.id).toBe('slack')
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
    expect(secretFieldsOf(descriptor)).toHaveLength(2)
    expect(
      secretFieldsOf(descriptor).every((field) => field.primary !== true),
    ).toBe(true)
  })

  it('generates a schema the page payload satisfies', () => {
    const schema = optionsSchemaOf(descriptor)
    const resolved = schema(requiredSeedOf(descriptor))
    expect(resolved.selfId).toBe(TEXT_SEED)
    expect(resolved.threadScope).toBe('thread')
    expect(() => schema({ selfId: 42 })).toThrow()
    expect(() => schema({})).toThrow()
    expect(() => schema({ selfId: TEXT_SEED, threadScope: 'topic' })).toThrow()
    expect(optionFieldsOf(descriptor).map((field) => field.key)).toEqual([
      'selfId',
      'threadScope',
    ])
  })
})
