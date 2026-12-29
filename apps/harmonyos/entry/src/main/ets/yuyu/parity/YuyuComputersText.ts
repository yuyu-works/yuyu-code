export interface ComputersWords {
  empty: string;
  failed: string;
  looking: string;
  sessionsFailed: string;
  unsupported: string;
  detailsFailed: string;
  across: string;
  limits: string;
  missingLimit: string;
  updateVersion: string;
  oneAgent: string;
  agentCount: string;
  agentUpdates: string;
  updateAgent: string;
  updatingAgent: string;
  agentUpdateFailed: string;
  confirmAgentUpdate: string;
  waitForSessions: string;
  routes: string;
  oneRoute: string;
  routeCount: string;
  away: string;
  lastOnline: string;
  saved: string;
  later: string;
  screen: string;
  harnesses: string;
  defaults: string;
  tools: string;
  permissions: string;
  pageAccess: string;
  deviceAccess: string;
  developer: string;
  developerHint: string;
  installedCount: string;
  off: string;
  on: string;
  notRead: string;
  countNotRead: string;
  vaultOn: string;
  allowedPages: string;
  oneAllowedPage: string;
  alwaysAllowed: string;
  advanced: string;
  advancedHint: string;
  logs: string;
  oneDevice: string;
  deviceCount: string;
  pending: string;
  leasesInUse: string;
  restarting: string;
  remote: string;
  newHere: string;
  account: string;
  accountEmpty: string;
  connectAll: string;
  installed: string;
  scan: string;
  code: string;
  own: string;
  hint: string;
  missing: string;
  send: string;
  invite: string;
}

const zh: ComputersWords = {
  missingLimit: '额度没读到',
  unsupported: '这台电脑不支持会话列表', detailsFailed: '部分电脑信息没读到',
  empty: '鱼鱼 Code 在你的电脑上运行。添加一台后会显示在这里。',
  failed: '没能读到你的电脑。', looking: '正在查找同账号下的电脑…', sessionsFailed: '没能读到会话。',
  across: '所有电脑', limits: '所有账号及其限额', routes: '谁连着谁，速度如何',
  updateVersion: '鱼鱼 Code %s', oneAgent: '1 个智能体', agentCount: '%d 个智能体',
  agentUpdates: '智能体', updateAgent: '更新', updatingAgent: '正在更新…', agentUpdateFailed: '更新失败',
  confirmAgentUpdate: '确认更新智能体？', waitForSessions: '每台电脑会等这个智能体的会话结束后再更新。',
  oneRoute: '1 条线路', routeCount: '%d 条线路',
  away: '它可能在睡眠，或者鱼鱼 Code 没有运行。恢复后会自动回到这里。',
  lastOnline: '最后在线 %s',
  saved: '已保存的会话', later: '恢复后可用', screen: '屏幕', harnesses: 'Harness', defaults: '新会话',
  tools: '智能体可以使用', permissions: '权限', pageAccess: '产物页面权限', deviceAccess: '设备授权',
  oneDevice: '1 台设备', deviceCount: '%d 台设备', pending: '%d 项待处理',
  advanced: '高级设置', advancedHint: '代理、日志', logs: '诊断和日志',
  off: '已关闭', alwaysAllowed: '始终允许 %d 项',
  on: '已开启', notRead: '没读到', countNotRead: '条数没读到', vaultOn: '保险库已开启，锁定状态没读到',
  allowedPages: '始终允许 %d 页', oneAllowedPage: '始终允许 1 页',
  developerHint: 'Git、Shell', installedCount: '已安装 %d 个', leasesInUse: '%d 个使用中',
  restarting: '正在重启以安装更新，完成后会自动重新连接。',
  developer: '开发者工具', remote: '远程控制', newHere: '在这台电脑上新建会话',
  account: '你账号里的', accountEmpty: '还没有其他电脑。', connectAll: '用一个码连接全部 %d 台',
  installed: '电脑上已装鱼鱼 Code', scan: '扫描它出示的码', code: '输入配对码或粘贴链接',
  own: '在自己的中继上查找', hint: '在那台电脑上打开：设置 › 远程控制 › 添加设备。',
  missing: '电脑上还没装鱼鱼 Code',
  send: '把下载链接发给自己', invite: '查看团队邀请',
};

const en: ComputersWords = {
  missingLimit: 'Limit unavailable',
  unsupported: 'Session lists unavailable on this computer', detailsFailed: 'Couldn’t read some computer details',
  empty: 'Yuyu Code runs on your computer. Add one to see it here.',
  failed: "Couldn't load your computers.", looking: 'Looking for your computers…', sessionsFailed: "Couldn't load sessions.",
  across: 'Across all of them', limits: 'Every account and its limits', routes: 'Who reaches what, and how fast',
  updateVersion: 'Yuyu Code %s', oneAgent: '1 agent', agentCount: '%d agents',
  agentUpdates: 'Agents', updateAgent: 'Update', updatingAgent: 'Updating…', agentUpdateFailed: 'Update failed',
  confirmAgentUpdate: 'Confirm agent update?', waitForSessions: 'Each computer waits for the agent’s sessions to finish.',
  oneRoute: '1 route', routeCount: '%d routes',
  away: 'It may be asleep, or Yuyu Code is not running there. It comes back here by itself.',
  lastOnline: 'Last online %s',
  saved: 'Saved sessions', later: 'When it is back', screen: 'Screen', harnesses: 'Harnesses', defaults: 'New sessions',
  tools: 'What agents can use', permissions: 'Permissions', pageAccess: 'Page permissions', deviceAccess: 'Device access',
  oneDevice: '1 device', deviceCount: '%d devices', pending: '%d pending',
  advanced: 'Advanced', advancedHint: 'Proxy, logs', logs: 'Diagnostics and logs',
  off: 'Off', alwaysAllowed: '%d always allowed',
  on: 'On', notRead: 'Unavailable', countNotRead: 'Count unavailable', vaultOn: 'Vault on · Lock status unavailable',
  allowedPages: '%d pages always allowed', oneAllowedPage: '1 page always allowed',
  developerHint: 'Git, shell', installedCount: '%d installed', leasesInUse: '%d in use',
  restarting: 'Restarting to install an update. This device will reconnect automatically.',
  developer: 'Developer tools', remote: 'Remote control', newHere: 'New session here',
  account: 'On your account', accountEmpty: 'No other computers yet.', connectAll: 'Connect all %d with one code',
  installed: 'Yuyu Code is already on it', scan: 'Scan the code it shows', code: 'Type a code or paste a link',
  own: 'Find it on your own relay', hint: 'On that computer: Settings › Remote control › Add device.',
  missing: 'Yuyu Code isn’t on it yet',
  send: 'Send yourself the download link', invite: 'View a team invite',
};

export function computersWords(language: string): ComputersWords {
  return language === 'zh-CN' ? zh : en;
}
