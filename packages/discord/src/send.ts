/**
 * Outbound calls: one message (`POST`/`PATCH /channels/{id}/messages`), one deletion, and the read surface the host
 * uses (members, one message by id, reactions).
 *
 * Discord has no standalone upload endpoint, so an attachment can only leave inside the multipart body of the message
 * it belongs to; the bytes therefore travel in the payload (§6.2) instead of a staging table.
 */

import {
  type ChatRef,
  type InboundMessage,
  type MembersPage,
  type MessageHandle,
  type MessageRef,
  PlatformError,
  type SendContext,
  type SentPart,
  type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { DiscordBot } from './bot.ts'
import { decodeMessage } from './decode.ts'
import { classifyDiscordError } from './errors.ts'
import type { DiscordPayload } from './modes/shared.ts'
import { type DiscordRequest, invoke } from './request.ts'
import type { Internal } from './types/index.ts'
import { type ActionRow, Message } from './types/index.ts'

/**
 * Run one platform read, reporting a refusal in the core taxonomy.
 *
 * The send pipeline classifies its own failures, but the read hooks (`members`, `getMessage`, reactions) are called
 * straight from the host, so they raise a classified `PlatformError` themselves.
 *
 * @param run - the platform call.
 * @returns its result.
 */
async function classified<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw classifyDiscordError(error)
  }
}

/** Everything the outbound functions need from the adapter. */
export interface DiscordSendDeps {
  readonly request: DiscordRequest
  readonly internal: Internal
}

/** One attachment placeholder of a multipart upload (`reference#uploading-files`). */
interface AttachmentUpload {
  id: number
  filename: string
  /** Length of a voice message (`resources/message`, message types). */
  duration_secs?: number
  /** Sampled waveform of a voice message, base64. */
  waveform?: string
}

/** Body of one create/edit request, before it is JSON or `payload_json`. */
interface MessageBody {
  content?: string
  components?: ActionRow[]
  message_reference?: Message.Reference
  attachments?: AttachmentUpload[]
  flags?: number
}

/** The channel a part was published in, recorded on the receipt so a thread send is edited and deleted in place. */
export interface SentReferrer {
  channelId: string
  messageId: string
}

/** A voice message's waveform; the platform documents the field (base64 samples) but accepts an empty one. */
const VOICE_WAVEFORM = ''

/**
 * The channel a payload goes to.
 *
 * `Target.thread === true` is ignored: an inbound Discord message carries no thread of its own (a thread is a channel),
 * so there is nothing to follow. An explicit thread id has to name a thread of the target chat.
 *
 * @param deps - adapter services.
 * @param target - destination of the payload.
 * @returns the channel id to post to.
 * @throws PlatformError `invalid` when the named thread belongs to another channel.
 */
async function channelOf(
  deps: DiscordSendDeps,
  target: Target,
): Promise<string> {
  const thread = target.thread
  if (thread === undefined || thread === true) return target.chat.id
  const channel = await deps.internal.getChannel(thread)
  if (channel.parent_id !== target.chat.id) {
    throw new PlatformError(
      'invalid',
      `discord: channel "${thread}" is not a thread of "${target.chat.id}" and cannot be posted to`,
      { published: 'no' },
    )
  }
  return thread
}

/**
 * The request body of one payload, without the attachments' bytes.
 * @param payload - the serialized payload.
 * @returns the JSON body, also used as `payload_json` of a multipart request.
 */
function bodyOf(payload: DiscordPayload): MessageBody {
  const file = payload.files[0]
  const duration = payload.voice?.duration
  return {
    ...(payload.content === undefined ? {} : { content: payload.content }),
    ...(payload.components === undefined
      ? {}
      : { components: payload.components }),
    ...(payload.replyTo === undefined
      ? {}
      : {
          message_reference: {
            message_id: payload.replyTo,
            // A deleted reply target must not stop the answer from being published.
            fail_if_not_exists: false,
          } satisfies Message.Reference,
        }),
    ...(file === undefined
      ? {}
      : {
          attachments: [
            {
              id: 0,
              filename: file.name,
              ...(payload.voice === undefined
                ? {}
                : { duration_secs: duration ?? 0, waveform: VOICE_WAVEFORM }),
            } satisfies AttachmentUpload,
          ],
        }),
    ...(payload.voice === undefined
      ? {}
      : { flags: Message.Flag.IS_VOICE_MESSAGE }),
  }
}

