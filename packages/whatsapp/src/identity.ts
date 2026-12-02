/**
 * The phone number a bot speaks for.
 *
 * The Cloud API names a number by its Graph id in every path (`POST /{phoneNumberId}/messages`), while the webhook
 * addresses it by `metadata.phone_number_id`. The adapter configures the id (one row per number) and proves on connect
 * that the configured token reaches that number: a token/row mismatch would otherwise surface only on the first send.
 */

import type { User } from '@deepseek-ai/cordis-plugin-im-core'
import type { WhatsAppRequest } from './request.ts'

/** The `GET /{phoneNumberId}` answer fields this adapter reads. */
export interface PhoneNumberInfo {
  id: string
  display_phone_number: string
  verified_name?: string
}

/** Failure to confirm the configured phone number. */
export class WhatsappIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WhatsappIdentityError'
  }
}

/**
 * Read the configured phone number.
 *
 * @param request - the Graph client of the configured number.
 * @param phoneNumberId - the configured Graph id.
 * @returns the number's display name and itself.
 * @throws WhatsappApiError when the token cannot read that number.
 */
export async function fetchPhoneNumber(
  request: WhatsAppRequest,
  phoneNumberId: string,
): Promise<PhoneNumberInfo> {
  return await request.get<PhoneNumberInfo>(
    `/${encodeURIComponent(phoneNumberId)}`,
    { fields: 'display_phone_number,verified_name' },
  )
}

/**
 * Verify a `GET /{phoneNumberId}` answer against the configured id.
 *
 * @param phoneNumberId - the configured Graph id.
 * @param info - the read-back.
 * @returns the Graph id, which is `phoneNumberId`.
 * @throws WhatsappIdentityError when the answer names another number.
 */
export function verifyIdentity(
  phoneNumberId: string,
  info: PhoneNumberInfo,
): string {
  if (info.id !== phoneNumberId) {
    throw new WhatsappIdentityError(
      `whatsapp: phoneNumberId is ${phoneNumberId} but GET /${phoneNumberId} returned ${info.id}`,
    )
  }
  return info.id
}

/**
 * The bot's own platform identity.
 *
 * The display phone number is the only human-readable name the Cloud API gives a business number; `wa_id` is not in
 * any payload, and deriving it from the display form would be a guess.
 *
 * @param info - the verified read-back.
 * @returns the user of `bot.user`.
 */
export function userOf(info: PhoneNumberInfo): User {
  return { id: info.id, name: info.display_phone_number, isBot: true }
}
