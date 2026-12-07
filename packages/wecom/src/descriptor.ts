import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'wecom',
  name: '企业微信',
  intro: '用企业微信自建应用的凭据接入。',
  fields: [
    {
      key: 'agentId',
      label: 'AgentId',
      kind: 'text',
      required: true,
      primary: true,
      help: '自建应用的 AgentId。',
      pattern: {
        regexp: '^[1-9][0-9]*$',
        message: 'AgentId 是一串正整数数字',
      },
    },
    {
      key: 'corpId',
      label: '企业 ID（CorpID）',
      kind: 'text',
      required: true,
      help: '我的企业页的企业 ID。',
    },
    {
      key: 'path',
      label: '回调路径',
      kind: 'text',
      required: false,
      default: '/wecom',
    },
    {
      key: 'secret',
      label: '应用 Secret',
      kind: 'text',
      required: true,
      secret: true,
      help: '自建应用的 Secret。',
    },
    {
      key: 'callbackToken',
      label: '回调 Token',
      kind: 'text',
      required: true,
      secret: true,
      help: '接收消息页配置的 Token。',
    },
    {
      key: 'encodingAesKey',
      label: '回调 EncodingAESKey',
      kind: 'text',
      required: true,
      secret: true,
      help: '接收消息页配置的 EncodingAESKey。',
    },
  ],
  needsWebServer: true,
  helpUrl: 'https://developer.work.weixin.qq.com/document/path/91037',
}