/**
 * The body of one request: JSON when it is text and components, multipart when it carries an attachment.
 * @param payload - the serialized payload.
 * @returns the object or `FormData` to send.
 */
function requestBodyOf(payload: DiscordPayload): object | FormData {
  const body = bodyOf(payload)
  const file = payload.files[0]
  if (file === undefined) return body
  if (file.data === undefined) {
    throw new PlatformError(
      'invalid',
      `discord: attachment "${file.name}" has no bytes to upload`,
      { published: 'no' },
    )
  }
  const form = new FormData()
  form.set('payload_json', JSON.stringify(body))
  form.set(
    'files[0]',
    new Blob([file.data], file.mime === undefined ? {} : { type: file.mime }),
    file.name,
  )
  return form
}

/**
 * Publish one serialized payload.
 *
 * @param deps - adapter services.
 * @param payload - the serialized draft.
 * @param target - the chat the payload goes to.
 * @param ctx - core send context (part index, quote, cancellation).
 * @returns the published part.
 * @throws PlatformError `invalid` with `published: 'unknown'` when the answer carries no message id.
 */
export async function sendPayload(
  deps: DiscordSendDeps,
  payload: DiscordPayload,
  target: Target,
  ctx: SendContext,
): Promise<SentPart> {
  const channelId = await channelOf(deps, target)
  const message = await invoke<Message>(
    deps.request,
    'POST',
    `/channels/${channelId}/messages`,
    {
      data: requestBodyOf(payload),
      ...(ctx.options.signal === undefined
        ? {}
        : { signal: ctx.options.signal }),
    },
  )
  const id = message?.id
  if (typeof id !== 'string' || id === '') {
    // The message may well have been published; only its receipt is unusable.
    throw new PlatformError(
      'invalid',
      'discord: the send answered without a message id',
      { published: 'unknown' },
    )
  }
  const referrer: SentReferrer = { channelId, messageId: id }
  const time = Date.parse(message.timestamp)
  return {
    id,
    kind: 'message',
    time: Number.isFinite(time) ? time : Date.now(),
    referrer,
    // Recorded for the edit check: an edit cannot replace the attachment set.
    raw: {
      files: payload.files.map((file) => file.name),
      components:
        payload.components !== undefined && payload.components.length > 0,
    },
  }
}

/** The channel a published part lives in: the receipt's, else the handle's target chat. */
function channelOfPart(part: SentPart, handle: MessageHandle): string {
  const referrer = part.referrer as Partial<SentReferrer> | undefined
  return typeof referrer?.channelId === 'string' && referrer.channelId !== ''
    ? referrer.channelId
    : handle.target.chat.id
}

/** The file names a part was published with. */
function recordedFiles(part: SentPart): string[] {
  const raw = part.raw as { files?: unknown } | undefined
  return Array.isArray(raw?.files) ? raw.files.map(String) : []
}

/**
 * Edit one published part in place.
 *
 * Only `content` and `components` are sent: Discord keeps the attachments of a message whose edit request does not
 * name an `attachments` array, so a payload that would change the attachment set is refused instead (A6).
 *
 * @param deps - adapter services.
 * @param part - the published part.
 * @param payload - the new serialized state.
 * @param handle - the message handle (carries the target chat).
 * @param signal - cancellation of the caller.
 * @throws PlatformError `invalid` when the payload changes the attachment set.
 */
