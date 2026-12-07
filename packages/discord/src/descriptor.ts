import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'discord',
  name: 'Discord',
  intro: '用 Discord 开发者门户的 Bot Token 接入 Discord。',
  fields: [
    {
      key: 'selfId',
      label: 'Bot 用户 ID',
      kind: 'text',
      required: true,
      primary: true,
      help: '机器人的用户 ID（开发者模式的“复制用户 ID”）。',
      pattern: {
        regexp: '^\\d{15,25}$',
        message: 'Discord 用户 ID 是一串数字',
      },
    },
    {
      key: 'token',
      label: 'Bot Token',
      kind: 'text',
      required: true,
      secret: true,
      help: 'Bot 页的 Reset Token 得到的令牌。',
    },
  ],
  helpUrl: 'https://discord.com/developers/docs/quick-start#getting-started',
}
