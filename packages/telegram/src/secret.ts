import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Domain-separation label for the derived webhook secret token. Changing it
 * invalidates every already-configured webhook, so treat it as a wire constant.
 */
export const WEBHOOK_SECRET_LABEL =
  'dsh-im-more/telegram/webhook/secret-token/v1'

/**
 * Derive the `secret_token` Telegram echoes in
 * `X-Telegram-Bot-Api-Secret-Token`.
 *
 * The value is an HMAC of a fixed label keyed by the Bot API token: it is
 * stable for one bot, never exposes the token, and stays inside Telegram's
 * 1–256 character `A-Z a-z 0-9 _ -` alphabet because base64url uses that set.
 *
 * @param botToken - the Bot API token (`<bot_id>:<secret>`).
 * @returns a 43-character base64url secret token.
 */
export function deriveWebhookSecret(botToken: string): string {
  return createHmac('sha256', botToken)
    .update(WEBHOOK_SECRET_LABEL)
    .digest('base64url')
}

/**
 * Compare a received secret-token header with the derived value in constant
 * time.
 *
 * @param expected - the derived secret token.
 * @param received - the header value, if the request carried one.
 * @returns whether the header matches.
 */
export function matchesWebhookSecret(
  expected: string,
  received: string | undefined,
): boolean {
  if (received === undefined) return false
  const expectedBytes = Buffer.from(expected)
  const receivedBytes = Buffer.from(received)
  return (
    expectedBytes.length === receivedBytes.length &&
    timingSafeEqual(expectedBytes, receivedBytes)
  )
}
