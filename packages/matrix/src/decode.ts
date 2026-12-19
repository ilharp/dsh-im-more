/**
 * Inbound decoding: one Application Service event becomes one `Session`.
 *
 * `m.room.message` becomes a message (text/emote/notice through `formatted_body` or the plain body, media through the
 * authenticated `satori:` route); `m.reaction` becomes `reaction-added`; `m.room.redaction` becomes
 * `message-deleted` (room v11 moved the target into `content.redacts`). Membership and room-name events only update
 * the room cache, and an invitation of the bot itself is joined when `autoJoin` is on. Everything else is dropped;
 * `m.room.encrypted` is the visible consequence of the no-E2EE decision.
 */

import { createThreadChat, h } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  ChatRef,
  Element,
  InboundMessage,
  Session,
  SessionEvent,
  UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { ThreadScope } from 'dsh-im-more/shared'
import { htmlToElements, stripPlainFallback } from './html.ts'
import { internalMediaSource } from './media.ts'
import { decodeMentions } from './mentions.ts'
import type { RoomCache } from './rooms.ts'
import type {
  ClientEvent,
  M_AUDIO,
  M_FILE,
  M_IMAGE,
  M_ROOM_MEMBER,
  M_ROOM_MESSAGE,
  M_ROOM_NAME,
  M_VIDEO,
} from './types.ts'

/** Adapter-private context carried through `Target.referrer`. */
export interface MatrixReferrer {
  roomId: string
  eventId: string
  /** The sender of the event this referrer belongs to. */
  sender: string
  /** The thread root this event was posted in, when it was threaded. */
  threadRoot?: string
}

/** The part of the adapter inbound decoding uses. */
export interface MatrixDecoderHost {
  readonly selfId: string
  readonly rooms: RoomCache
  readonly autoJoin: boolean
  /** Whether a threaded event becomes a thread chat (`thread`) or stays in its room (`chat`). */
  readonly threadScope: ThreadScope
  getInternalUrl(path: string, init?: Record<string, string>): string
  session(event: Partial<SessionEvent>): Session
  /** Debug line for an event the adapter drops. */
  log(message: string): void
  /** Warning line for an unreadable room. */
  warn(message: string): void
  /** Join a room the bot was invited to (no room-state refresh; the self-join event triggers one). */
  joinRoom(roomId: string): Promise<void>
  /** Re-run the one-shot full-state sync and apply it. */
  refreshRooms(): Promise<void>
}

/** Rooms whose first `m.room.encrypted` event has already been logged. */
const encryptedLogged = new WeakMap<RoomCache, Set<string>>()

/** The message types this adapter decodes; every other `msgtype` is dropped whole. */
export const MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'm.text',
  'm.emote',
  'm.notice',
  'm.image',
  'm.file',
  'm.audio',
  'm.video',
])

/** The chat of one room, from the cache. */
function chatOf(host: MatrixDecoderHost, roomId: string): ChatRef {
  const name = host.rooms.nameOf(roomId)
  return {
    id: roomId,
    type: host.rooms.isDirect(roomId, host.selfId) ? 'direct' : 'group',
    ...(name === undefined ? {} : { name }),
  }
}

/** The `satori:` source of one `mxc://` URI, or the raw address when it is not one. */
function mediaSource(
  host: MatrixDecoderHost,
  uri: string | undefined,
): string | undefined {
  if (uri === undefined || uri === '') return undefined
  return internalMediaSource(host, uri) ?? uri
}

/** The sender of one event, with the display name the room cache knows. */
function senderOf(host: MatrixDecoderHost, event: ClientEvent): UserRef {
  const name = host.rooms.displayNameOf(event.room_id, event.sender)
  return {
    id: event.sender,
    ...(name === undefined ? {} : { name }),
    isBot: false,
  }
}

