/**
 * The room cache and the one-shot full-state `/sync` that fills it.
 *
 * Application Service pushes carry events only: no room list, name, member set or summary. `connect` therefore asks the
 * homeserver for one full-state sync (`full_state=true` makes the answer immediate, so it is a query, not a poll),
 * uses the joined rooms for names/members/summaries/`m.direct`/encryption markers, and joins the invited rooms when
 * `autoJoin` is on. The same query runs once more after the bot joins a room on its own.
 *
 * A room is reported as direct when the bot's own `m.direct` names it, else when the summary says two joined members,
 * else when the observed joined members are exactly the bot and one other user. Everything else is a group.
 */

import type { Sync } from './types.ts'

/** One member the cache has seen, with the display name its state events carried. */
export interface CachedMember {
  joined: boolean
  displayname?: string
}

/** The cached state of one room. */
export interface CachedRoom {
  name?: string
  members: Map<string, CachedMember>
  /** `summary['m.joined_member_count']` of the full-state sync. */
  joinedMemberCount?: number
  encrypted: boolean
}

/** A minimal client surface the enumeration needs (the migrated `Internal` satisfies it). */
export interface RoomEnumerator {
  sync(fullState?: boolean): Promise<Sync>
}

/** The rooms the bot's own `m.direct` account data names. */
function directRoomIds(sync: Sync): string[] {
  const out: string[] = []
  for (const event of sync.account_data?.events ?? []) {
    if (event.type !== 'm.direct') continue
    const content = event.content as Record<string, unknown>
    for (const value of Object.values(content)) {
      if (!Array.isArray(value)) continue
      for (const roomId of value) {
        if (typeof roomId === 'string') out.push(roomId)
      }
    }
  }
  return out
}

/** In-memory room state shared by decode, enumeration and member reads. */
export class RoomCache {
  private readonly rooms = new Map<string, CachedRoom>()
  private readonly directRooms = new Set<string>()

  /** The cached state of one room, created on first use. */
  room(roomId: string): CachedRoom {
    let room = this.rooms.get(roomId)
    if (room === undefined) {
      room = { members: new Map(), encrypted: false }
      this.rooms.set(roomId, room)
    }
    return room
  }

  /** The room name last seen, if any. */
  nameOf(roomId: string): string | undefined {
    return this.rooms.get(roomId)?.name
  }

  /** The display name last seen for one member of a room. */
  displayNameOf(roomId: string, userId: string): string | undefined {
    return this.rooms.get(roomId)?.members.get(userId)?.displayname
  }

  /** Whether a room's state says it enabled end-to-end encryption. */
  isEncrypted(roomId: string): boolean {
    return this.rooms.get(roomId)?.encrypted === true
  }

  /**
   * Record that a room is encrypted.
   * @param roomId - the room.
   * @returns true when this is the first observation, so the caller logs its warning once.
   */
  markEncrypted(roomId: string): boolean {
    const room = this.room(roomId)
    if (room.encrypted) return false
    room.encrypted = true
    return true
  }

  /** Record one `m.room.name` event. */
  setName(roomId: string, name: string): void {
    this.room(roomId).name = name
  }

  /** Record one `m.room.member` event. */
  applyMember(
    roomId: string,
    userId: string,
    membership: string | undefined,
    displayname: string | undefined,
  ): void {
    const room = this.room(roomId)
    const member = room.members.get(userId) ?? { joined: false }
    member.joined = membership === 'join'
    if (displayname !== undefined) member.displayname = displayname
    room.members.set(userId, member)
  }

  /** The joined members of one room, in insertion order. */
  joinedMembers(roomId: string): string[] {
    const room = this.rooms.get(roomId)
    if (room === undefined) return []
    return [...room.members]
      .filter(([, member]) => member.joined)
      .map(([userId]) => userId)
  }

  /**
   * Whether a room is a direct chat.
   * @param roomId - the room.
   * @param selfId - the bot's Matrix user id.
   * @returns true for a room the judgement chain reports as direct.
   */
  isDirect(roomId: string, selfId: string): boolean {
    if (this.directRooms.has(roomId)) return true
    const room = this.rooms.get(roomId)
    if (room === undefined) return false
    if (room.joinedMemberCount === 2) return true
    const joined = [...room.members.values()].filter((member) => member.joined)
    return joined.length === 2 && room.members.get(selfId)?.joined === true
  }

  /** Record one state event that arrived by push. */
  applyStateEvent(
    roomId: string,
    type: string,
    stateKey: string | undefined,
    content: Record<string, unknown>,
  ): void {
    switch (type) {
      case 'm.room.name':
        if (typeof content.name === 'string') this.setName(roomId, content.name)
        return
      case 'm.room.member':
        if (stateKey !== undefined) {
          this.applyMember(
            roomId,
            stateKey,
            typeof content.membership === 'string'
              ? content.membership
              : undefined,
            typeof content.displayname === 'string'
              ? content.displayname
              : undefined,
          )
        }
        return
      case 'm.room.encryption':
        this.markEncrypted(roomId)
        return
    }
  }

  /**
   * Apply one full-state sync answer.
   * @param sync - the answer of `GET /client/v3/sync?full_state=true`.
   * @param selfId - the bot's Matrix user id.
   * @returns the rooms that invited the bot, in answer order.
   */
  applySync(sync: Sync, selfId: string): string[] {
    for (const roomId of directRoomIds(sync)) this.directRooms.add(roomId)

    for (const [roomId, joined] of Object.entries(sync.rooms?.join ?? {})) {
      const room = this.room(roomId)
      for (const event of joined.state?.events ?? []) {
        this.applyStateEvent(
          roomId,
          event.type,
          event.state_key,
          event.content as Record<string, unknown>,
        )
      }
      const count = joined.summary?.['m.joined_member_count']
      if (typeof count === 'number') room.joinedMemberCount = count
    }

    const invites: string[] = []
    for (const [roomId, invited] of Object.entries(sync.rooms?.invite ?? {})) {
      let invitedSelf = false
      for (const event of invited.invite_state?.events ?? []) {
        this.applyStateEvent(
          roomId,
          event.type,
          event.state_key,
          event.content as Record<string, unknown>,
        )
        if (
          event.type === 'm.room.member' &&
          event.state_key === selfId &&
          (event.content as { membership?: string }).membership === 'invite'
        ) {
          invitedSelf = true
        }
      }
      if (invitedSelf) invites.push(roomId)
    }
    return invites
  }
}

/**
 * Run the one-shot full-state sync and apply it.
 *
 * The response's `next_batch` is deliberately dropped: an Application Service has no cursor, and the timeline of this
 * query is history that the host's store already owns.
 *
 * @param internal - the room enumerator (the migrated `Internal`).
 * @param cache - the room cache to fill.
 * @param selfId - the bot's Matrix user id.
 * @returns the rooms that invited the bot.
 */
export async function enumerateRooms(
  internal: RoomEnumerator,
  cache: RoomCache,
  selfId: string,
): Promise<string[]> {
  const sync = await internal.sync(true)
  return cache.applySync(sync, selfId)
}
