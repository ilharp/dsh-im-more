/** The Telegram descriptor: the fields the page renders, their defaults and the host schema generated from them. */
import { describe, expect, it } from 'vitest'
import {
  optionFieldsOf,
  primaryFieldOf,
  secretFieldsOf,
  optionsSchemaOf,
} from 'dsh-im-more/shared'
import { descriptor } from '../src/descriptor.ts'

describe('telegram descriptor', () => {
  it('names the platform and gives it a non-empty form', () => {
    expect(descriptor.id).toBe('telegram')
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
    expect(secretFieldsOf(descriptor)).toHaveLength(1)
    expect(secretFieldsOf(descriptor)[0]!.primary).toBeUndefined()
  })

  it('generates a schema the page payload satisfies', () => {
    const schema = optionsSchemaOf(descriptor)
    const resolved = schema({ botId: '123456789' })
    expect(resolved.botId).toBe('123456789')
    expect(resolved.threadScope).toBe('thread')
    expect(() => schema({ botId: 'not-a-number' })).toThrow()
    expect(() => schema({ botId: '123456789', threadScope: 'topic' })).toThrow()
    expect(optionFieldsOf(descriptor).map((field) => field.key)).toEqual([
      'botId',
      'threadScope',
    ])
  })
})
