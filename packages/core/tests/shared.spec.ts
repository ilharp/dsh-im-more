/**
 * Field accessors and the webServer predicate, exercised with the fixture
 * descriptors; the structural checks of each platform's metadata live with the
 * platform package that owns it.
 */
import { describe, expect, it } from 'vitest'
import {
  fieldOf,
  needsWebServer,
  optionFieldsOf,
  primaryFieldOf,
  secretFieldsOf,
} from '../src/shared/fields.ts'
import {
  mailDescriptor,
  matrixDescriptor,
  milkyDescriptor,
  onebotDescriptor,
  telegramDescriptor,
} from './descriptors.fixture.ts'

const descriptors = [
  telegramDescriptor,
  onebotDescriptor,
  matrixDescriptor,
  mailDescriptor,
  milkyDescriptor,
]

describe('platform field metadata', () => {
  it('marks the first field primary and only that field', () => {
    for (const descriptor of descriptors) {
      expect(primaryFieldOf(descriptor).primary).toBe(true)
      expect(
        descriptor.fields.filter((field) => field.primary === true),
      ).toHaveLength(1)
      expect(optionFieldsOf(descriptor)).toContainEqual(
        primaryFieldOf(descriptor),
      )
    }
  })

  it('keeps the primary field out of the secret group', () => {
    for (const descriptor of descriptors) {
      expect(
        secretFieldsOf(descriptor).every((field) => field.primary !== true),
      ).toBe(true)
    }
  })

  it('declares every field kind with the values its kind needs', () => {
    for (const descriptor of descriptors) {
      for (const field of descriptor.fields) {
        if (field.kind === 'select')
          expect((field.choices ?? []).length).toBeGreaterThan(0)
        else expect(field.choices).toBeUndefined()
        if (field.default !== undefined && field.kind === 'number')
          expect(typeof field.default).toBe('number')
        if (field.default !== undefined && field.kind === 'boolean')
          expect(typeof field.default).toBe('boolean')
      }
    }
  })

  it('decides whether an option (or the platform) needs the profile webServer', () => {
    expect(needsWebServer(matrixDescriptor, {})).toBe(true)
    expect(needsWebServer(mailDescriptor, {})).toBe(false)
    expect(needsWebServer(onebotDescriptor, { protocol: 'ws-reverse' })).toBe(
      true,
    )
    expect(needsWebServer(onebotDescriptor, { protocol: 'http' })).toBe(true)
    expect(needsWebServer(onebotDescriptor, { protocol: 'ws' })).toBe(false)
    expect(needsWebServer(onebotDescriptor, {})).toBe(true)
  })

  it('resolves fields by key', () => {
    expect(fieldOf(telegramDescriptor, 'token')?.secret).toBe(true)
    expect(fieldOf(telegramDescriptor, 'nope')).toBeUndefined()
  })
})
