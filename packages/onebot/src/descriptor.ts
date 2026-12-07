import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'onebot',
  name: 'OneBot 11',
  intro: '连接实现了 OneBot 11 的协议端（NapCat、Lagrange 等）。',
  fields: [
    {
      key: 'selfId',
      label: '机器人 QQ 号',
      kind: 'text',
      required: true,
      primary: true,
      help: '协议端登录账号的 QQ 号。',
      pattern: {
        regexp: '^\\d+$',
        message: 'QQ 号是纯数字',
      },
    },
    {
      key: 'token',
      label: '访问令牌',
      kind: 'text',
      required: false,
      secret: true,
      help: '协议端配置的 access token；未设置就留空。',
    },
    {
      key: 'signature',
      label: '签名密钥',
      kind: 'text',
      required: false,
      secret: true,
      help: 'http 上报的 HMAC-SHA1 签名密钥；未设置就留空。',
    },
    {
      key: 'endpoint',
      label: '协议端地址',
      kind: 'url',
      required: false,
      placeholder: 'http://127.0.0.1:3001',
      help: 'ws / http 协议的协议端地址；ws-reverse 留空。',
    },
    {
      key: 'protocol',
      label: '连接方式',
      kind: 'select',
      required: false,
      default: 'ws-reverse',
      choices: [
        {
          value: 'ws',
          label: 'ws（正向 WebSocket）',
        },
        {
          value: 'ws-reverse',
          label: 'ws-reverse（反向 WebSocket）',
        },
        {
          value: 'http',
          label: 'http（HTTP POST）',
        },
      ],
      needsWebServerWhen: ['ws-reverse', 'http'],
      help: 'ws / http 由这里主动连接协议端；ws-reverse 与 http 需要本机可被访问。',
    },
    {
      key: 'path',
      label: '入站路径',
      kind: 'text',
      required: false,
      default: '/onebot',
      help: 'ws-reverse / http 的入站路由。',
    },
  ],
  helpUrl: 'https://github.com/botuniverse/onebot-11',
}