/** The elements of one `m.room.message` content, or undefined for a msgtype this adapter drops. */
function messageElements(
  host: MatrixDecoderHost,
  event: ClientEvent,
): Element[] | undefined {
  const content = event.content as M_ROOM_MESSAGE
  switch (content.msgtype) {
    case 'm.text':
    case 'm.emote':
    case 'm.notice': {
      const formatted = content as { format?: string; formatted_body?: string }
      if (
        formatted.format === 'org.matrix.custom.html' &&
        typeof formatted.formatted_body === 'string' &&
        formatted.formatted_body !== ''
      ) {
        return htmlToElements(formatted.formatted_body, {
          mediaSource: (mxc) => mediaSource(host, mxc) ?? mxc,
        })
      }
      return [h.text(stripPlainFallback(content.body ?? ''))]
    }
    case 'm.image': {
      const image = content as M_IMAGE
      const src = mediaSource(host, image.url)
      if (src === undefined) return undefined
      return [
        h('img', {
          src,
          ...(image.body === '' ? {} : { alt: image.body }),
          ...(image.info?.w === undefined ? {} : { width: image.info.w }),
          ...(image.info?.h === undefined ? {} : { height: image.info.h }),
        }),
      ]
    }
    case 'm.file': {
      const file = content as M_FILE
      const src = mediaSource(host, file.url)
      if (src === undefined) return undefined
      const name = file.filename ?? file.body
      return [h('file', { src, ...(name === '' ? {} : { name }) })]
    }
    case 'm.audio': {
      const audio = content as M_AUDIO
      const src = mediaSource(host, audio.url)
      if (src === undefined) return undefined
      const name = audio.filename ?? audio.body
      return [
        h('audio', {
          src,
          ...(name === '' ? {} : { name }),
          ...(audio.info?.duration === undefined
            ? {}
            : { duration: audio.info.duration }),
        }),
      ]
    }
    case 'm.video': {
      const video = content as M_VIDEO
      const src = mediaSource(host, video.url)
      if (src === undefined) return undefined
      const name = video.body
      return [
        h('video', {
          src,
          ...(name === '' ? {} : { name }),
          ...(video.info?.duration === undefined
            ? {}
            : { duration: video.info.duration }),
        }),
      ]
    }
    default:
      return undefined
  }
}

/**
 * Decode one `m.room.message` event.
 *
 * @param host - the receiving adapter.
 * @param event - one message event.
 * @param chat - the chat to report, when the caller already knows it (`getMessage` uses the requested one).
 * @returns the decoded message, whose content is never empty.
 */
export function decodeMessage(
  host: MatrixDecoderHost,
  event: ClientEvent,
  chat?: ChatRef,
): InboundMessage {
  const content = event.content as M_ROOM_MESSAGE
  const elements = messageElements(host, event)
  if (elements === undefined) {
    host.log(`matrix: ignored msgtype "${content.msgtype ?? 'unknown'}"`)
  }
  // A body of "" or a formatted body that only contained a fallback decodes to nothing usable.
  const usable = (elements ?? []).filter(
    (element) => element.type !== 'text' || element.attrs.content !== '',
  )
  const children =
    usable.length > 0
      ? usable
      : [
          h(
            'raw',
            { platform: 'matrix', type: 'm.room.message', data: event.content },
            h.text(''),
          ),
        ]
  const message = h('message', {}, ...children)
  const relates = content['m.relates_to']
  const threadRoot =
    relates?.rel_type === 'm.thread' ? relates.event_id : undefined
  const quoteId = relates?.['m.in_reply_to']?.event_id
  const referrer: MatrixReferrer = {
    roomId: event.room_id,
    eventId: event.event_id,
    sender: event.sender,
    ...(threadRoot === undefined ? {} : { threadRoot }),
  }
  const baseChat = chat ?? chatOf(host, event.room_id)
  const resolvedChat =
    chat !== undefined
      ? chat
      : threadRoot !== undefined && host.threadScope === 'thread'
        ? createThreadChat(baseChat, threadRoot)
        : baseChat
  return {
    id: event.event_id,
    chat: resolvedChat,
    sender: senderOf(host, event),
    content: message,
    ...(quoteId === undefined ? {} : { quote: { id: quoteId } }),
    mentions: decodeMentions(
      content as { 'm.mentions'?: { user_ids?: string[]; room?: boolean } },
      content.body,
      message.children,
      host.selfId,
    ),
    time: event.origin_server_ts,
    referrer,
    raw: event,
  }
}

