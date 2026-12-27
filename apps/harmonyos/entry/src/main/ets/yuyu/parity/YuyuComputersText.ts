export interface ComputersWords {
  empty: string;
  failed: string;
  looking: string;
  sessionsFailed: string;
  unsupported: string;
  detailsFailed: string;
  across: string;
  limits: string;
  routes: string;
  away: string;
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
  ssh: string;
  sshHint: string;
  send: string;
  invite: string;
}

const zh: ComputersWords = {
  unsupported: '这台电脑不支持会话列表', detailsFailed: '部分电脑信息没读到',
  empty: '鱼鱼 Code 在你的电脑上运行。添加一台后会显示在这里。',
  failed: '没能读到你的电脑。', looking: '正在查找同账号下的电脑…', sessionsFailed: '没能读到会话。',
  across: '所有电脑', limits: '所有账号及其限额', routes: '谁连着谁，速度如何',
  away: '它可能在睡眠，或者鱼鱼 Code 没有运行。恢复后会自动回到这里。',
  saved: '已保存的会话', later: '恢复后可用', screen: '屏幕', harnesses: 'Harness', defaults: '新会话',
  tools: '智能体可以使用', permissions: '权限', pageAccess: '产物页面权限', deviceAccess: '设备授权',
  developer: '开发者工具', remote: '远程控制', newHere: '在这台电脑上新建会话',
  account: '你账号里的', accountEmpty: '还没有其他电脑。', connectAll: '用一个码连接全部 %d 台',
  installed: '电脑上已装鱼鱼 Code', scan: '扫描它出示的码', code: '输入配对码或粘贴链接',
  own: '在自己的中继上查找', hint: '在那台电脑上打开：设置 › 远程控制 › 添加设备。',
  missing: '电脑上还没装鱼鱼 Code', ssh: '通过 SSH', sshHint: '鱼鱼 Code 会装到那台电脑上并连回来',
  send: '把下载链接发给自己', invite: '查看团队邀请',
};

const en: ComputersWords = {
  unsupported: 'Session lists unavailable on this computer', detailsFailed: 'Couldn’t read some computer details',
  empty: 'Yuyu Code runs on your computer. Add one to see it here.',
  failed: "Couldn't load your computers.", looking: 'Looking for your computers…', sessionsFailed: "Couldn't load sessions.",
  across: 'Across all of them', limits: 'Every account and its limits', routes: 'Who reaches what, and how fast',
  away: 'It may be asleep, or Yuyu Code is not running there. It comes back here by itself.',
  saved: 'Saved sessions', later: 'When it is back', screen: 'Screen', harnesses: 'Harnesses', defaults: 'New sessions',
  tools: 'What agents can use', permissions: 'Permissions', pageAccess: 'Page permissions', deviceAccess: 'Device access',
  developer: 'Developer tools', remote: 'Remote control', newHere: 'New session here',
  account: 'On your account', accountEmpty: 'No other computers yet.', connectAll: 'Connect all %d with one code',
  installed: 'Yuyu Code is already on it', scan: 'Scan the code it shows', code: 'Type a code or paste a link',
  own: 'Find it on your own relay', hint: 'On that computer: Settings › Remote control › Add device.',
  missing: 'Yuyu Code isn’t on it yet', ssh: 'Over SSH', sshHint: 'Yuyu Code installs itself there and connects back',
  send: 'Send yourself the download link', invite: 'View a team invite',
};

export function computersWords(language: string): ComputersWords {
  return language === 'zh-CN' ? zh : en;
}
