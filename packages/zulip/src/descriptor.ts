import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'zulip',
  name: 'Zulip',
  intro: '用 Zulip 机器人的邮箱与 API Key 接入。',
  fields: [
    {
      key: 'email',
      label: '机器人邮箱',
      kind: 'text',
      required: true,
      primary: true,
      help: '机器人账号的登录邮箱，形如 xxx-bot@zulip.example.com。',
    },
    {
      key: 'baseUrl',
      label: 'Zulip 地址',
      kind: 'url',
      required: true,
      placeholder: 'https://chat.example.com',
      help: 'Zulip 服务器的根地址。',
    },
    {
      key: 'apiKey',
      label: 'API Key',
      kind: 'text',
      required: true,
      secret: true,
      help: '机器人账号的 API Key。',
    },
    {
      key: 'allPublicStreams',
      label: '订阅全部公开流',
      kind: 'boolean',
      required: false,
      default: false,
      help: '开启后机器人监听所有公开主题流。',
    },
  ],
  helpUrl: 'https://zulip.com/api/create-bot',
}
