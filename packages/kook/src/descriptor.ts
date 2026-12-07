import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'kook',
  name: 'KOOK',
  intro: '用 KOOK 开发者中心的 Bot Token 接入。',
  fields: [
    {
      key: 'selfId',
      label: '机器人用户 ID',
      kind: 'text',
      required: true,
      primary: true,
      help: '机器人账号的用户 ID。',
      pattern: {
        regexp: '^\\d+$',
        message: 'KOOK 用户 ID 是一串数字',
      },
    },
    {
      key: 'token',
      label: 'Bot Token',
      kind: 'text',
      required: true,
      secret: true,
      help: '开发者中心 Bot 页的 Token。',
    },
  ],
  helpUrl: 'https://developer.kookapp.cn/doc/intro',
}
