/** Encode and strict decode of the JSON secret a bot stores in the official credential store. */
import { describe, expect, it } from 'vitest'
import {
  decodeSecretJson,
  encodeSecretJson,
  requiredSecretValue,
  SecretFormatError,
  secretValue,
} from '../src/shared/secret.ts'
import { onebotDescriptor, telegramDescriptor } from './descriptors.fixture.ts'

const telegram = telegramDescriptor
const onebot = onebotDescriptor

describe('secret JSON', () => {
  it('encodes secret fields only, dropping empty values', () => {
    const json = encodeSecretJson(onebot, {
      token: 'tok',
      signature: '',
      selfId: 'nope',
    })
    expect(JSON.parse(json)).toEqual({ v: 1, secret: { token: 'tok' } })
  })

  it('decodes a written secret', () => {
    const values = decodeSecretJson(
      telegram,
      encodeSecretJson(telegram, { token: 't1', botId: '1' }),
    )
    expect(secretValue(values, 'token')).toBe('t1')
    expect(secretValue(values, 'absent')).toBe('')
  })

  it('reads a required field or refuses', () => {
    const values = decodeSecretJson(
      telegram,
      encodeSecretJson(telegram, { token: 't1' }),
    )
    expect(requiredSecretValue(values, telegram, 'token')).toBe('t1')
    expect(() => requiredSecretValue(values, telegram, 'nope')).toThrow(
      SecretFormatError,
    )
  })

  it('refuses unparseable JSON, wrong versions and non-object secrets', () => {
    for (const secret of [
      '{',
      '{"v":2,"secret":{}}',
      '{"secret":{}}',
      '{"v":1,"secret":"x"}',
      'null',
      '[]',
    ]) {
      expect(() => decodeSecretJson(telegram, secret)).toThrow(
        SecretFormatError,
      )
    }
  })

  it('refuses missing required fields, extra fields, non-strings and empty values', () => {
    expect(() => decodeSecretJson(telegram, '{"v":1,"secret":{}}')).toThrow(
      /Bot Token/,
    )
    expect(() =>
      decodeSecretJson(telegram, '{"v":1,"secret":{"token":"t","extra":"x"}}'),
    ).toThrow(/unknown field/)
    expect(() =>
      decodeSecretJson(telegram, '{"v":1,"secret":{"token":5}}'),
    ).toThrow(/is not a string/)
    expect(() =>
      decodeSecretJson(telegram, '{"v":1,"secret":{"token":""}}'),
    ).toThrow(/is empty/)
  })

  it('accepts an empty secret object when every secret field is optional', () => {
    expect(decodeSecretJson(onebot, '{"v":1,"secret":{}}')).toEqual({})
  })
})
