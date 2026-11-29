import {
  PlatformError,
  type MessageHandle,
  type SendContext,
  type SentPart,
  type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Config } from './config.ts'
import { classifyTelegramError, isNotModified } from './errors.ts'
import type { MediaStaging } from './media.ts'
import type { TelegramPayload } from './modes/shared.ts'
import type { InlineKeyboardMarkup, Message } from './types/index.ts'
import type { Internal } from './types/internal.ts'

/** Everything `sendPayload` / `editPayload` / `deletePart` need from the adapter. */
export interface TelegramSendDeps {
  readonly internal: Internal
  readonly config: Config
  readonly staging: MediaStaging
  readonly sendMedia: (
    method: string,
    form: FormData,
    signal: AbortSignal | undefined,
  ) => Promise<Message>
  readonly sendMediaGroup: (
    form: FormData,
    signal: AbortSignal | undefined,
  ) => Promise<Message[]>
}

/** Telegram method for one single-media payload. */
function sendMethod(kind: string): string {
  switch (kind) {
    case 'photo':
      return 'sendPhoto'
    case 'video':
      return 'sendVideo'
    case 'audio':
      return 'sendAudio'
    case 'animation':
      return 'sendAnimation'
    default:
      return 'sendDocument'
  }
}

/** Multipart field name of one media kind. */
function mediaField(kind: string): string {
  switch (kind) {
    case 'photo':
      return 'photo'
    case 'video':
      return 'video'
    case 'audio':
      return 'audio'
    case 'animation':
      return 'animation'
    default:
      return 'document'
  }
}

/** The inline keyboard a payload carries, if any. */
function markupOf(payload: TelegramPayload): InlineKeyboardMarkup | undefined {
  return payload.buttons === undefined
    ? undefined
    : { inline_keyboard: payload.buttons }
}

/** Put the fields every send request shares into a multipart form. */
function appendCommon(
  form: FormData,
  payload: TelegramPayload,
  threadId: number | undefined,
): void {
  form.set('chat_id', payload.chatId)
  if (threadId !== undefined) form.set('message_thread_id', String(threadId))
  if (payload.replyTo !== undefined) {
    form.set(
      'reply_parameters',
      JSON.stringify({
        message_id: payload.replyTo,
        allow_sending_without_reply: true,
      }),
    )
  }
  if (payload.caption !== undefined && payload.caption !== '') {
    form.set('caption', payload.caption)
    if (payload.parseMode !== undefined)
      form.set('parse_mode', payload.parseMode)
  }
  const markup = markupOf(payload)
  if (markup !== undefined) form.set('reply_markup', JSON.stringify(markup))
}

/** Wrap staged bytes in a named blob for multipart upload. */
function blobOf(staged: {
  data: Uint8Array
  name: string
  mime?: string | undefined
}): Blob {
  return new Blob(
    [staged.data],
    staged.mime === undefined ? {} : { type: staged.mime },
  )
}

/**
 * The published part of one sent message.
 *
 * @param message - the Telegram message the send answered with.
 * @param mediaKeys - staged media keys the request carried, when it carried media.
 * @returns the part, with the media keys recorded in `raw` for a later edit check.
 */
function partOf(message: Message, mediaKeys?: readonly string[]): SentPart {
  const id = message.message_id
  // The request already reached the platform, so an answer without an id is a published outcome, not a refusal.
  if (id === undefined)
    throw new PlatformError(
      'invalid',
      'telegram: the Bot API answered without a message id',
      { published: 'unknown' },
    )
  return {
    id: String(id),
    kind: 'message',
    time: message.date === undefined ? Date.now() : message.date * 1000,
    ...(message.message_thread_id === undefined
      ? {}
      : { thread: { id: String(message.message_thread_id) } }),
    ...(mediaKeys === undefined ? {} : { raw: { mediaKeys } }),
  }
}

/** Media keys recorded in `SentPart.raw` by {@link partOf}, absent on a handle rebuilt after a restart. */
function recordedMediaKeys(part: SentPart): readonly string[] | undefined {
  const raw = part.raw
  if (typeof raw !== 'object' || raw === null || !('mediaKeys' in raw))
    return undefined
  const keys = (raw as { mediaKeys?: string[] }).mediaKeys
  return Array.isArray(keys) ? keys : undefined
}

/** Whether an edit still targets the media the part was published with. */
function sameMediaKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index])
}

