import type { PlatformShared } from 'dsh-im-more/shared'

export const descriptor: PlatformShared = {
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
  helpUrl: 'https://core.telegram.org/bots/tutorial#obtain-your-bot-token',
}
