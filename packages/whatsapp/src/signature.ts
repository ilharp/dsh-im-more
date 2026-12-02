import { createHmac, timingSafeEqual } from 'node:crypto'

/** Header Meta signs a delivery with. */
export const SIGNATURE_HEADER = 'x-hub-signature-256'

/**
 * The `X-Hub-Signature-256` value of one delivery.
 *
 * Meta signs the request body exactly as it arrived, keyed by the App Secret.
 *
 * @param secret - the App Secret.
 * @param body - the raw request body, before any decoding.
 * @returns `sha256=` followed by the hex HMAC-SHA256 of the body.
 */
export function signatureOf(secret: string, body: string | Uint8Array): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

/**
 * Compare two strings without leaking where they differ.
 *
 * Used for the app secret signature and for the subscription token: both are compared against a value the request
 * merely claims to know, so the comparison itself must not become an oracle.
 *
 * @param expected - the value computed from the request.
 * @param received - the value the request carried, if it carried one.
 * @returns whether the two are equal.
 */
export function constantTimeEqual(
  expected: string,
  received: string | undefined,
): boolean {
  if (received === undefined) return false
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(received, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * Whether a delivery carries the signature of `body`.
 *
 * @param secret - the App Secret.
 * @param body - the raw request body.
 * @param received - the header value, if the request carried one.
 * @returns whether the header matches.
 */
export function matchesSignature(
  secret: string,
  body: string,
  received: string | undefined,
): boolean {
  return constantTimeEqual(signatureOf(secret, body), received)
}
