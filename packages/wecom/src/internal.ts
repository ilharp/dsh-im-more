import type { WecomBot } from './bot.ts'
import type { WecomPayload } from './modes/shared.ts'
import { download, invoke } from './request.ts'
import type { WecomTokenAnswer } from './token.ts'

/** Answer of `GET /cgi-bin/gettoken`; the token cache reads it. */
export type { WecomTokenAnswer }

/** Answer of `GET /cgi-bin/agent/get`. */
export interface AgentGetAnswer {
  errcode?: number
  errmsg?: string
  agentid?: number | string
  name?: string
  square_logo_url?: string
}

/** Answer of `GET /cgi-bin/user/get`. */
export interface UserGetAnswer {
  errcode?: number
  errmsg?: string
  userid?: string
  name?: string
}

/** Answer of `POST /cgi-bin/message/send`. */
export interface MessageSendAnswer {
  errcode?: number
  errmsg?: string
  /** `|`-separated userids that do not exist or are outside the application's visible range. */
  invaliduser?: string
  invalidparty?: string
  invalidtag?: string
  /** `|`-separated userids inside the range but without a basic API licence. */
  unlicenseduser?: string
  msgid?: string
  /** Only a card that may be updated later carries one. */
  response_code?: string
}

/** Answer of `POST /cgi-bin/media/upload`. */
export interface MediaUploadAnswer {
  errcode?: number
  errmsg?: string
  type?: string
  media_id?: string
  created_at?: number
}

/** Answer of `POST /cgi-bin/message/recall`, `update_template_card` and `appchat/send`. */
export interface WecomStatusAnswer {
  errcode?: number
  errmsg?: string
  msgid?: string
}

/** One `update_template_card` request. */
export interface UpdateTemplateCardInput {
  userids: string[]
  agentid: number
  response_code: string
  template_card?: object
  button?: { replace_name: string }
}

/** One `appchat/send` request: the platform's group-chat surface, which no adapter hook uses. */
export interface AppchatSendInput {
  chatid: string
  msgtype: string
  [field: string]: unknown
}

/**
 * The mapped WeCom REST surface: one method per platform endpoint of the adapter's scope, and nothing hand-written on
 * top of it.
 *
 * Every method goes through `request.ts`, so `access_token` injection, `errcode` unwrapping and the refresh-and-retry of
 * a refused token are identical for all of them.
 */
export class Internal {
  constructor(private readonly bot: WecomBot) {}

  /**
   * Exchange the enterprise credentials for an application `access_token`.
   *
   * @param input - the enterprise id and the application secret.
   * @returns the token envelope, with `expires_in`.
   */
  async getToken(input: {
    corpid: string
    corpsecret: string
  }): Promise<WecomTokenAnswer> {
    return await invoke<WecomTokenAnswer>(
      this.bot,
      'GET',
      '/cgi-bin/gettoken',
      {
        params: { corpid: input.corpid, corpsecret: input.corpsecret },
      },
    )
  }

  /**
   * Read one application's own description.
   *
   * @param input - the numeric `AgentID`.
   * @returns the application envelope, with `name` and `square_logo_url`.
   */
  async agentGet(input: { agentid: number }): Promise<AgentGetAnswer> {
    return await invoke<AgentGetAnswer>(this.bot, 'GET', '/cgi-bin/agent/get', {
      params: { agentid: input.agentid },
    })
  }

  /**
   * Read one member of the enterprise address book.
   *
   * @param input - the member userid.
   * @returns the member envelope, with `name` when the application may see it.
   */
  async userGet(input: { userid: string }): Promise<UserGetAnswer> {
    return await invoke<UserGetAnswer>(this.bot, 'GET', '/cgi-bin/user/get', {
      params: { userid: input.userid },
    })
  }

  /**
   * Push one application message.
   *
   * @param input - the exact `message/send` body.
   * @returns the send envelope, with `msgid` and the invalid-recipient lists.
   */
  async messageSend(input: WecomPayload): Promise<MessageSendAnswer> {
    return await invoke<MessageSendAnswer>(
      this.bot,
      'POST',
      '/cgi-bin/message/send',
      {
        data: input,
      },
    )
  }

  /**
   * Upload one temporary media file.
   *
   * @param input - the platform media type (`image`, `voice`, `video`, `file`) and the multipart form.
   * @returns the upload envelope, with `media_id` and `created_at`.
   */
  async mediaUpload(
    input: { type: string; media: FormData },
    signal?: AbortSignal,
  ): Promise<MediaUploadAnswer> {
    return await invoke<MediaUploadAnswer>(
      this.bot,
      'POST',
      '/cgi-bin/media/upload',
      {
        params: { type: input.type },
        data: input.media,
        ...(signal === undefined ? {} : { signal }),
      },
    )
  }

  /**
   * Download the bytes of one temporary media file.
   *
   * @param input - the `media_id` the callback carried.
   * @param signal - cancellation.
   * @returns the answer as it arrived: the bytes, or the platform's JSON refusal.
   */
  async mediaGet(
    input: { media_id: string },
    signal?: AbortSignal,
  ): Promise<Response> {
    return await download(
      this.bot,
      '/cgi-bin/media/get',
      { media_id: input.media_id },
      signal,
    )
  }

  /**
   * Recall one published application message.
   *
   * @param input - the `msgid` the send answer carried.
   * @returns the status envelope.
   */
  async messageRecall(input: { msgid: string }): Promise<WecomStatusAnswer> {
    return await invoke<WecomStatusAnswer>(
      this.bot,
      'POST',
      '/cgi-bin/message/recall',
      {
        data: { msgid: input.msgid },
      },
    )
  }

  /**
   * Update one button-interaction card, within the platform's 72-hour, single-use window.
   *
   * @param input - the recipients, the card identity and the new card or button.
   * @returns the status envelope.
   */
  async updateTemplateCard(
    input: UpdateTemplateCardInput,
  ): Promise<WecomStatusAnswer> {
    return await invoke<WecomStatusAnswer>(
      this.bot,
      'POST',
      '/cgi-bin/message/update_template_card',
      {
        data: input,
      },
    )
  }

  /**
   * Send one message into an application group chat.
   *
   * @param input - the group chat id and the message fields.
   * @returns the send envelope.
   */
  async appchatSend(input: AppchatSendInput): Promise<WecomStatusAnswer> {
    return await invoke<WecomStatusAnswer>(
      this.bot,
      'POST',
      '/cgi-bin/appchat/send',
      {
        data: input,
      },
    )
  }
}
