import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'telegram',
  name: 'Telegram',
  intro: '用 @BotFather 创建的 Bot Token 接入 Telegram。',
  fields: [
    {
      key: 'botId',
      label: '机器人 ID',
      kind: 'text',
      required: true,
      primary: true,
      help: 'Bot Token 冒号前的数字部分，例如 123456789。',
      pattern: {
        regexp: '^\\d+$',
        message: '机器人 ID 是 Bot Token 冒号前的数字',
      },
    },
    {
      key: 'token',
      label: 'Bot Token',
      kind: 'text',
      required: true,
      secret: true,
      help: '@BotFather 发放的完整 Token，形如 123456789:AA…。机器人 ID 必须与它冒号前的部分一致。',
    },
  ],
  helpUrl: 'https://core.telegram.org/bots/tutorial#obtain-your-bot-token',
}
