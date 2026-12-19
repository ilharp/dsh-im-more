/**
 * Outbound hooks: send, delete, reaction, members and message reads.
 *
 * Every write is one `PUT /rooms/{roomId}/send|redact/...` with a transaction id; `txtId` is derived from the caller's
 * idempotency key when there is one (Matrix deduplicates a retransmission with the same id), else from a per-process
 * random base plus a counter. Matrix returns only an `event_id`, so a published part carries no platform timestamp.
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
import { createHash } from 'node:crypto'
import { MESSAGE_TYPES } from './decode.ts'
import type { MatrixReferrer } from './decode.ts'
import type { RoomCache } from './rooms.ts'
import type {
  MatrixPayload,
  MatrixRelation,
  MatrixThread,
} from './modes/shared.ts'
import type { MatrixClient } from './request.ts'
import { chatIdOf } from './thread.ts'
import type { ClientEvent, M_ROOM_MEMBER } from './types.ts'

/** Everything the outbound hooks need from the adapter. */
export interface MatrixSendDeps {
  readonly client: MatrixClient
  /** The bot's Matrix user id. */
  readonly selfId: string
  /** A fresh transaction id (random process base plus a counter). */
  nextTxn(): number
  readonly rooms: RoomCache
  /** Whether a user id is a bot of this process. */
  isBot(userId: string): boolean
  /** Decode one event fetched by id for the requested chat. */
  decode(chat: ChatRef, event: ClientEvent): InboundMessage
}

/** The transaction id of one request: idempotency key first, counter otherwise. */
export function txnIdOf(deps: MatrixSendDeps, ctx: SendContext): string {
  const key = ctx.options.idempotencyKey
  if (key !== undefined) {
    return createHash('sha256')
      .update(`${key}#${ctx.index}`)
      .digest('hex')
      .slice(0, 32)
  }
  return String(deps.nextTxn())
}

/**
 * Whether a retry of one send is deduplicated by Matrix. Only a call with an idempotency key is: the spec returns the
 * first answer for a retransmission of the same `(endpoint, txnId)` pair.
 */
export function idempotentSend(_target: Target, ctx: SendContext): boolean {
  return ctx.options.idempotencyKey !== undefined
}

/** The event content of one serialized payload. */
function eventContent(payload: MatrixPayload): Record<string, unknown> {
  const relates: MatrixRelation | undefined = payload.relates
  const common = {
    'm.mentions': payload.mentions,
    ...(relates === undefined ? {} : { 'm.relates_to': relates }),
  }
  if (payload.kind === 'text') {
    return {
      msgtype: 'm.text',
      body: payload.body,
      ...(payload.html === undefined
        ? {}
        : { format: 'org.matrix.custom.html', formatted_body: payload.html }),
      ...common,
    }
  }
  return {
    msgtype: payload.msgtype,
    body: payload.body,
    filename: payload.body,
    url: payload.url,
    ...(payload.info === undefined ? {} : { info: payload.info }),
    ...common,
  }
}

/** The published part of one accepted event. */
function partOf(
  deps: MatrixSendDeps,
  payload: MatrixPayload,
  eventId: unknown,
): SentPart {
  if (typeof eventId !== 'string' || eventId === '') {
    // The request reached the homeserver, so an answer without an id is a published outcome, not a refusal.
    throw new PlatformError(
      'invalid',
      'matrix: the homeserver answered without an event_id',
      { published: 'unknown' },
    )
  }
  const thread: MatrixThread | undefined = payload.thread
  const referrer: MatrixReferrer = {
    roomId: payload.roomId,
    eventId,
    sender: deps.selfId,
    ...(thread === undefined ? {} : { threadRoot: thread.root }),
  }
  return {
    id: eventId,
    kind: 'message',
    time: Date.now(),
    referrer,
  }
}

/**
 * Send one serialized payload.
 * @param deps - adapter services.
 * @param payload - the serialized payload.
 * @param _target - the chat being published to (the payload already names it).
 * @param ctx - core send context (signal, part index, idempotency key).
 * @returns the published part.
 */
