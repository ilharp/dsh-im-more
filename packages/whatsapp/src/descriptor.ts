import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'whatsapp',
  name: 'WhatsApp',
  intro: '用 Meta 开发者平台的 Cloud API 凭据接入。',
  fields: [
    {
      key: 'phoneNumberId',
      label: 'Phone Number ID',
      kind: 'text',
      required: true,
      primary: true,
      help: 'WhatsApp Business 账号的电话号码 ID。',
    },
    {
      key: 'path',
      label: 'Webhook 路径',
      kind: 'text',
      required: false,
      default: '/whatsapp/webhook',
    },
    {
      key: 'systemToken',
      label: '系统用户令牌',
      kind: 'text',
      required: true,
      secret: true,
      help: '永久访问令牌（System User Token）。',
    },
    {
      key: 'verifyToken',
      label: '校验令牌',
      kind: 'text',
      required: true,
      secret: true,
      help: 'Webhook 订阅时自定义的 verify token。',
    },
    {
      key: 'appSecret',
      label: '应用密钥',
      kind: 'text',
      required: true,
      secret: true,
      help: '应用的 App Secret，用于校验 Webhook 签名。',
    },
  ],
  needsWebServer: true,
  helpUrl:
    'https://developers.facebook.com/docs/whatsapp/cloud-api/get-started',
}
