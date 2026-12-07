import type { PlatformDescriptor } from 'dsh-im-more/shared'

export const descriptor: PlatformDescriptor = {
  id: 'matrix',
  name: 'Matrix',
  intro: '以应用服务（Application Service）身份接入 Matrix。',
  fields: [
    {
      key: 'userId',
      label: '应用服务用户 ID',
      kind: 'text',
      required: true,
      primary: true,
      placeholder: '@bot:example.org',
      help: '注册文件里的机器人虚拟用户，形如 @bot:example.org；服务器名与本地部分从这里解析。',
    },
    {
      key: 'endpoint',
      label: 'Homeserver 地址',
      kind: 'url',
      required: true,
      placeholder: 'https://matrix.example.org',
      help: 'Homeserver 根地址；入站回调需要公网 https。',
    },
    {
      key: 'asToken',
      label: 'AS Token',
      kind: 'text',
      required: true,
      secret: true,
      help: '注册文件的 as_token。',
    },
    {
      key: 'hsToken',
      label: 'HS Token',
      kind: 'text',
      required: true,
      secret: true,
      help: '注册文件的 hs_token，用于校验入站事务。',
    },
    {
      key: 'path',
      label: '入站路径',
      kind: 'text',
      required: false,
      default: '/matrix',
      help: '应用服务入站路由的前缀。',
    },
    {
      key: 'autoJoin',
      label: '自动加入被邀请的房间',
      kind: 'boolean',
      required: false,
      default: true,
    },
  ],
  needsWebServer: true,
  helpUrl:
    'https://matrix-org.github.io/synapse/latest/application_services.html',
}
