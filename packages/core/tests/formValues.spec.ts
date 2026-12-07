/** The Add and Edit dialogs check and serialize one draft the same way. */
import { describe, expect, it } from 'vitest'
import type { Translate } from '../src/client/copy.ts'
import {
  fieldProblem,
  fieldProblemText,
  initialValuesOf,
  optionsOf,
  secretsOf,
} from '../src/client/formValues.ts'
import type { PlatformDescriptor, PlatformField } from '../src/shared/fields.ts'

/** Stand-in translator: renders the key and its parameters, so a test reads them. */
const t: Translate = (key, params) =>
  params === undefined ? key : `${key}(${JSON.stringify(params)})`

/** One text field, required unless the test says otherwise. */
function textField(extra: Partial<PlatformField> = {}): PlatformField {
  return {
    key: 'token',
    label: 'Token',
    kind: 'text',
    required: true,
    ...extra,
  }
}

/** A descriptor carrying the fields one test needs. */
function descriptorOf(fields: readonly PlatformField[]): PlatformDescriptor {
  return { id: 'probe', name: 'Probe', intro: '', fields }
}

describe('fieldProblem', () => {
  it('reports a missing required value and accepts a missing optional one', () => {
    expect(fieldProblem(textField(), {})).toEqual({ key: 'validationRequired' })
    expect(fieldProblem(textField(), { token: '   ' })).toEqual({
      key: 'validationRequired',
    })
    expect(fieldProblem(textField({ required: false }), {})).toBeUndefined()
    expect(fieldProblem(textField(), { token: ' value ' })).toBeUndefined()
  })

  it('accepts only non-negative safe integers', () => {
    const field = textField({ kind: 'number' })
    expect(fieldProblem(field, { token: '-1' })).toEqual({
      key: 'validationNumber',
    })
    expect(fieldProblem(field, { token: '1.5' })).toEqual({
      key: 'validationNumber',
    })
    expect(fieldProblem(field, { token: 'abc' })).toEqual({
      key: 'validationNumber',
    })
    expect(fieldProblem(field, { token: '0' })).toBeUndefined()
  })

  it('accepts only http(s) URLs', () => {
    const field = textField({ kind: 'url' })
    expect(fieldProblem(field, { token: 'example.com' })).toEqual({
      key: 'validationUrl',
    })
    expect(fieldProblem(field, { token: 'ftp://example.com' })).toEqual({
      key: 'validationUrl',
    })
    expect(
      fieldProblem(field, { token: 'https://example.com' }),
    ).toBeUndefined()
    expect(
      fieldProblem(field, { token: 'http://127.0.0.1:3000' }),
    ).toBeUndefined()
  })

  it('keeps the descriptor message for a failed pattern', () => {
    const field = textField({
      pattern: { regexp: '^\\d+$', message: 'digits only' },
    })
    expect(fieldProblem(field, { token: '12a' })).toEqual({
      message: 'digits only',
    })
    expect(fieldProblem(field, { token: '12' })).toBeUndefined()
  })

  it('ignores booleans, which cannot be empty or malformed', () => {
    expect(fieldProblem(textField({ kind: 'boolean' }), {})).toBeUndefined()
    expect(
      fieldProblem(textField({ kind: 'boolean', required: false }), {}),
    ).toBeUndefined()
  })
})

describe('fieldProblemText', () => {
  it('fills the field label into the copy this page owns', () => {
    expect(
      fieldProblemText({ key: 'validationRequired' }, textField(), t),
    ).toBe('validationRequired({"label":"Token"})')
  })

  it('shows the descriptor message unchanged', () => {
    expect(fieldProblemText({ message: 'digits only' }, textField(), t)).toBe(
      'digits only',
    )
  })
})

describe('optionsOf', () => {
  it('drops empty values, converts numbers and always keeps booleans', () => {
    const descriptor = descriptorOf([
      { key: 'selfId', label: 'Account', kind: 'text', required: true },
      { key: 'port', label: 'Port', kind: 'number', required: false },
      { key: 'tls', label: 'TLS', kind: 'boolean', required: false },
      {
        key: 'secret',
        label: 'Secret',
        kind: 'text',
        required: true,
        secret: true,
      },
    ])
    expect(
      optionsOf(descriptor, { selfId: ' 42 ', port: ' 8080 ', tls: true }),
    ).toEqual({ selfId: '42', port: 8080, tls: true })
    expect(optionsOf(descriptor, { selfId: '42', tls: false })).toEqual({
      selfId: '42',
      tls: false,
    })
  })
})

describe('secretsOf', () => {
  it('keeps one entry per secret field, empty ones included', () => {
    const descriptor = descriptorOf([
      { key: 'appId', label: 'App id', kind: 'text', required: true },
      {
        key: 'token',
        label: 'Token',
        kind: 'text',
        required: true,
        secret: true,
      },
      {
        key: 'pin',
        label: 'Pin',
        kind: 'text',
        required: false,
        secret: true,
      },
    ])
    expect(secretsOf(descriptor, { token: 'abc' })).toEqual({
      token: 'abc',
      pin: '',
    })
  })
})

describe('initialValuesOf', () => {
  it('seeds the draft from the bot, falling back to each field default', () => {
    const descriptor = descriptorOf([
      { key: 'selfId', label: 'Account', kind: 'text', required: true },
      {
        key: 'port',
        label: 'Port',
        kind: 'number',
        required: false,
        default: 3000,
      },
      {
        key: 'tls',
        label: 'TLS',
        kind: 'boolean',
        required: false,
        default: true,
      },
      { key: 'label', label: 'Label', kind: 'text', required: false },
    ])
    const values = initialValuesOf(descriptor, {
      id: 'bot-1',
      platform: 'probe',
      label: 'probe',
      appId: '42',
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
      options: { selfId: 42, tls: false },
      access: { users: [], chats: [], writable: true },
      state: { kind: 'stopped' },
    })
    expect(values).toEqual({
      selfId: '42',
      port: '3000',
      tls: false,
      label: '',
    })
  })
})
