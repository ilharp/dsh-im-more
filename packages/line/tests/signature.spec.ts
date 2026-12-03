import { describe, expect, it } from 'vitest'
import { matchesSignature, signatureOf } from '../src/signature.ts'

/**
 * The official verification procedure, keyed by known values: `base64(HMAC-SHA256(secret, body))`.
 *
 * The digest is the one Node's own `crypto` produced for these inputs, so a change of algorithm, encoding or key
 * handling fails here instead of being accepted as "the signature matched the signature function".
 */
const SECRET = '1234567890abcdef'
const BODY = '{"destination":"U0123456789abcdef0123456789abcdef","events":[]}'
const DIGEST = 'AY+t2A/FNmUeqHVpr093ANYaz7uOPdEMBBSXPgwFxEI='

describe('webhook signature', () => {
  it('computes the documented base64 HMAC-SHA256 of the raw body', () => {
    expect(signatureOf(SECRET, BODY)).toBe(DIGEST)
  })

  it('has a known digest for an empty body', () => {
    expect(signatureOf('', '')).toBe(
      'thNnmggU2ex3L5XXeMNfxf8Wl8STcVZTxscSFEKSxa0=',
    )
  })

  it('accepts an equal signature only', () => {
    expect(matchesSignature(DIGEST, DIGEST)).toBe(true)
    expect(matchesSignature(DIGEST, `${DIGEST}x`)).toBe(false)
    expect(
      matchesSignature(DIGEST, 'AY+t2A/FNmUeqHVpr093ANYaz7uOPdEMBBSXPgwFxEI'),
    ).toBe(false)
  })

  it('rejects a missing signature', () => {
    expect(matchesSignature(DIGEST, undefined)).toBe(false)
    expect(matchesSignature('', '')).toBe(true)
  })
})
