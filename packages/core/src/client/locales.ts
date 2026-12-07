/**
 * Locale-owned copy of the im-more bots page, its dialogs and its notices.
 * Chinese only (project decision): `en` registers the same dictionary so an
 * English UI never shows raw keys.
 */

/** Dictionary namespace of this plugin. */
export const NS = 'imMoreUi'

/** Chinese copy and key source. */
export const zh = {
  panel: 'im-more',
  title: 'im-more',
  intro:
    '这里只显示由本插件添加的机器人；官方 Feishu / Lark 与 QQ 的机器人请使用官方页面。',
  addBot: '添加机器人',
  loading: '正在加载机器人',
  list: '机器人',
  loadFailed: '无法读取机器人列表。',
  retry: '重试',
  noPlatforms:
    '还没有 @im-more 平台被启用。请先在配置里启用对应的平台 connector 行。',
  emptyTitle: '还没有通过这里添加的机器人',
  emptyDescription:
    '添加一个机器人，然后在对应的聊天软件里给它发消息，即可联系到你的 agent。',
  stateStopped: '已停用',
  stateUnavailable: '平台未启用',
  stateConflict: '被其他插件占用',
  stateStarting: '启动中',
  stateFailed: '失败',
  stateOnline: '在线',
  stateOffline: '离线',
  stateConnecting: '连接中',
  failedReason: '原因：{error}',
  accessAnyone: '所有能联系到它的人都可以对话',
  accessOwner: '只有创建者可以对话',
  accessLimited: '只有允许的用户与群聊可以对话',
  agentOwn: '{preset} 以 {model} 应答',
  agentNone: '尚未设置应答 agent',
  enableBot: '启用或停用 {name}',
  openEdit: '编辑 {name}',
  moreActions: '更多操作',
  moreActionsFor: '{name} 的更多操作',
  edit: '编辑',
  check: '检查配置',
  replaceSecret: '换密钥',
  remove: '删除',
  toastSaved: '已保存',
  toastSecretReplaced: '密钥已更换',
  toastRemoved: '机器人已删除',
  toastSaveFailed: '保存失败。{reason}',
  toastSecretFailed: '换密钥失败。{reason}',
  toastRemoveFailed: '删除失败。{reason}',
  toastSwitchFailed: '启停失败。{reason}',
  errorConfiguration: '机器人设置未被接受。',
  errorConflict: '这个应用已经有一个机器人了。',
  errorNotFound: '机器人不存在，列表可能已过期。',
  errorUnavailable: '平台插件未启用或已卸载。',
  errorGeneric: '出了点问题，请重试。',
  close: '关闭',
  cancel: '取消',
  back: '上一步',
  next: '下一步',
  done: '完成',
  save: '保存',
  waiting: '请稍候',
  choose: '请选择',
  name: '机器人名称',
  namePlaceholder: '在列表里显示的名字',
  // Field checks shared by the add wizard and the row dialogs
  validationRequired: '请填写{label}',
  validationNumber: '{label} 必须是不小于 0 的整数',
  validationUrl: '{label} 必须是 http(s) 地址',
  optionalLabel: '{label}（可留空）',
  // Add wizard
  addTitle: '添加机器人',
  addDescription: '选择平台，填写凭据与配置，然后与它对话。',
  platform: '平台',
  basicsTitle: '设置 {platform} 机器人',
  appIdOf: '{label}',
  secretSection: '密钥',
  optionsSection: '配置',
  webServerNotice:
    '这个平台需要收到平台侧的回调：请确保 profile 提供了入站 webServer（`http` 行）与公网可访问的地址，并按各字段提示把回调地址填到平台后台。',
  accessNotice:
    '新机器人默认允许所有能联系到它的人对话；创建后可在「编辑」里收紧准入。',
  helpOnPlatform: '凭据从哪里来？',
  enableAfterCreate: '创建后立即启用',
  dispatchLater: '不填应答 agent 时，机器人只保存消息、不会自动应答。',
  agent: '应答 agent',
  agentPreset: 'Agent preset',
  provider: '模型提供方',
  model: '模型',
  cwd: '工作目录',
  cwdPlaceholder: 'agent 会话的绝对路径',
  cwdWorkspaces: '从已知的 Workspace 选择',
  dispatchIncomplete: '应答 agent 的四项要么都填、要么都空。',
  cwdRelative: '工作目录必须是 Host 上的绝对路径。',
  submitFailed: '创建失败',
  doneTitle: '机器人已创建',
  doneDescription: '{name} 已创建。正在检查它的配置：',
  appIdValue: '应用 ID：{appId}',
  // Edit dialog
  editTitle: '编辑 {name}',
  access: '准入',
  accessChoiceOwner: '仅创建者',
  accessChoiceOwnerDescription: '只有创建这个机器人的人可以对话',
  accessChoiceAnyone: '所有人',
  accessChoiceAnyoneDescription: '所有能联系到它的人都可以对话',
  accessChoiceKeep: '保留当前列表',
  accessChoiceKeepDescription: '继续允许当前 {users} 个用户与 {chats} 个群聊',
  optionsRestartHint:
    '只有修改配置项会让机器人重启；改名、改准入与应答 agent 不会。',
  // Check dialog
  checkTitle: '检查 {name}',
  checking: '正在检查…',
  ready: '配置就绪。',
  issues: '还有这些问题：',
  awaitingApproval: '等待平台处理：',
  resolve: '去处理',
  viewOnPlatform: '在平台上查看',
  issueCredentials: '凭据无效或已失效',
  issueMismatch: '凭据与应用不匹配',
  issueConfig: '应用缺少必要配置',
  readinessUnknown: '无法检查：{error}',
  // Secret dialog
  secretTitle: '换密钥（{name}）',
  secretDescription: '旧密钥不会显示；提交后整组密钥全部替换，机器人会重启。',
  // Remove dialog
  removeTitle: '删除 {name}',
  removeDescription: '删除本页的机器人记录与它的密钥；平台侧的应用不受影响。',
} as const

/** English environment registers the same Chinese copy, so keys never leak. */
export const en = zh

/** Dictionary key of this plugin's copy. */
export type ImMoreUiKey = keyof typeof zh
