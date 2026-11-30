/**
 * Inbound decoding: one Milky event or message becomes a DSH session without any platform I/O.
 *
 * Media never carries bytes or a `temp_url` into the session: both expire, so a segment decodes to a `satori:` route
 * of this bot (`/resources/:resourceId`, `/files/:scene/:peer/:fileId`) that the host fetches when it needs the bytes.
 */

import {
  type ChatRef,
  type Element,
  type Fragment,
  h,
  type InboundMessage,
  normalize,
  type Session,
  type UserRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { MilkyBot } from './bot.ts'
import {
  chatRefOf,
  fileSceneToken,
  messageIdOf,
  type MilkyScene,
  reactionEventId,
  recallEventId,
} from './ids.ts'
import type {
  Event,
  IncomingFileSegmentData,
  IncomingMessage,
  IncomingReplySegmentData,
  IncomingSegment,
} from './types/schema.ts'

/** Adapter-private reply context stored on `InboundMessage.referrer` and handed back as `Target.referrer`. */
export interface MilkyReferrer {
  /** Milly message scene of the message being answered. */
  scene: MilkyScene
  /** Group number or user number. */
  peerId: number
  /** `message_seq` inside that conversation. */
  messageSeq: number
  /** Sender of the message. */
  senderId?: number
  /** Unix timestamp (seconds) of the message. */
  time?: number
}

/** How a nested merged forward is rendered: as an inbound `<forward>` element, or as a text placeholder. */
type ForwardStyle = 'element' | 'text'

/**
 * Decode one event frame into a session.
 *
 * Only `message_receive`, `message_recall` and `group_message_reaction` have DSH consumers; every other event is left
 * for the transport to log at debug level.
 *
 * @param bot - receiving bot (`selfId` decides `mentions.self`, the platform prefix names internal routes).
 * @param event - one decoded protocol event.
 * @returns the session, or `undefined` for an event this adapter does not surface.
 */
export function decodeFrame(bot: MilkyBot, event: Event): Session | undefined {
  switch (event.event_type) {
    case 'message_receive': {
      const message = decodeMessage(bot, event.data)
      return bot.session({
        type: 'message',
        id: message.id,
        timestamp: message.time,
        message,
      })
    }
    case 'message_recall': {
      const { message_scene, peer_id, message_seq, operator_id } = event.data
      return bot.session({
        type: 'message-deleted',
        id: recallEventId(message_scene, peer_id, message_seq),
        timestamp: event.time * 1000,
        deleted: {
          id: messageIdOf(message_scene, peer_id, message_seq),
          chat: chatRefOf(message_scene, peer_id),
          operator: { id: String(operator_id) },
        },
      })
    }
    case 'group_message_reaction': {
      const { group_id, message_seq, user_id, reaction_type, face_id, is_add } =
        event.data
      return bot.session({
        type: is_add ? 'reaction-added' : 'reaction-removed',
        id: reactionEventId(
          group_id,
          message_seq,
          user_id,
          reaction_type,
          face_id,
          is_add,
        ),
        timestamp: event.time * 1000,
        reaction: {
          message: {
            id: messageIdOf('group', group_id, message_seq),
            chat: chatRefOf('group', group_id),
          },
          // The same `<reaction_type>|<reaction_id>` spelling `createReaction` parses back.
          emoji: `${reaction_type}|${face_id}`,
          user: { id: String(user_id) },
        },
      })
    }
    default:
      return undefined
  }
}

/**
 * Decode one received message.
 *
 * @param bot - receiving bot.
 * @param input - `IncomingMessage` of the event (or of a `get_message` answer).
 * @returns the inbound message; its content is never empty.
 */
export function decodeMessage(
  bot: MilkyBot,
  input: IncomingMessage,
): InboundMessage {
  const scene = input.message_scene
  const chat = chatOf(input)
  const segments = input.segments
  const mentions: InboundMessage['mentions'] = {
    self: false,
    all: false,
    users: [],
  }
  const nodes: Fragment[] = []
  let quote: InboundMessage['quote']
  for (const segment of segments) {
    if (segment.type === 'reply') {
      quote = decodeQuote(bot, input, segment.data)
      continue
    }
    nodes.push(
      ...segmentNodes(bot, scene, input.peer_id, segment, mentions, 'element'),
    )
  }
  const message: InboundMessage = {
    id: messageIdOf(scene, input.peer_id, input.message_seq),
    chat,
    sender: senderOf(input),
    content: decodeContent(input, nodes),
    mentions,
    time: input.time * 1000,
    referrer: referrerOf(input),
    ...(quote === undefined ? {} : { quote }),
  }
  return message
}

/** The chat a message names (`group:…` / `private:…` / `temporary:…`), with its display name when the event has one. */
function chatOf(input: IncomingMessage): ChatRef {
  switch (input.message_scene) {
    case 'group':
      return chatRefOf('group', input.peer_id, input.group.group_name)
    case 'friend':
      return chatRefOf('friend', input.peer_id, input.friend.nickname)
    case 'temp':
      return chatRefOf('temp', input.peer_id)
  }
}

/** The sender, with the group card preferred over the account nickname and the group role when known. */
function senderOf(input: IncomingMessage): UserRef {
  const id = String(input.sender_id)
  switch (input.message_scene) {
    case 'group': {
      const member = input.group_member
      const name = member.card || member.nickname
      return { id, ...(name === '' ? {} : { name }), role: member.role }
    }
    case 'friend': {
      const name = input.friend.nickname
      return { id, ...(name === '' ? {} : { name }) }
    }
    case 'temp':
      return { id }
  }
}

/** The reply context: the quoted message is always in the same conversation as the reply. */
function referrerOf(input: IncomingMessage): MilkyReferrer {
  return {
    scene: input.message_scene,
    peerId: input.peer_id,
    messageSeq: input.message_seq,
    senderId: input.sender_id,
    time: input.time,
  }
}

/**
 * Normalize the decoded segments, falling back to the raw payload when nothing rendered.
 *
 * @param input - the message the segments belong to.
 * @param nodes - nodes the segment decoder produced.
 * @returns non-empty content.
 */
function decodeContent(
  input: IncomingMessage,
  nodes: Fragment[],
): Element<'message'> {
  const content = normalize(nodes)
  if (content.children.length > 0) return content
  // `content` is never empty: a message whose segments all decode to nothing (or that carries only an unsupported
  // segment) keeps its raw payload so the host can still show that something arrived.
  return normalize([
    h('raw', { platform: 'milky', type: 'message', data: input }),
  ])
}

/** One `reply` segment → the quoted message; its `segments` are used when the endpoint sent them (Milky ≥ 1.2). */
function decodeQuote(
  bot: MilkyBot,
  input: IncomingMessage,
  data: IncomingReplySegmentData,
): InboundMessage['quote'] {
  const id = messageIdOf(input.message_scene, input.peer_id, data.message_seq)
  const sender: UserRef = {
    id: String(data.sender_id),
    ...(data.sender_name === undefined ||
    data.sender_name === null ||
    data.sender_name === ''
      ? {}
      : { name: data.sender_name }),
  }
  const segments: unknown = data.segments
  if (!Array.isArray(segments) || segments.length === 0) return { id, sender }
  const mentions: InboundMessage['mentions'] = {
    self: false,
    all: false,
    users: [],
  }
  const nodes: Fragment[] = []
  for (const segment of segments as IncomingSegment[]) {
    // A reply inside a quoted message would recurse without end; the quote of a quote is not part of its content.
    if (segment.type === 'reply') continue
    nodes.push(
      ...segmentNodes(
        bot,
        input.message_scene,
        input.peer_id,
        segment,
        mentions,
        'element',
      ),
    )
  }
  const content = normalize(nodes)
  if (content.children.length === 0) return { id, sender }
  return { id, sender, content }
}

/**
 * Map one segment to elements.
 *
 * @param bot - receiving bot, used for internal media routes and `mentions.self`.
 * @param scene - scene of the message the segment belongs to.
 * @param peerId - peer of that message.
 * @param segment - one incoming segment.
 * @param mentions - accumulator of the message's mention facts.
 * @param forwardStyle - how a merged forward segment renders.
 * @returns the elements of the segment (possibly none).
 */
function segmentNodes(
  bot: MilkyBot,
  scene: MilkyScene,
  peerId: number,
  segment: IncomingSegment,
  mentions: InboundMessage['mentions'],
  forwardStyle: ForwardStyle,
): Fragment[] {
  switch (segment.type) {
    case 'text':
      return [h('text', { content: segment.data.text })]
    case 'mention': {
      const id = String(segment.data.user_id)
      const name = segment.data.name
      if (!mentions.users.some((user) => user.id === id)) {
        mentions.users.push({ id, ...(name === '' ? {} : { name }) })
      }
      if (id === bot.selfId) mentions.self = true
      return [h('at', { type: 'user', id, ...(name === '' ? {} : { name }) })]
    }
    case 'mention_all':
      mentions.all = true
      return [h('at', { type: 'all' })]
    case 'image':
      return [
        h('img', {
          src: resourceRoute(bot, segment.data.resource_id),
          width: segment.data.width,
          height: segment.data.height,
        }),
      ]
    case 'record':
      return [
        h('audio', {
          src: resourceRoute(bot, segment.data.resource_id),
          duration: segment.data.duration,
        }),
      ]
    case 'video':
      return [
        h('video', {
          src: resourceRoute(bot, segment.data.resource_id),
          duration: segment.data.duration,
        }),
      ]
    case 'file':
      return [fileElement(bot, scene, peerId, segment.data)]
    case 'face':
      return [h('emoji', { id: segment.data.face_id, name: '[表情]' })]
    case 'market_face':
      return segment.data.url === ''
        ? [h('text', { content: '[表情]' })]
        : [h('img', { src: segment.data.url })]
    case 'forward':
      return forwardStyle === 'text'
        ? [h('text', { content: `[合并转发 #${segment.data.forward_id}]` })]
        : [h('forward', { id: segment.data.forward_id })]
    case 'light_app':
      return [
        h('raw', { platform: 'milky', type: 'light_app', data: segment.data }),
      ]
    case 'xml':
      return [h('raw', { platform: 'milky', type: 'xml', data: segment.data })]
    case 'markdown':
      return [h('text', { content: segment.data.content })]
    default: {
      // A segment type a newer endpoint added: the compatibility policy is to show text, never to drop the frame.
      const unknown = segment as { type?: unknown }
      const type = typeof unknown.type === 'string' ? unknown.type : 'unknown'
      return [h('text', { content: `[不支持的${type}消息]` })]
    }
  }
}

/** Internal route of one message resource (`resource_id` is stable; `temp_url` is not). */
function resourceRoute(bot: MilkyBot, resourceId: string): string {
  return bot.getInternalUrl(`/resources/${encodeURIComponent(resourceId)}`)
}

/** An inbound file, routed through the `/files/:scene/:peer/:fileId` internal route (with its hash when private). */
function fileElement(
  bot: MilkyBot,
  scene: MilkyScene,
  peerId: number,
  data: IncomingFileSegmentData,
): Element<'file'> {
  const hash = data.file_hash
  return h('file', {
    src: bot.getInternalUrl(
      `/files/${fileSceneToken(scene)}/${peerId}/${encodeURIComponent(data.file_id)}`,
      hash === undefined || hash === null || hash === '' ? undefined : { hash },
    ),
    name: data.file_name,
  })
}
