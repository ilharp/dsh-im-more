import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'dingtalk',
  name: '钉钉',
  intro: '用钉钉企业内部应用的 AppKey 和 Secret 接入。',
  fields: [
    {
      key: 'appkey',
      label: 'AppKey（Client ID）',
      kind: 'text',
      required: true,
      primary: true,
      help: '应用凭证页的 AppKey，也叫 Client ID。',
    },
    {
      key: 'secret',
      label: 'App Secret（Client Secret）',
      kind: 'text',
      required: true,
      secret: true,
      help: '应用凭证页的 Secret，也叫 Client Secret。',
    },
  ],
  helpUrl: 'https://open.dingtalk.com/document/orgapp/obtain-orgapp-token',
}
