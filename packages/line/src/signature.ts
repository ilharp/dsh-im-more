import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * The `x-line-signature` value of one webhook request.
 *
 * LINE signs the request body exactly as it arrived, keyed by the channel secret.
 *
 * @param secret - the channel secret.
 * @param body - the raw request body, before any decoding.
 * @returns base64 of `HMAC-SHA256(secret, body)`.
 */
export function signatureOf(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('base64')
}

/**
 * Compare a received signature with the computed one without leaking where they differ.
 *
 * @param expected - the signature computed from the body.
 * @param received - the header value, if the request carried one.
 * @returns whether the header matches.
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
