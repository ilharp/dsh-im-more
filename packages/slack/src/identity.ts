import type { SlackApi } from './request.ts'
import { callApi } from './request.ts'

/** The configured `selfId` and the account the bot token belongs to disagree. */
export class SlackIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SlackIdentityError'
  }
}

/** What `auth.test` reports about the installed app. */
export interface SlackIdentity {
  userId: string
  userName: string
  teamId: string
  teamName: string
  botId?: string
}

/**
 * Compare `auth.test.user_id` with the configured account.
 *
 * The bot user id of a Slack app is not part of its token, so it has to be configured; a mismatch is a configuration
 * error that reconnecting cannot fix, and the id the host keys everything on (`ctx.bots`, `sources.bot`, the intake
 * dedupe key) would be wrong for every message.
 *
 * @param api - the request dependencies.
 * @param selfId - the configured bot user id.
 * @returns the identity of the matching account.
 * @throws SlackIdentityError when the token belongs to another account.
 */
export async function verifyIdentity(
  api: SlackApi,
  selfId: string,
): Promise<SlackIdentity> {
  const answer = await callApi<
    { ok?: boolean } & {
      user_id?: string
      user?: string
      team_id?: string
      team?: string
      bot_id?: string
    }
  >(api, 'authTest')
  const userId = answer.user_id ?? ''
  if (userId !== selfId) {
    throw new SlackIdentityError(
      `slack: selfId is configured as ${selfId} but the bot token belongs to ${userId === '' ? 'an unknown user' : userId}; fix selfId and restart`,
    )
  }
  return {
    userId,
    userName: answer.user ?? '',
    teamId: answer.team_id ?? '',
    teamName: answer.team ?? '',
    ...(answer.bot_id === undefined ? {} : { botId: answer.bot_id }),
  }
}
