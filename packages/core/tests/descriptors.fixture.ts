/**
 * Platforms the im-more specs use in place of the real platform packages'
 * `src/descriptor.ts` and browser entries (the page only knows what client
 * plugins register at runtime). They mirror the real Telegram, OneBot, Matrix,
 * Mail and Milky metadata. Telegram carries an icon and OneBot does not, so the
 * specs cover both the platform mark and the project-mark fallback.
 */
import type { PlatformClient } from '../src/shared/imMore.ts'
import type { PlatformShared } from '../src/shared/fields.ts'

/** Telegram, as `@im-more/dsh-telegram` describes it. */
export const telegramDescriptor: PlatformClient = {
  id: 'telegram',
  name: 'Telegram',
  intro: '用 @BotFather 创建的 Bot Token 接入 Telegram。',
  icon: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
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

/** OneBot 11, as `@im-more/dsh-onebot` describes it. */
export const onebotDescriptor: PlatformShared = {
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
      pattern: { regexp: '^\\d+$', message: 'QQ 号是纯数字' },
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
        { value: 'ws', label: 'ws（正向 WebSocket）' },
        { value: 'ws-reverse', label: 'ws-reverse（反向 WebSocket）' },
        { value: 'http', label: 'http（HTTP POST）' },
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

/** Matrix, as `@im-more/dsh-matrix` describes it. */
export const matrixDescriptor: PlatformShared = {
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
      help: '注册文件里的机器人虚拟用户，形如 @bot:example.org。',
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
      help: '注册文件的 hs_token。',
    },
    {
      key: 'path',
      label: '入站路径',
      kind: 'text',
      required: false,
      default: '/matrix',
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
}

/** Mail, as `@im-more/dsh-mail` describes it. */
export const mailDescriptor: PlatformShared = {
  id: 'mail',
  name: '邮件',
  intro: '通过 IMAP 收信、SMTP 发信，用邮箱账号接入。',
  fields: [
    {
      key: 'username',
      label: '邮箱账号',
      kind: 'text',
      required: true,
      primary: true,
    },
    {
      key: 'password',
      label: '密码',
      kind: 'text',
      required: true,
      secret: true,
    },
    {
      key: 'imapHost',
      label: 'IMAP 服务器',
      kind: 'text',
      required: true,
      placeholder: 'imap.example.com',
    },
    {
      key: 'imapPort',
      label: 'IMAP 端口',
      kind: 'number',
      required: false,
      default: 993,
    },
    {
      key: 'imapTls',
      label: 'IMAP 使用 TLS',
      kind: 'boolean',
      required: false,
      default: true,
    },
    {
      key: 'smtpHost',
      label: 'SMTP 服务器',
      kind: 'text',
      required: true,
      placeholder: 'smtp.example.com',
    },
    {
      key: 'smtpPort',
      label: 'SMTP 端口',
      kind: 'number',
      required: false,
      default: 465,
    },
    {
      key: 'smtpTls',
      label: 'SMTP 使用 TLS',
      kind: 'boolean',
      required: false,
      default: true,
    },
    {
      key: 'mailbox',
      label: '收件箱',
      kind: 'text',
      required: false,
      default: 'INBOX',
      help: '监听的 IMAP 邮箱。',
    },
  ],
}

/** Milky, as `@im-more/dsh-milky` describes it. */
export const milkyDescriptor: PlatformShared = {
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
      pattern: { regexp: '^\\d+$', message: 'QQ 号是纯数字' },
    },
    {
      key: 'endpoint',
      label: '协议端地址',
      kind: 'url',
      required: true,
      placeholder: 'http://127.0.0.1:3000',
    },
    {
      key: 'token',
      label: '访问令牌',
      kind: 'text',
      required: false,
      secret: true,
    },
  ],
  helpUrl: 'https://milky.ntqqrev.org/',
}
