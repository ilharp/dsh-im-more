import type { User } from '@deepseek-ai/cordis-plugin-im-core'
import type { AgentGetAnswer } from './internal.ts'

/** Failure to confirm the configured application identity. */
export class WecomIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WecomIdentityError'
  }
}

/**
 * Verify an `agent/get` answer against the configured `AgentID` and turn it into `bot.user`.
 *
 * `bot.id` and `selfId` are fixed at construction, so the application is identified from configuration rather than
 * discovered; this call proves the credentials belong to that application. A mismatch is a configuration error that no
 * retry repairs.
 *
 * @param agentId - the configured `AgentID`.
 * @param answer - the `GET /cgi-bin/agent/get` answer.
 * @returns the bot's own user, with the name and logo the platform reports.
 * @throws WecomIdentityError when the answer names another application.
 */
export function verifyIdentity(agentId: string, answer: AgentGetAnswer): User {
  if (
    answer.agentid === undefined ||
    Number(answer.agentid) !== Number(agentId)
  ) {
    throw new WecomIdentityError(
      `wecom: agentId is ${agentId} but agent/get returned ${String(answer.agentid)}`,
    )
  }
  return {
    id: agentId,
    ...(answer.name === undefined ? {} : { name: answer.name }),
    ...(answer.square_logo_url === undefined
      ? {}
      : { avatar: answer.square_logo_url }),
    isBot: true,
  }
}