/** Decode one received event.
 *
 * @param host - the receiving adapter.
 * @param event - one event of an Application Service transaction.
 * @returns the session to publish, or undefined for an event this adapter does not carry.
 */
export async function decodeEvent(
  host: MatrixDecoderHost,
  event: ClientEvent,
): Promise<Session | undefined> {
  // The homeserver echoes the bot's own events; the host also skips them, but not worth a `receive` round-trip.
  if (event.sender === host.selfId) return undefined
  const timestamp = event.origin_server_ts
  switch (event.type) {
    case 'm.room.message': {
      const content = event.content as M_ROOM_MESSAGE
      if (content['m.new_content'] !== undefined) {
        host.log('matrix: ignored an edited message (m.new_content)')
        return undefined
      }
      if (!MESSAGE_TYPES.has(content.msgtype)) {
        host.log(`matrix: ignored msgtype "${content.msgtype ?? 'unknown'}"`)
        return undefined
      }
      const message = decodeMessage(host, event)
      return host.session({
        type: 'message',
        id: event.event_id,
        timestamp,
        message,
        raw: event,
      })
    }
    case 'm.reaction': {
      const relation = (
        event.content as {
          'm.relates_to'?: {
            rel_type?: string
            event_id?: string
            key?: string
          }
        }
      )['m.relates_to']
      if (relation?.rel_type !== 'm.annotation') {
        host.log('matrix: ignored a reaction without an m.annotation relation')
        return undefined
      }
      if (relation.event_id === undefined || relation.key === undefined) {
        host.log('matrix: ignored a reaction without an event id or key')
        return undefined
      }
      return host.session({
        type: 'reaction-added',
        id: event.event_id,
        timestamp,
        reaction: {
          message: { id: relation.event_id, chat: chatOf(host, event.room_id) },
          emoji: relation.key,
          user: { id: event.sender },
        },
        raw: event,
      })
    }
    case 'm.room.redaction': {
      // Room version 11 moved the target into `content.redacts`; older rooms keep it on the event.
      const content = event.content as { redacts?: string }
      const target = event.redacts ?? content.redacts
      if (target === undefined) return undefined
      return host.session({
        type: 'message-deleted',
        id: event.event_id,
        timestamp,
        deleted: { id: target, chat: chatOf(host, event.room_id) },
        raw: event,
      })
    }
    case 'm.room.member': {
      const member = event.content as M_ROOM_MEMBER
      const stateKey = event.state_key
      if (stateKey === undefined) return undefined
      host.rooms.applyMember(
        event.room_id,
        stateKey,
        member.membership,
        member.displayname,
      )
      if (stateKey !== host.selfId) return undefined
      if (member.membership === 'invite') {
        if (!host.autoJoin) {
          host.log(
            `matrix: invited to ${event.room_id}; autoJoin is off, so it is not joined`,
          )
          return undefined
        }
        try {
          await host.joinRoom(event.room_id)
        } catch (error) {
          host.warn(
            `matrix: could not join ${event.room_id}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        return undefined
      }
      if (member.membership === 'join') {
        // A new room's name/members/summary are not in the push; refresh the cache once.
        try {
          await host.refreshRooms()
        } catch (error) {
          host.warn(
            `matrix: could not refresh rooms after joining ${event.room_id}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      return undefined
    }
    case 'm.room.name': {
      const content = event.content as M_ROOM_NAME
      if (typeof content.name === 'string')
        host.rooms.setName(event.room_id, content.name)
      return undefined
    }
    case 'm.room.encryption':
      if (host.rooms.markEncrypted(event.room_id)) {
        host.warn(
          `matrix: room ${event.room_id} enabled end-to-end encryption; this adapter cannot decrypt its messages`,
        )
      }
      return undefined
    case 'm.room.encrypted': {
      let logged = encryptedLogged.get(host.rooms)
      if (logged === undefined) {
        logged = new Set()
        encryptedLogged.set(host.rooms, logged)
      }
      if (!logged.has(event.room_id)) {
        logged.add(event.room_id)
        host.log(
          `matrix: dropped an encrypted message in ${event.room_id} (E2EE is not supported)`,
        )
      }
      return undefined
    }
    default:
      host.log(`matrix: ignored ${event.type} event`)
      return undefined
  }
}
