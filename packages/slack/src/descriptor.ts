import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'slack',
  name: 'Slack',
  intro: '用 Slack App 的 Bot Token 与 App-Level Token 接入（Socket Mode）。',
  fields: [
    {
      key: 'selfId',
      label: 'Bot 用户 ID',
      kind: 'text',
      required: true,
      primary: true,
      help: '机器人的成员 ID，形如 U0123456789。',
    },
    {
      key: 'botToken',
      label: 'Bot Token',
      kind: 'text',
      required: true,
      secret: true,
      help: 'OAuth 页安装后得到的 xoxb- 令牌。',
    },
    {
      key: 'appToken',
      label: 'App-Level Token',
      kind: 'text',
      required: true,
      secret: true,
      help: 'Socket Mode 的 xapp- 令牌。',
    },
  ],
  helpUrl: 'https://api.slack.com/authentication/token-types',
}
