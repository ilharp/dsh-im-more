export interface WebhookBody {
  object: string
  entry: Entry[]
}

export interface Entry {
  id: string
  time: number
  uid: string
  changes: Change[]
}

export interface Change {
  // Meta pushes other change families (`account_update`, `message_template_status_update`, …); widening the literal
  // keeps the decoder's non-`messages` branches reachable.
  field: string
  value: MessageValue
}

export interface MessageValue {
  messaging_product: string
  metadata: {
    display_phone_number: string
    phone_number_id: string
  }
  contacts?: {
    profile: {
      name: string
    }
    wa_id: string
  }[]
  messages?: MessageBody[]
  // Delivery receipts; they carry no message of their own and never reach the message store.
  statuses?: StatusBody[]
  // Subscription or permission failures Meta reports inside a change.
  errors?: unknown[]
}

export interface StatusBody {
  id: string
  status: 'sent' | 'delivered' | 'read' | 'failed'
  timestamp: string
  recipient_id: string
  errors?: {
    code: number
    title?: string
    message?: string
    error_data?: {
      details?: string
    }
  }[]
}

export interface MessageBodyBase {
  from: string
  id: string
  timestamp: string
  // A message of a group carries the group it was sent to; such a message is not a direct chat.
  group_id?: string
  context?: {
    from: string
    id: string
  }
}

export interface ReceivedMedia {
  filename?: string
  caption?: string
  mime_type: string
  sha256: string
  id: string
  animated?: boolean
  // A voice note is an `audio` message the sender recorded in the app.
  voice?: boolean
}

export interface MessageBodyText extends MessageBodyBase {
  type: 'text'
  text: {
    body: string
  }
}

export interface MessageBodyMedia extends MessageBodyBase {
  type: 'image' | 'audio' | 'video' | 'document'
  image?: ReceivedMedia
  audio?: ReceivedMedia
  video?: ReceivedMedia
  document?: ReceivedMedia
}

export interface MessageBodySticker extends MessageBodyBase {
  type: 'sticker'
  sticker?: ReceivedMedia
}

export interface MessageBodyLocation extends MessageBodyBase {
  type: 'location'
  location: {
    latitude: number
    longitude: number
  }
}

export interface MessageBodyInteractive extends MessageBodyBase {
  type: 'interactive'
  interactive: {
    type: 'button_reply'
    button_reply: {
      id: string
      title: string
    }
  } | {
    type: 'list_reply'
    list_reply: {
      id: string
      title: string
    }
  }
}

export interface MessageBodyReaction extends MessageBodyBase {
  type: 'reaction'
  reaction: {
    message_id: string
    // An empty emoji removes the reaction.
    emoji: string
  }
}

export interface MessageBodyButton extends MessageBodyBase {
  type: 'button'
  button: {
    payload?: string
    text: string
  }
}

export interface MessageBodyContacts extends MessageBodyBase {
  type: 'contacts'
  contacts: {
    name: {
      formatted_name: string
    }
    phones?: {
      phone?: string
      wa_id?: string
      type?: string
    }[]
  }[]
}

export interface MessageBodySystem extends MessageBodyBase {
  type: 'system'
  system: {
    body: string
    type?: string
  }
}

export type MessageBody =
  | MessageBodyText
  | MessageBodyMedia
  | MessageBodySticker
  | MessageBodyLocation
  | MessageBodyInteractive
  | MessageBodyReaction
  | MessageBodyButton
  | MessageBodyContacts
  | MessageBodySystem

export interface SendMessageBase {
  messaging_product: 'whatsapp'
  recipient_type: 'individual'
  to: string
  // The message this send answers; only the first request of a logical message carries it.
  context?: {
    message_id: string
  }
}

export type SendMessage =
  SendTextMessage |
  SendMediaMessage<'image'> |
  SendMediaMessage<'audio'> |
  SendMediaMessage<'video'> |
  SendMediaMessage<'document'> |
  SendMediaMessage<'sticker'> |
  SendButtonMessage |
  SendReactionMessage

export interface SendTextMessage extends SendMessageBase {
  type: 'text'
  text: {
    body: string
    preview_url?: boolean
  }
}

export interface Button {
  type: 'reply'
  title: string
  id: string
}

/** https://developers.facebook.com/docs/whatsapp/on-premises/reference/messages#interactive-object */
export interface SendButtonMessage extends SendMessageBase {
  type: 'button'
  header?: object
  body: {
    text: string
  }
  footer?: {
    text: string
  }
  action: {
    buttons: Button[]
  }
}

export type MediaType = 'image' | 'audio' | 'video' | 'document' | 'sticker'

type MediaDetail = { id?: string; link?: string }

interface Media {
  image?: MediaDetail
  audio?: MediaDetail
  video?: MediaDetail
  document?: MediaDetail
  sticker?: MediaDetail
}

export interface SendMediaMessage<T extends MediaType> extends SendMessageBase, Media {
  type: T
}

/** https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages#reaction-messages */
export interface SendReactionMessage extends SendMessageBase {
  type: 'reaction'
  reaction: {
    message_id: string
    emoji: string
  }
}
