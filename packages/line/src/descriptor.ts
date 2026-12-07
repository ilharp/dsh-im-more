import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'line',
  name: 'LINE',
  intro: '用 LINE 开发者控制台的频道凭据接入 Messaging API。',
  fields: [
    {
      key: 'selfId',
      label: 'Bot 用户 ID',
      kind: 'text',
      required: true,
      primary: true,
      help: '频道的机器人用户 ID，形如 U…。',
    },
    {
      key: 'publicUrl',
      label: '公网地址',
      kind: 'url',
      required: true,
      placeholder: 'https://im.example.com',
      help: '能被 LINE 回调访问的 https 地址。',
    },
    {
      key: 'channelAccessToken',
      label: '频道访问令牌',
      kind: 'text',
      required: true,
      secret: true,
      help: 'Messaging API 的长期频道访问令牌。',
    },
    {
      key: 'channelSecret',
      label: '频道密钥',
      kind: 'text',
      required: true,
      secret: true,
      help: 'Messaging API 设置页的 Channel secret，用于校验 Webhook 签名。',
    },
    {
      key: 'path',
      label: 'Webhook 路径',
      kind: 'text',
      required: false,
      default: '/line/webhook',
    },
  ],
  needsWebServer: true,
  helpUrl: 'https://developers.line.biz/console/',
}
