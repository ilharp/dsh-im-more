/**
 * Outbound hooks: the send pipeline's payload, deletion, member reads, message reads and reactions.
 *
 * Slack publishes a text part with `chat.postMessage` and an attachment with `files.completeUploadExternal`; there is
 * no edit (the adapter does not implement `editPayload`), so the core's `edit` degrades to recall-and-resend.
 */

import { PlatformError } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  InboundMessage,
  MembersPage,
  MessageHandle,
  MessageRef,
  SendContext,
  SentPart,
  Target,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { SlackBot } from './bot.ts'
import { decodeMessage } from './decode.ts'
import type { SlackMessageLike, SlackReferrer } from './decode.ts'
import { callApi, finishUpload } from './request.ts'
import type { SlackApi, SlackParams } from './request.ts'
import type { SlackPayload } from './modes/shared.ts'

/** Everything the send hooks need from the adapter. */
export interface SlackSendDeps {
  readonly api: SlackApi
  /** `team_id` of the installation, recorded in `SentPart.referrer`. */
  readonly teamId: string | undefined
}

/** One member of the workspace, as `users.list` reports it. */
interface SlackMember {
  id?: string
  name?: string
  real_name?: string
  is_bot?: boolean
  deleted?: boolean
  profile?: { display_name?: string }
}

/** The message timestamp of one share of a file, per channel. */
function sharedTs(shares: unknown, channel: string): string | undefined {
  const buckets =
    typeof shares === 'object' && shares !== null
      ? (shares as Record<string, unknown>)
      : {}
  for (const bucketName of ['public', 'private', 'ims']) {
    const bucket = buckets[bucketName]
    if (typeof bucket !== 'object' || bucket === null) continue
    const entries = (bucket as Record<string, unknown>)[channel]
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) continue
      const ts = (entry as { ts?: unknown }).ts
      if (typeof ts === 'string' && ts !== '') return ts
    }
  }
  return undefined
}

/** Milliseconds of one Slack timestamp. */
function millisecondsOf(ts: string): number {
  const seconds = Number(ts)
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : Date.now()
}

/**
 * Send one serialized payload.
 * @param deps - the request dependencies.
 * @param payload - the mode's request data.
 * @param _target - the target chat, already carried by the payload.
 * @param _ctx - part index and quote, already resolved by `serialize`.
 * @returns the published part.
 */
export async function sendPayload(
  deps: SlackSendDeps,
  payload: SlackPayload,
  _target: Target,
  _ctx: SendContext,
): Promise<SentPart> {
  const referrer = (channel: string, ts: string): SlackReferrer => ({
    channel,
    ts,
    ...(payload.threadTs === undefined ? {} : { threadTs: payload.threadTs }),
    ...(deps.teamId === undefined ? {} : { team: deps.teamId }),
  })

  if (payload.kind === 'file') {
    const files = await finishUpload(
      deps.api,
      [{ id: payload.fileId, title: payload.name }],
      payload.channel,
      payload.threadTs,
    )
    const file = files[0]
    if (file === undefined) {
      throw new PlatformError(
        'invalid',
        'slack files.completeUploadExternal answered without the shared file',
        { published: 'unknown' },
      )
    }
    const ts = sharedTs(file.shares, payload.channel)
    if (ts === undefined) {
      throw new PlatformError(
        'invalid',
        'slack files.completeUploadExternal answered without a message timestamp for the channel',
        { published: 'unknown' },
      )
    }
    return {
      id: ts,
      kind: 'file',
      time: file.created === undefined ? Date.now() : file.created * 1000,
      thread: { id: payload.threadTs ?? ts },
      referrer: referrer(payload.channel, ts),
    }
  }

  const answer = await callApi<
    { ok?: boolean } & { channel?: string; ts?: string }
  >(deps.api, 'chatPostMessage', {
    channel: payload.channel,
    text: payload.text,
    ...(payload.threadTs === undefined ? {} : { thread_ts: payload.threadTs }),
    ...(payload.replyBroadcast === true ? { reply_broadcast: true } : {}),
  })
  const ts = answer.ts
  if (ts === undefined || ts === '') {
    // The request reached the platform and it accepted the message, so this is not a safe retry.
    throw new PlatformError(
      'invalid',
      'slack chat.postMessage answered without a message timestamp',
      { published: 'unknown' },
    )
  }
  return {
    id: ts,
    kind: 'message',
    time: millisecondsOf(ts),
    thread: { id: payload.threadTs ?? ts },
    referrer: referrer(answer.channel ?? payload.channel, ts),
  }
}

