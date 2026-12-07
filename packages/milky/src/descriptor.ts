import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'milky',
  name: 'Milky',
  intro: '通过 Milky 协议连接 QQ 协议端。',
  fields: [
    {
      key: 'selfId',
      label: '机器人 QQ 号',
      kind: 'text',
      required: true,
      primary: true,
      help: '协议端登录账号的 QQ 号，必须与 get_login_info.uin 一致。',
      pattern: {
        regexp: '^\\d+$',
        message: 'QQ 号是纯数字',
      },
    },
    {
      key: 'endpoint',
      label: '协议端地址',
      kind: 'url',
      required: true,
      placeholder: 'http://127.0.0.1:3000',
      help: 'Milky 协议端根 URL，只使用其 origin。',
    },
    {
      key: 'token',
      label: '访问令牌',
      kind: 'text',
      required: false,
      secret: true,
      help: '协议端 access_token；留空表示未设置。',
    },
  ],
  helpUrl: 'https://milky.ntqqrev.org/',
}