/** Look one staged media item up, failing before any request when it expired. */
function stagedOf(deps: TelegramSendDeps, key: string) {
  const staged = deps.staging.get(key)
  if (staged === undefined) {
    throw new PlatformError(
      'invalid',
      'telegram: the staged media bytes expired before send; nothing was published',
      {
        published: 'no',
      },
    )
  }
  return staged
}

/** Thread id carried by an adapter referrer, when the target asks to follow it. */
function referrerThread(referrer: unknown): number | undefined {
  if (
    typeof referrer !== 'object' ||
    referrer === null ||
    !('threadId' in referrer)
  )
    return undefined
  const value = (referrer as { threadId?: unknown }).threadId
  return typeof value === 'string' && /^\d+$/.test(value)
    ? Number(value)
    : undefined
}

/**
 * Send one serialized payload.
 *
 * @param deps - adapter services.
 * @param payload - the serialized draft.
 * @param target - the chat (and thread) the payload goes to.
 * @param ctx - core send context (signal, part index).
 * @returns the published part.
 */
export async function sendPayload(
  deps: TelegramSendDeps,
  payload: TelegramPayload,
  target: Target,
  ctx: SendContext,
): Promise<SentPart> {
  const signal = ctx.options.signal
  const markup = markupOf(payload)
  const threadId =
    payload.threadId ??
    (target.thread === true ? referrerThread(target.referrer) : undefined)
  if (payload.kind === 'text') {
    const linkPreview = deps.config.linkPreview
      ? {}
      : { link_preview_options: { is_disabled: true } }
    const message = await deps.internal.sendMessage(
      {
        chat_id: payload.chatId,
        text: payload.text ?? '',
        ...(payload.parseMode === undefined
          ? {}
          : { parse_mode: payload.parseMode }),
        ...(threadId === undefined ? {} : { message_thread_id: threadId }),
        ...(payload.replyTo === undefined
          ? {}
          : {
              reply_parameters: {
                message_id: payload.replyTo,
                allow_sending_without_reply: true,
              },
            }),
        ...(markup === undefined ? {} : { reply_markup: markup }),
        ...linkPreview,
      },
      signal,
    )
    return partOf(message)
  }

  const items = payload.media ?? []
  const first = items[0]
  if (first === undefined)
    throw new PlatformError(
      'invalid',
      'telegram: media payload without media',
      { published: 'no' },
    )

  if (payload.kind === 'album') {
    const form = new FormData()
    const media = items.map((item, index) => {
      form.append(
        `file${index}`,
        blobOf(stagedOf(deps, item.key)),
        item.name || `file${index}`,
      )
      return {
        type: item.kind,
        media: `attach://file${index}`,
        ...(index !== 0 ||
        payload.caption === undefined ||
        payload.caption === ''
          ? {}
          : {
              caption: payload.caption,
              ...(payload.parseMode === undefined
                ? {}
                : { parse_mode: payload.parseMode }),
            }),
      }
    })
    // `sendMediaGroup` accepts no caption, parse_mode or reply_markup fields: the
    // caption rides the first media item.
    form.set('chat_id', payload.chatId)
    if (threadId !== undefined) form.set('message_thread_id', String(threadId))
    if (payload.replyTo !== undefined) {
      form.set(
        'reply_parameters',
        JSON.stringify({
          message_id: payload.replyTo,
          allow_sending_without_reply: true,
        }),
      )
    }
    form.set('media', JSON.stringify(media))
    const messages = await deps.sendMediaGroup(form, signal)
    const head = messages[0]
    if (head === undefined)
      throw new PlatformError(
        'invalid',
        'telegram: sendMediaGroup returned no messages',
      )
    const part = partOf(
      head,
      items.map((item) => item.key),
    )
    // `partOf` refused an answer without an id, so the head carries one.
    const headId = head.message_id!
    const aliases = messages
      .slice(1)
      .flatMap((message) =>
        message.message_id === undefined ? [] : [String(message.message_id)],
      )
    // An album carries no keyboard, so a keyboard message answers its first item instead of being dropped.
    if (payload.buttons !== undefined && payload.buttons.length > 0) {
      let keyboard: Message
      try {
        keyboard = await deps.internal.sendMessage(
          {
            chat_id: payload.chatId,
            // The caption already rides the first album item; the keyboard message carries no body of its own.
            text: '\u2060',
            ...(payload.parseMode === undefined
              ? {}
              : { parse_mode: payload.parseMode }),
            ...(threadId === undefined ? {} : { message_thread_id: threadId }),
            reply_parameters: {
              message_id: headId,
              allow_sending_without_reply: true,
            },
            reply_markup: { inline_keyboard: payload.buttons },
          },
          signal,
        )
      } catch (error) {
        // The album is already on the platform, so the outcome is unknown even when Telegram refused the keyboard.
        const cause = classifyTelegramError(error)
        throw new PlatformError(cause.kind, cause.message, {
          ...(cause.code === undefined ? {} : { code: cause.code }),
          ...(cause.retryAfterMs === undefined
            ? {}
            : { retryAfterMs: cause.retryAfterMs }),
          published: 'unknown',
          cause,
        })
      }
      aliases.push(String(keyboard.message_id))
    }
    return aliases.length === 0 ? part : { ...part, aliases }
  }

  const form = new FormData()
  appendCommon(form, payload, threadId)
  form.append(
    mediaField(first.kind),
    blobOf(stagedOf(deps, first.key)),
    first.name || 'file',
  )
  const message = await deps.sendMedia(sendMethod(first.kind), form, signal)
  return partOf(message, [first.key])
}

