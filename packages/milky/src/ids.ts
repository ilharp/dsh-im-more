/**
 * Identifiers shared by decode, send and the reads.
 *
 * Milky names a conversation by `(message_scene, peer_id)` and a message by `message_seq`, which is only unique inside
 * that conversation. DSH needs ids that are globally unique per bot, readable in logs, and decomposable before a
 * platform call, so both are compound text:
 *
 * - chat: `group:<group_id>` / `private:<user_id>` / `temporary:<user_id>`;
 * - message: `g|f|t:<peer_id>:<message_seq>`;
 * - file part (an upload to the file area, not a message): `g|f|t:<peer_id>:file:<file_id>`.
 */

import type { ChatRef } from '@deepseek-ai/cordis-plugin-im-core'

/** The three Milky message scenes. */
export type MilkyScene = 'friend' | 'group' | 'temp'

/** Scene letter of a message / file part id. */
const SCENE_PREFIX: Record<MilkyScene, string> = {
  group: 'g',
  friend: 'f',
  temp: 't',
}

const PREFIX_SCENE: Record<string, MilkyScene> = {
  g: 'group',
  f: 'friend',
  t: 'temp',
}

/** Chat id prefix of a scene. */
const CHAT_PREFIX: Record<MilkyScene, string> = {
  group: 'group',
  friend: 'private',
  temp: 'temporary',
}

const CHAT_SCENE: Record<string, MilkyScene> = {
  group: 'group',
  private: 'friend',
  temporary: 'temp',
}

/** A decomposed chat id. */
export interface MilkyChatId {
  scene: MilkyScene
  peerId: number
}

/** A decomposed message id. */
export interface MilkyMessageId extends MilkyChatId {
  messageSeq: number
}

/** A decomposed file part id. */
export interface MilkyFilePartId extends MilkyChatId {
  fileId: string
}

/** Chat type DSH sees for a scene. */
export function chatTypeOf(scene: MilkyScene): ChatRef['type'] {
  return scene === 'group' ? 'group' : 'direct'
}

/**
 * Chat id of one scene and peer.
 * @param scene - Milky message scene.
 * @param peerId - group number or user number.
 * @returns the stable chat id.
 */
export function chatIdOf(scene: MilkyScene, peerId: number | string): string {
  return `${CHAT_PREFIX[scene]}:${peerId}`
}

/**
 * Split a chat id back into its scene and peer.
 * @param chatId - chat id as this adapter writes it.
 * @returns the parts, or `undefined` for a chat id of another adapter.
 */
export function decodeChatId(chatId: string): MilkyChatId | undefined {
  const match = /^(group|private|temporary):(\d+)$/.exec(chatId)
  if (!match) return
  const scene = CHAT_SCENE[match[1]!]!
  const peerId = Number(match[2])
  if (!Number.isSafeInteger(peerId)) return
  return { scene, peerId }
}

/**
 * Chat reference of one scene and peer.
 * @param scene - Milky message scene.
 * @param peerId - group number or user number.
 * @param name - chat name, when the event carries one.
 * @returns the chat reference.
 */
export function chatRefOf(
  scene: MilkyScene,
  peerId: number,
  name?: string,
): ChatRef {
  return {
    id: chatIdOf(scene, peerId),
    type: chatTypeOf(scene),
    ...(name === undefined || name === '' ? {} : { name }),
  }
}

/**
 * Message id of one platform message.
 * @param scene - Milky message scene.
 * @param peerId - group number or user number.
 * @param messageSeq - `message_seq` inside that conversation.
 * @returns the message id.
 */
export function messageIdOf(
  scene: MilkyScene,
  peerId: number,
  messageSeq: number,
): string {
  return `${SCENE_PREFIX[scene]}:${peerId}:${messageSeq}`
}

/**
 * Split a message id back into scene, peer and sequence.
 * @param id - message id as this adapter writes it.
 * @returns the parts, or `undefined` when `id` is not a message id (a file part id included).
 */
export function decodeMessageId(id: string): MilkyMessageId | undefined {
  const match = /^([gft]):(\d+):(\d+)$/.exec(id)
  if (!match) return
  const scene = PREFIX_SCENE[match[1]!]!
  const peerId = Number(match[2])
  const messageSeq = Number(match[3])
  if (!Number.isSafeInteger(peerId) || !Number.isSafeInteger(messageSeq)) return
  return { scene, peerId, messageSeq }
}

/**
 * File part id of one upload to the QQ file area.
 * @param scene - Milky message scene of the chat.
 * @param peerId - group number or user number.
 * @param fileId - platform `file_id` the upload returned.
 * @returns the file part id.
 */
export function filePartIdOf(
  scene: MilkyScene,
  peerId: number,
  fileId: string,
): string {
  return `${SCENE_PREFIX[scene]}:${peerId}:file:${fileId}`
}

/**
 * Split a file part id back into scene, peer and file id.
 * @param id - part id as this adapter writes it.
 * @returns the parts, or `undefined` when `id` is not a file part id.
 */
export function decodeFilePartId(id: string): MilkyFilePartId | undefined {
  const match = /^([gft]):(\d+):file:(.+)$/.exec(id)
  if (!match) return
  return {
    scene: PREFIX_SCENE[match[1]!]!,
    peerId: Number(match[2]),
    fileId: match[3]!,
  }
}

/**
 * Whether a decomposed id names the given chat.
 * @param scene - scene of the id.
 * @param peerId - peer of the id.
 * @param chat - chat id the caller is sending into.
 * @returns true when they describe the same conversation.
 */
export function idNamesChat(
  scene: MilkyScene,
  peerId: number,
  chat: MilkyChatId | undefined,
): boolean {
  return chat !== undefined && chat.scene === scene && chat.peerId === peerId
}

/** Scene token of the `/files/:scene/:peer/:fileId` internal route. */
export function fileSceneToken(
  scene: MilkyScene,
): 'group' | 'private' | 'temp' {
  return scene === 'group' ? 'group' : scene === 'friend' ? 'private' : 'temp'
}

/**
 * Event id of one recall, unique per recalled message.
 * @param scene - scene of the recalled message.
 * @param peerId - peer of the recalled message.
 * @param messageSeq - sequence of the recalled message.
 * @returns the event id.
 */
export function recallEventId(
  scene: MilkyScene,
  peerId: number,
  messageSeq: number,
): string {
  return `recall:${SCENE_PREFIX[scene]}:${peerId}:${messageSeq}`
}

/**
 * Event id of one reaction change. `isAdd` is part of the key because the same user may add and remove the same
 * reaction more than once.
 *
 * @param groupId - group the reaction happened in.
 * @param messageSeq - reacted message sequence.
 * @param userId - user who reacted.
 * @param reactionType - `face` or `emoji`.
 * @param faceId - reaction id.
 * @param isAdd - whether the reaction was added (`false` = removed).
 * @returns the event id.
 */
export function reactionEventId(
  groupId: number,
  messageSeq: number,
  userId: number,
  reactionType: string,
  faceId: string,
  isAdd: boolean,
): string {
  return `reaction:${groupId}:${messageSeq}:${userId}:${reactionType}:${faceId}:${isAdd ? 1 : 0}`
}
