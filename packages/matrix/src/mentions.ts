/**
 * Mentions in both directions.
 *
 * Inbound, `m.mentions` is authoritative for `self`/`all`, because guessing from a display name is what the
 * specification warns against; a `matrix.to` link decoded into an `at` element covers older clients that did not write
 * the field, and a bare `@room` in the body covers the pre-v1.7 room mention. Outbound, `at` elements collect into
 * `m.mentions` (one object per draft, always present) and render as `matrix.to` links.
 */

import type { Element, UserRef } from '@deepseek-ai/cordis-plugin-im-core'

/** The `m.mentions` content object (always written, empty when nothing is mentioned). */
export interface MatrixMentionWire {
  user_ids?: string[]
  room?: boolean
}

/** The `m.mentions` field as an event carries it. */
export interface MatrixMentionContent {
  user_ids?: string[]
  room?: boolean
}

/** Decoded mention facts of one inbound event. */
export interface MatrixMentions {
  self: boolean
  all: boolean
  users: UserRef[]
}

/** Mutable collection used while assembling one draft. */
export interface MentionSet {
  readonly users: string[]
  room: boolean
}

/** One mention a mode handler found while rendering. */
export interface MentionNode {
  user?: string
  room?: boolean
}

/** A new empty collection. */
export function createMentionSet(): MentionSet {
  return { users: [], room: false }
}

/**
 * Add one handler's mention to a draft's collection.
 * @param set - the draft's collection.
 * @param mention - the mention; a user id or a room mention.
 */
export function addMention(
  set: MentionSet,
  mention: MentionNode | undefined,
): void {
  if (mention === undefined) return
  if (mention.user !== undefined && !set.users.includes(mention.user))
    set.users.push(mention.user)
  if (mention.room === true) set.room = true
}

/** The wire object of one collection; `{}` when it mentions nobody. */
export function mentionWire(set: MentionSet): MatrixMentionWire {
  return {
    ...(set.users.length === 0 ? {} : { user_ids: [...set.users] }),
    ...(set.room ? { room: true } : {}),
  }
}

/** Whether the plain body carries the old standalone `@room` form. */
function bodyMentionsRoom(body: string | undefined): boolean {
  if (body === undefined) return false
  return /(^|\s)@room(?=\s|$)/.test(body)
}

/** Every `at[type=user]` of a decoded tree, in document order. */
function atElements(elements: readonly Element[]): Element<'at'>[] {
  const out: Element<'at'>[] = []
  const walk = (nodes: readonly Element[]) => {
    for (const node of nodes) {
      if (node.type === 'at') {
        if (node.attrs.type === 'user') out.push(node)
        continue
      }
      walk(node.children)
    }
  }
  walk(elements)
  return out
}

/**
 * Decode the mention facts of one inbound event.
 *
 * @param content - the event content, whose `m.mentions` is authoritative when present.
 * @param body - the plain body, for the legacy `@room` form.
 * @param elements - the decoded content tree, for `matrix.to` links and mention labels.
 * @param selfId - the bot's Matrix user id.
 * @returns `self`/`all` flags and the users the message mentions.
 */
export function decodeMentions(
  content: { 'm.mentions'?: MatrixMentionContent },
  body: string | undefined,
  elements: readonly Element[],
  selfId: string,
): MatrixMentions {
  const declared = content['m.mentions']
  const declaredIds = Array.isArray(declared?.user_ids)
    ? declared.user_ids.filter((id): id is string => typeof id === 'string')
    : []
  const users: UserRef[] = []
  const seen = new Set<string>()
  for (const element of atElements(elements)) {
    const id = element.attrs.id
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    users.push({
      id,
      ...(element.attrs.name === undefined ? {} : { name: element.attrs.name }),
    })
  }
  for (const id of declaredIds) {
    if (seen.has(id)) continue
    seen.add(id)
    users.push({ id })
  }
  const selfByElement = users.some((user) => user.id === selfId)
  return {
    self: selfId !== '' && (declaredIds.includes(selfId) || selfByElement),
    all: declared?.room === true || bodyMentionsRoom(body),
    users,
  }
}