export async function editPayload(
  deps: DiscordSendDeps,
  part: SentPart,
  payload: DiscordPayload,
  handle: MessageHandle,
  signal?: AbortSignal,
): Promise<void> {
  const files = payload.files.map((file) => file.name)
  const recorded = recordedFiles(part)
  // A payload without attachments keeps the ones the message already has; only a different attachment set is refused.
  if (files.length > 0 && files.join('\u0000') !== recorded.join('\u0000')) {
    throw new PlatformError(
      'invalid',
      'discord: an edit cannot replace the attachments of a message; withdraw and resend it instead',
      { published: 'no' },
    )
  }
  const body: MessageBody = {
    content: payload.content ?? '',
    ...(payload.components === undefined
      ? {}
      : { components: payload.components }),
  }
  await invoke(
    deps.request,
    'PATCH',
    `/channels/${channelOfPart(part, handle)}/messages/${part.id}`,
    {
      data: body,
      ...(signal === undefined ? {} : { signal }),
    },
  )
}

/**
 * Delete one published part.
 * @param deps - adapter services.
 * @param part - the published part.
 * @param handle - the message handle (carries the target chat).
 */
export async function deletePart(
  deps: DiscordSendDeps,
  part: SentPart,
  handle: MessageHandle,
): Promise<void> {
  await deps.internal.deleteMessage(channelOfPart(part, handle), part.id)
}

/**
 * One page of the people a chat lists as its members.
 *
 * A guild channel pages through `GET /guilds/{id}/members`, which needs the `GUILD_MEMBERS` privileged intent; a
 * direct message names its single recipient.
 *
 * @param deps - adapter services.
 * @param chat - chat to list.
 * @param cursor - `next` of the previous page (a user id).
 * @param limit - page-size hint from the host.
 * @returns one page.
 */
export async function members(
  deps: DiscordSendDeps,
  chat: ChatRef,
  cursor?: string,
  limit?: number,
): Promise<MembersPage> {
  const channel = await classified(
    async () => await deps.internal.getChannel(chat.id),
  )
  const guildId = channel.guild_id
  if (guildId === undefined) {
    const data = (channel.recipients ?? []).map((user) => ({
      id: user.id,
      name: user.global_name ?? user.username,
      isBot: user.bot ?? false,
    }))
    return { data }
  }
  const size = Math.max(1, Math.min(limit ?? 1_000, 1_000))
  const page = await classified(
    async () =>
      await deps.internal.listGuildMembers(guildId, {
        limit: size,
        ...(cursor === undefined ? {} : { after: cursor }),
      }),
  )
  const data = page.map((member) => ({
    id: member.user!.id,
    name: member.nick ?? member.user!.global_name ?? member.user!.username,
    isBot: member.user!.bot ?? false,
  }))
  const next = page.length >= size ? data[data.length - 1]?.id : undefined
  return { data, ...(next === undefined ? {} : { next }) }
}

/**
 * Read one message by id.
 *
 * @param bot - bot whose platform prefix names the internal media routes.
 * @param chat - the chat the caller asked about; the answer must belong to it.
 * @param id - platform message id.
 * @returns the message.
 * @throws PlatformError `invalid` when Discord answered with a message of another channel.
 */
export async function getMessage(
  bot: DiscordBot,
  chat: ChatRef,
  id: string,
): Promise<InboundMessage> {
  const data = await classified(
    async () => await bot.internal.getChannelMessage(chat.id, id),
  )
  const message = decodeMessage(bot, data, {
    chat: { id: data.channel_id, type: chat.type },
  })
  if (message.chat.id !== chat.id) {
    throw new PlatformError(
      'invalid',
      `discord: "${id}" belongs to channel "${message.chat.id}", not "${chat.id}"`,
    )
  }
  return message
}

/**
 * Add one reaction to a published message, as the bot itself.
 * @param deps - adapter services.
 * @param message - the reacted message.
 * @param emoji - `name:id` for a custom emoji, `name` for a standard one.
 */
export async function createReaction(
  deps: DiscordSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await classified(
    async () =>
      await deps.internal.createReaction(
        message.chat.id,
        message.id,
        encodeURIComponent(emoji),
      ),
  )
}

/**
 * Remove the bot's own reaction from a published message.
 * @param deps - adapter services.
 * @param message - the reacted message.
 * @param emoji - `name:id` for a custom emoji, `name` for a standard one.
 */
export async function deleteReaction(
  deps: DiscordSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await classified(
    async () =>
      await deps.internal.deleteOwnReaction(
        message.chat.id,
        message.id,
        encodeURIComponent(emoji),
      ),
  )
}
