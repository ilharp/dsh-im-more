/**
 * Callback authentication and decryption, implemented on `node:crypto`.
 *
 * The platform hands every callback over in one encrypted envelope, and the adapter is the only place that can say
 * whether the bytes came from the platform:
 *
 * - `msg_signature = sha1(sort(token, timestamp, nonce, msg_encrypt).join(''))`, compared in constant time;
 * - `AES-256-CBC` keyed by `Base64_Decode(EncodingAESKey + "=")` with `IV = AESKey[0:16]` and PKCS#7 padding to
 *   **32-byte** blocks (not the usual 16);
 * - the plaintext is `random(16) + msg_len(4, big endian) + msg + receiveid`, and `receiveid` must equal `corpId` for an
 *   application callback.
 *
 * `tests/crypto.spec.ts` proves the three steps against the vectors the platform documents.
 */

import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'

/** Length of the decoded AES key. */
const AES_KEY_BYTES = 32

/** Length of the initialisation vector, which is the first part of the key. */
const IV_BYTES = 16

/** The padding block size this platform uses: 32 bytes, not the 16 of a plain AES-CBC block. */
export const PKCS7_BLOCK_BYTES = 32

/** Length of the random prefix of the plaintext. */
const RANDOM_BYTES = 16

/** Length of the big-endian message length between the random prefix and the message. */
const LENGTH_BYTES = 4

/** One callback payload that could not be decrypted. */
export class WecomCryptoError extends Error {
  constructor(message: string, options: ErrorOptions = {}) {
    super(message, options)
    this.name = 'WecomCryptoError'
  }
}

/**
 * Decode an `EncodingAESKey` into the AES key it stands for.
 *
 * The platform stores the Base64 key without its `=` padding, so the padding is restored before decoding.
 *
 * @param aesKey - the configured 43-character `EncodingAESKey`.
 * @returns the 32-byte AES key.
 * @throws WecomCryptoError when the decoded key is not 32 bytes.
 */
export function aesKeyOf(aesKey: string): Buffer {
  const key = Buffer.from(`${aesKey}=`, 'base64')
  if (key.length !== AES_KEY_BYTES) {
    throw new WecomCryptoError(
      `wecom: the EncodingAESKey decodes to ${key.length} bytes, expected ${AES_KEY_BYTES}`,
    )
  }
  return key
}

/**
 * The `msg_signature` of one callback.
 *
 * The four components are sorted lexicographically as strings and concatenated without a separator, then hashed with
 * SHA-1 and printed as lowercase hex.
 *
 * @param token - the configured callback token.
 * @param timestamp - the `timestamp` the platform sent.
 * @param nonce - the `nonce` the platform sent.
 * @param encrypt - the `echostr` or outer `Encrypt` value the signature covers.
 * @returns the lowercase hexadecimal SHA-1 digest.
 */
export function signatureOf(
  token: string,
  timestamp: string,
  nonce: string,
  encrypt: string,
): string {
  return createHash('sha1')
    .update([token, timestamp, nonce, encrypt].sort().join(''))
    .digest('hex')
}

/**
 * Compare a computed signature with the one the request carried without leaking where they differ.
 *
 * @param expected - the signature computed from the request.
 * @param received - the `msg_signature` parameter, if the request carried one.
 * @returns whether the request signature matches.
 */
export function matchesSignature(
  expected: string,
  received: string | undefined,
): boolean {
  if (received === undefined) return false
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(received, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** One decrypted callback payload: the message XML and the id the key belongs to. */
export interface DecryptedPayload {
  /** The message body, which is itself an `<xml>` document (or the `echostr` plaintext). */
  message: string
  /** `corpId` for an application callback; compared with the configured enterprise id before the body is read. */
  receiveId: string
}

/**
 * Decrypt one callback payload.
 *
 * @param aesKey - the configured `EncodingAESKey`.
 * @param encrypt - the Base64 ciphertext the callback carried.
 * @returns the message and the `receiveid` it was encrypted for.
 * @throws WecomCryptoError when the ciphertext is malformed, the padding is inconsistent, or the announced length
 *   exceeds the plaintext.
 */
export function decryptPayload(
  aesKey: string,
  encrypt: string,
): DecryptedPayload {
  const key = aesKeyOf(aesKey)
  const cipher = Buffer.from(encrypt.trim(), 'base64')
  if (cipher.length === 0 || cipher.length % IV_BYTES !== 0) {
    throw new WecomCryptoError(
      `wecom: the callback ciphertext is ${cipher.length} bytes, which is not a whole number of AES blocks`,
    )
  }
  const decipher = createDecipheriv(
    'aes-256-cbc',
    key,
    key.subarray(0, IV_BYTES),
  )
  decipher.setAutoPadding(false)
  let padded: Buffer
  try {
    padded = Buffer.concat([decipher.update(cipher), decipher.final()])
  } catch (cause) {
    throw new WecomCryptoError(
      'wecom: the callback payload could not be decrypted',
      { cause },
    )
  }
  if (padded.length === 0 || padded.length % PKCS7_BLOCK_BYTES !== 0) {
    throw new WecomCryptoError(
      `wecom: the decrypted payload is ${padded.length} bytes, which is not padded to ${PKCS7_BLOCK_BYTES}-byte blocks`,
    )
  }
  const padding = padded[padded.length - 1]!
  if (padding < 1 || padding > PKCS7_BLOCK_BYTES || padding > padded.length) {
    throw new WecomCryptoError(`wecom: the callback padding byte is ${padding}`)
  }
  const plaintext = padded.subarray(0, padded.length - padding)
  if (plaintext.length < RANDOM_BYTES + LENGTH_BYTES) {
    throw new WecomCryptoError(
      `wecom: the decrypted payload is ${plaintext.length} bytes, shorter than its own header`,
    )
  }
  const length = plaintext.readUInt32BE(RANDOM_BYTES)
  const end = RANDOM_BYTES + LENGTH_BYTES + length
  if (end > plaintext.length) {
    throw new WecomCryptoError(
      `wecom: the decrypted payload announces ${length} bytes of message but carries ${plaintext.length - RANDOM_BYTES - LENGTH_BYTES}`,
    )
  }
  return {
    message: plaintext
      .subarray(RANDOM_BYTES + LENGTH_BYTES, end)
      .toString('utf8'),
    receiveId: plaintext.subarray(end).toString('utf8'),
  }
}
