/** The options schema generated from a descriptor validates and defaults like the fields say. */
import { describe, expect, it } from 'vitest'
import { optionFieldsOf } from '../src/shared/fields.ts'
import { optionsSchemaOf } from '../src/shared/schema.ts'
import {
  mailDescriptor,
  milkyDescriptor,
  onebotDescriptor,
  telegramDescriptor,
} from './descriptors.fixture.ts'

const descriptors = [
  telegramDescriptor,
  onebotDescriptor,
  mailDescriptor,
  milkyDescriptor,
]

/** A sample that satisfies every declared text pattern of these platforms. */
const TEXT_SEED = '12345678901234567890'
const URL_SEED = 'https://example.com'

/** Options that satisfy every required field of one platform. */
function requiredSeedOf(
  platform: (typeof descriptors)[number],
): Record<string, string> {
  const seed: Record<string, string> = {}
  for (const field of optionFieldsOf(platform)) {
    if (!field.required || field.default !== undefined) continue
    if (field.kind === 'url') seed[field.key] = URL_SEED
    else if (field.kind === 'select')
      seed[field.key] = String(field.default ?? field.choices![0]!.value)
    else seed[field.key] = TEXT_SEED
  }
  return seed
}

describe('options schema', () => {
  it('fills defaults and keeps unknown keys out of the output', () => {
    const resolved = optionsSchemaOf(onebotDescriptor)({ selfId: TEXT_SEED })
    expect(resolved.protocol).toBe('ws-reverse')
    expect(resolved.path).toBe('/onebot')
    expect(resolved.selfId).toBe(TEXT_SEED)
    expect(Object.keys(resolved).sort()).toEqual(['path', 'protocol', 'selfId'])
  })

  it('passes stored values through and applies URL and union validation', () => {
    const schema = optionsSchemaOf(onebotDescriptor)
    expect(
      schema({
        selfId: TEXT_SEED,
        endpoint: 'http://127.0.0.1:3001',
        protocol: 'ws',
      }).endpoint,
    ).toBe('http://127.0.0.1:3001')
    expect(() => schema({ selfId: TEXT_SEED, endpoint: 'not a url' })).toThrow()
    expect(() => schema({ selfId: TEXT_SEED, protocol: 'ftp' })).toThrow()
  })

  it('requires required fields with no default', () => {
    expect(() => optionsSchemaOf(mailDescriptor)({})).toThrow()
    const resolved = optionsSchemaOf(mailDescriptor)({
      username: 'user@example.com',
      imapHost: 'imap.example.com',
      smtpHost: 'smtp.example.com',
    })
    expect(resolved.mailbox).toBe('INBOX')
    expect(() => optionsSchemaOf(milkyDescriptor)({})).toThrow()
  })

  it('validates declared patterns and the loose URL shape', () => {
    const schema = optionsSchemaOf(telegramDescriptor)
    expect(schema({ botId: '123456789' }).botId).toBe('123456789')
    expect(() => schema({ botId: 'abc' })).toThrow()
    expect(
      optionsSchemaOf(milkyDescriptor)({
        selfId: '1',
        endpoint: 'https://mq.example.com',
      }).endpoint,
    ).toBe('https://mq.example.com')
    expect(() =>
      optionsSchemaOf(milkyDescriptor)({
        selfId: '1',
        endpoint: 'mq.example.com',
      }),
    ).toThrow()
  })

  it('carries every non-secret field with a required value or a default', () => {
    for (const platform of descriptors) {
      const resolved = optionsSchemaOf(platform)(requiredSeedOf(platform))
      for (const field of optionFieldsOf(platform)) {
        if (field.required || field.default !== undefined) {
          expect(
            resolved[field.key],
            `${platform.id}.${field.key}`,
          ).toBeDefined()
        }
      }
    }
  })
})
