import type { PlatformShared } from 'dsh-im-more/shared'

export const descriptor: PlatformShared = {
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
    {
      key: 'threadScope',
      label: '对话模式',
      kind: 'select',
      required: false,
      default: 'thread',
      choices: [
        { value: 'chat', label: '按聊天合并' },
        { value: 'thread', label: '每个 thread 独立' },
      ],
      help: 'thread 内的消息合并到所属聊天，还是每个 thread 单独成为一个对话。Telegram topic 群固定按 topic 划分，不受此选项影响。',
    },
  ],
  helpUrl: 'https://api.slack.com/authentication/token-types',
}