export async function sendPayload(
  deps: MatrixSendDeps,
  payload: MatrixPayload,
  _target: Target,
  ctx: SendContext,
): Promise<SentPart> {
  const txn = txnIdOf(deps, ctx)
  const path = `/client/v3/rooms/${payload.roomId}/send/m.room.message/${txn}`
  const answer = await deps.client.put<{ event_id?: string }>(
    path,
    eventContent(payload),
    ctx.options.signal === undefined ? {} : { signal: ctx.options.signal },
  )
  return partOf(deps, payload, answer.event_id)
}

/**
 * Redact one published event.
 * @param deps - adapter services.
 * @param part - the part to delete.
 * @param handle - the message the part belongs to (its target names the room).
 */
export async function deletePart(
  deps: MatrixSendDeps,
  part: SentPart,
  handle: MessageHandle,
): Promise<void> {
  if (part.id === '') {
    throw new PlatformError(
      'invalid',
      'matrix: an empty event id cannot be redacted',
      { published: 'no' },
    )
  }
  await deps.client.put(
    `/client/v3/rooms/${chatIdOf(handle.target.chat)}/redact/${part.id}/${deps.nextTxn()}`,
    {},
  )
}

/**
 * Add an annotation (`m.reaction`) to one message.
 * @param deps - adapter services.
 * @param message - the message to react to.
 * @param emoji - the annotation key, passed through as written (`:shortcode:` included).
 */
export async function createReaction(
  deps: MatrixSendDeps,
  message: MessageRef,
  emoji: string,
): Promise<void> {
  await deps.client.put(
    `/client/v3/rooms/${chatIdOf(message.chat)}/send/m.reaction/${deps.nextTxn()}`,
    {
      'm.relates_to': {
        rel_type: 'm.annotation',
        event_id: message.id,
        key: emoji,
      },
    },
  )
}

/**
 * List the joined members of a room.
 *
 * The room state endpoint returns the whole member set at once, so there is no cursor; `limit` truncates the page.
 *
 * @param deps - adapter services.
 * @param chat - the room.
 * @param _cursor - ignored; the state read is one full page.
 * @param limit - page size bound.
 * @returns the joined members, each with the display name its membership event carried.
 */
export async function members(
  deps: MatrixSendDeps,
  chat: ChatRef,
  _cursor?: string,
  limit?: number,
): Promise<MembersPage> {
  const roomId = chatIdOf(chat)
  const state = await deps.client.get<ClientEvent[]>(
    `/client/v3/rooms/${roomId}/state`,
  )
  const data: UserRef[] = []
  for (const event of state) {
    if (event.type !== 'm.room.member' || event.state_key === undefined)
      continue
    const content = event.content as M_ROOM_MEMBER
    if (content.membership !== 'join') continue
    if (content.displayname !== undefined) {
      deps.rooms.applyMember(
        roomId,
        event.state_key,
        'join',
        content.displayname,
      )
    }
    data.push({
      id: event.state_key,
      ...(content.displayname === undefined
        ? {}
        : { name: content.displayname }),
      isBot: deps.isBot(event.state_key),
    })
  }
  const page = limit === undefined ? data : data.slice(0, Math.max(0, limit))
  return { data: page }
}

/**
 * Read one message by id.
 * @param deps - adapter services.
 * @param chat - the chat the caller asked about; the decoded message reports it unchanged.
 * @param id - the event id.
 * @returns the decoded message.
 */
export async function getMessage(
  deps: MatrixSendDeps,
  chat: ChatRef,
  id: string,
): Promise<InboundMessage> {
  const roomId = chatIdOf(chat)
  const event = await deps.client.get<ClientEvent>(
    `/client/v3/rooms/${roomId}/event/${id}`,
  )
  if (event.type !== 'm.room.message') {
    throw new PlatformError(
      'not-found',
      `matrix: event ${id} in ${chat.id} is not a message`,
      { published: 'no' },
    )
  }
  const content = event.content as { msgtype?: string }
  if (content.msgtype === undefined || !MESSAGE_TYPES.has(content.msgtype)) {
    // A redacted event keeps an empty content object; an unsupported msgtype has no inbound representation.
    throw new PlatformError(
      'not-found',
      `matrix: event ${id} in ${chat.id} is not a readable message`,
      { published: 'no' },
    )
  }
  return deps.decode(chat, event)
}