/**
 * Edit one published message in place.
 *
 * Text messages use `editMessageText`; media messages edit their caption. An
 * edit cannot replace the media, and a caption edit without a caption or a
 * keyboard would publish nothing, so both are refused for the caller to
 * withdraw and resend.
 *
 * @param deps - adapter services.
 * @param part - the published part.
 * @param payload - the freshly serialized draft.
 * @param handle - the message handle (carries the target chat).
 * @param signal - cancellation.
 */
export async function editPayload(
  deps: TelegramSendDeps,
  part: SentPart,
  payload: TelegramPayload,
  handle: MessageHandle,
  signal?: AbortSignal,
): Promise<void> {
  const messageId = Number(part.id)
  if (!Number.isSafeInteger(messageId)) {
    throw new PlatformError(
      'invalid',
      `telegram: "${part.id}" is not a Telegram message id`,
    )
  }
  const markup =
    payload.buttons === undefined
      ? { inline_keyboard: [] }
      : { inline_keyboard: payload.buttons }
  try {
    if (payload.kind === 'text') {
      await deps.internal.editMessageText(
        {
          chat_id: handle.target.chat.id,
          message_id: messageId,
          text: payload.text ?? '',
          ...(payload.parseMode === undefined
            ? {}
            : { parse_mode: payload.parseMode }),
          reply_markup: markup,
          ...(deps.config.linkPreview
            ? {}
            : { link_preview_options: { is_disabled: true } }),
        },
        signal,
      )
      return
    }
    const caption = payload.caption ?? ''
    const recorded = recordedMediaKeys(part)
    if (recorded !== undefined) {
      const edited = (payload.media ?? []).map((item) => item.key)
      if (!sameMediaKeys(recorded, edited)) {
        throw new PlatformError(
          'invalid',
          'telegram: an edit cannot replace media; withdraw and resend the message instead',
          { published: 'no' },
        )
      }
    }
    // Telegram has no empty-caption edit: an empty caption with no keyboard would silently do nothing.
    if (
      caption === '' &&
      (payload.buttons === undefined || payload.buttons.length === 0)
    ) {
      throw new PlatformError(
        'invalid',
        'telegram: a media edit needs a caption or a keyboard; withdraw and resend the message instead',
        { published: 'no' },
      )
    }
    await deps.internal.editMessageCaption(
      {
        chat_id: handle.target.chat.id,
        message_id: messageId,
        caption,
        ...(payload.parseMode === undefined
          ? {}
          : { parse_mode: payload.parseMode }),
        reply_markup: markup,
      },
      signal,
    )
  } catch (error) {
    if (isNotModified(error)) return
    throw error
  }
}

/**
 * Delete one published message.
 *
 * @param deps - adapter services.
 * @param part - the published part.
 * @param handle - the message handle (carries the target chat).
 */
export async function deletePart(
  deps: TelegramSendDeps,
  part: SentPart,
  handle: MessageHandle,
): Promise<void> {
  const messageId = Number(part.id)
  if (!Number.isSafeInteger(messageId)) {
    throw new PlatformError(
      'invalid',
      `telegram: "${part.id}" is not a Telegram message id`,
    )
  }
  await deps.internal.deleteMessage({
    chat_id: handle.target.chat.id,
    message_id: messageId,
  })
}
