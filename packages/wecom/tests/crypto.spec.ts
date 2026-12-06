import { createCipheriv, createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  aesKeyOf,
  decryptPayload,
  matchesSignature,
  parseXml,
  PKCS7_BLOCK_BYTES,
  signatureOf,
  WecomCryptoError,
} from '../src/adapter.ts'
import { AES_KEY, CORP_ID, encryptFor } from './mount.ts'

/**
 * The example of the platform's 加解密方案说明: one callback whose signature, ciphertext, plaintext and `receiveid` are
 * all published, so every step of this adapter's authentication can be checked without a network.
 */
const VECTOR = {
  token: 'QDG6eK',
  aesKey: 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C',
  corpId: 'wx5823bf96d3bd56c7',
  timestamp: '1409659813',
  nonce: '1372623149',
  signature: '477715d11cdb4164915debcba66cb864d751f3e6',
  encrypt:
    'RypEvHKD8QQKFhvQ6QleEB4J58tiPdvo+rtK1I9qca6aM/wvqnLSV5zEPeusUiX5L5X/0lWfrf0QADHHhGd3QczcdCUpj911L3vg3W/sYYvuJTs3TUUkSUXxaccAS0qhxchrRYt66wiSpGLYL42aM6A8dTT+6k4aSknmPj48kzJs8qLjvd4Xgpue06DOdnLxAUHzM6+kDZ+HMZfJYuR+LtwGc2hgf5gsijff0ekUNXZiqATP7PF5mZxZ3Izoun1s4zG4LUMnvw2r+KqCKIw+3IQH03v+BCA9nMELNqbSf6tiWSrXJB3LAVGUcallcrw8V2t9EL4EhzJWrQUax5wLVMNS0+rUPA3k22Ncx4XXZS9o0MBH27Bo6BpNelZpS+/uh9KsNlY6bHCmJU9p8g7m3fVKn28H3KDYA5Pl/T8Z1ptDAVe0lXdQ2YoyyH2uyPIGHBZZIs2pDBS8R07+qN+E7Q==',
}

describe('the published signature example', () => {
  it('computes the documented msg_signature', () => {
    expect(
      signatureOf(VECTOR.token, VECTOR.timestamp, VECTOR.nonce, VECTOR.encrypt),
    ).toBe(VECTOR.signature)
  })

  it('decrypts the documented ciphertext to the documented message', async () => {
    const decrypted = decryptPayload(VECTOR.aesKey, VECTOR.encrypt)
    expect(decrypted.message.startsWith('<xml>')).toBe(true)
    expect(decrypted.message.endsWith('</xml>')).toBe(true)
    expect(await parseXml(decrypted.message)).toEqual({
      ToUserName: VECTOR.corpId,
      FromUserName: 'mycreate',
      CreateTime: '1409659813',
      MsgType: 'text',
      Content: 'hello',
      MsgId: '4561255354251345929',
      AgentID: '218',
    })
  })

  it('reads the documented receiveid back', () => {
    expect(decryptPayload(VECTOR.aesKey, VECTOR.encrypt).receiveId).toBe(
      VECTOR.corpId,
    )
  })
})

describe('the key and the padding', () => {
  it('decodes the EncodingAESKey to a 32-byte key', () => {
    const key = aesKeyOf(AES_KEY)
    expect(key).toHaveLength(32)
    expect(key.equals(Buffer.from(`${AES_KEY}=`, 'base64'))).toBe(true)
  })

  it('round-trips a payload whose plaintext is already a whole 32-byte block', () => {
    // 16 random bytes + 4 length bytes + 26 message bytes + the 18-byte corpId is exactly 64 bytes, so the padding is a
    // whole 32-byte block rather than the 16 bytes a plain AES-CBC implementation would add.
    const message = 'abcdefghijklmnopqrstuvwxyz'
    const total = 16 + 4 + message.length + CORP_ID.length
    expect(total % PKCS7_BLOCK_BYTES).toBe(0)
    const decrypt = decryptPayload(
      AES_KEY,
      encryptFor(AES_KEY, CORP_ID, message),
    )
    expect(decrypt.message).toBe(message)
    expect(decrypt.receiveId).toBe(CORP_ID)
  })
})

describe('signature comparison', () => {
  it('accepts an equal signature and rejects a different or shorter one', () => {
    expect(matchesSignature('abc', 'abc')).toBe(true)
    expect(matchesSignature('abc', 'abd')).toBe(false)
    expect(matchesSignature('abc', 'ab')).toBe(false)
    expect(matchesSignature('abc', undefined)).toBe(false)
  })
})

describe('signature composition', () => {
  it('sorts the four components lexicographically before hashing', () => {
    const parts = [VECTOR.token, VECTOR.timestamp, VECTOR.nonce, VECTOR.encrypt]
    const expected = createHash('sha1')
      .update([...parts].sort().join(''))
      .digest('hex')
    expect(
      signatureOf(VECTOR.token, VECTOR.timestamp, VECTOR.nonce, VECTOR.encrypt),
    ).toBe(expected)
    // The same four values in another argument order hash identically: only the sorted concatenation is signed.
    expect(
      signatureOf(VECTOR.nonce, VECTOR.token, VECTOR.encrypt, VECTOR.timestamp),
    ).toBe(VECTOR.signature)
  })
})

describe('tampering', () => {
  /** Seal one plaintext with the platform's key and padding, to build a payload the signature would have come with. */
  function seal(plaintext: Buffer): string {
    const key = Buffer.from(`${AES_KEY}=`, 'base64')
    const padding = 32 - (plaintext.length % 32)
    const padded = Buffer.concat([plaintext, Buffer.alloc(padding, padding)])
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
    cipher.setAutoPadding(false)
    return Buffer.concat([cipher.update(padded), cipher.final()]).toString(
      'base64',
    )
  }

  it('refuses a payload whose announced length exceeds its bytes', () => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(4_096)
    const plaintext = Buffer.concat([
      Buffer.alloc(16),
      length,
      Buffer.from('hello'),
      Buffer.from(CORP_ID),
    ])
    expect(() => decryptPayload(AES_KEY, seal(plaintext))).toThrow(/announces/)
  })

  it('refuses a ciphertext that is not a whole number of AES blocks', () => {
    expect(() =>
      decryptPayload(AES_KEY, Buffer.alloc(20).toString('base64')),
    ).toThrow(WecomCryptoError)
  })

  it('refuses a key that does not decode to 32 bytes', () => {
    expect(() => aesKeyOf('short')).toThrow(WecomCryptoError)
  })
})