/**
 * Recall one published part.
 * @param deps - the request dependencies.
 * @param part - the part to recall.
 * @param handle - the message the part belongs to, which names the channel.
 */
export async function deletePart(
  deps: SlackSendDeps,
  part: SentPart,
  handle: MessageHandle,
): Promise<void> {
  await callApi(deps.api, 'chatDelete', {
    channel: handle.target.chat.id,
    ts: Number(part.id),
  })
}

/** The first of the given names that is not empty. */
function firstNonEmpty(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (value !== undefined && value !== '') return value
  }
  return ''
}

/** One workspace member as a user reference; the name is what `im_members` shows. */
function userRefOf(member: SlackMember): UserRef {
  const name = firstNonEmpty(
    member.real_name,
    member.profile?.display_name,
    member.name,
  )
  return {
    id: member.id ?? '',
    ...(name === '' ? {} : { name }),
    ...(member.is_bot === undefined ? {} : { isBot: member.is_bot }),
  }
}

/**
 * List the members of the workspace.
 *
 * `users.list` is workspace-level: Slack has no paged channel-member read that this adapter could page, so the list is
 * every human and bot of the installation, not the people of one conversation.
 *
 * @param deps - the request dependencies.
 * @param _chat - the chat the caller asked about; unused, because the platform's list is not per chat.
 * @param cursor - `next_cursor` of the previous page.
 * @param limit - page size the platform should use.
 * @returns one page of members.
 */
export async function members(
  deps: SlackSendDeps,
  _chat: ChatRef,
  cursor?: string,
  limit?: number,
): Promise<MembersPage> {
  const params: SlackParams = {}
  if (limit !== undefined) params.limit = limit
  if (cursor !== undefined && cursor !== '') params.cursor = cursor
  const answer = await callApi<
    { ok?: boolean } & {
      members?: SlackMember[]
      response_metadata?: { next_cursor?: string }
    }
  >(deps.api, 'usersList', params)
  const data = (answer.members ?? [])
    .filter((member) => member.deleted !== true)
    .map(userRefOf)
  const next = answer.response_metadata?.next_cursor
  return { data, ...(next === undefined || next === '' ? {} : { next }) }
}

/**
 * Read one message by its timestamp.
 *
 * `conversations.history` answers newest first, so the call bounds both ends of the range: `oldest` alone (the
 * upstream form) would return the newest message of the range instead of the one asked for.
 *
 * @param deps - the request dependencies.
 * @param bot - the adapter, needed to decode the answer.
 * @param chat - the chat the caller asked about; the answer carries no chat type, so it is reused verbatim.
 * @param id - platform message timestamp.
 * @returns the decoded message, with the same `chat` the caller passed.
 * @throws PlatformError `not-found` when the timestamp names no message of that chat.
 */
export async function getMessage(
  deps: SlackSendDeps,
  bot: SlackBot,
  chat: ChatRef,
  id: string,
): Promise<InboundMessage> {
  const answer = await callApi<
    { ok?: boolean } & { messages?: readonly SlackMessageLike[] }
  >(deps.api, 'conversationsHistory', {
    channel: chat.id,
    oldest: Number(id),
    latest: Number(id),
    inclusive: true,
    limit: 1,
  })
  const raw = (answer.messages ?? [])[0]
  if (raw === undefined) {
    throw new PlatformError(
      'not-found',
      `slack: message ${id} is not in ${chat.id}`,
      { published: 'no' },
    )
  }
  return decodeMessage(bot, raw, chat)
}

/** One reaction name: the platform wants the emoji name without its colons. */
function reactionName(emoji: string): string {
  return emoji.replace(/^:+/, '').replace(/:+$/, '')
}

/**
 * Add one reaction to a published message.
 * @param deps - the request dependencies.
 * @param message - the message to react to.
 * @param emoji - the emoji (`:tada:` or `tada`).
 */
export async function createReaction(
  deps: SlackSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await callApi(deps.api, 'reactionsAdd', {
    channel: message.chat.id,
    timestamp: message.id,
    name: reactionName(emoji),
  })
}

/**
 * Remove one reaction from a published message.
 * @param deps - the request dependencies.
 * @param message - the message to react to.
 * @param emoji - the emoji (`:tada:` or `tada`).
 */
export async function deleteReaction(
  deps: SlackSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await callApi(deps.api, 'reactionsRemove', {
    channel: message.chat.id,
    timestamp: message.id,
    name: reactionName(emoji),
  })
}
