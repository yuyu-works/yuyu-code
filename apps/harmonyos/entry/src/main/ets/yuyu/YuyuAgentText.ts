// Copy for an agent's settings on HarmonyOS.
// Upstream's HostAdminStrings.ets is replaced verbatim on sync, so Yuyu-only keys live here.

export interface YuyuAgentText {
  commands: string;
  yourCommands: string;
  pluginCommands: string;
  noCommands: string;
  commandsUnread: string;
  addAgent: string;
  harness: string;
  name: string;
  folder: string;
  folderHint: string;
  noHarness: string;
  binary: string;
  binaryHint: string;
  turnOffTitle: string;
  turnOffMessage: string;
  turnOff: string;
  viewing: string;
  reselect: string;
  defaultLabel: string;
  setDefault: string;
  removeAccount: string;
  removeTitle: string;
  removeMessage: string;
  removeCodexAccountsFirst: string;
  compactWindow: string;
  compactAt: string;
  compactReserve: string;
  allModels: string;
  auto: string;
  compactInput: string;
  compactRange: string;
  promptCache: string;
  cacheFiveMinutes: string;
  cacheOneHour: string;
  nextSession: string;
  changeFailed: string;
  methodNotFound: string;
  cantRun: string;
}

const EN: YuyuAgentText = {
  commands: 'Your commands',
  yourCommands: 'Yours',
  pluginCommands: 'From plugins',
  noCommands: 'No commands yet. Add a prompt on this computer to use it after a slash in a session.',
  commandsUnread: "Couldn't read commands. Try again.",
  addAgent: 'Add agent',
  harness: 'Harness',
  name: 'Name',
  folder: 'Configuration folder',
  folderHint: 'Leave empty to make a new folder, or type the full path of one on the computer.',
  noHarness: 'No harness on this computer takes another agent. Install one first.',
  binary: 'Program path',
  binaryHint: 'Full path on the computer',
  turnOffTitle: 'Turn off {name}?',
  turnOffMessage: 'Running sessions on {host} will stop. History, sign-in and settings will stay.',
  turnOff: 'Turn off',
  viewing: 'Viewing {name}',
  reselect: 'This account is unavailable. Choose another account.',
  defaultLabel: 'New session default',
  setDefault: 'Set as default for new sessions',
  removeAccount: 'Remove from this computer',
  removeTitle: 'Remove {name}?',
  removeMessage: 'Running sessions for this account on {host} will stop. History, files and the program will stay. You will stay signed in.',
  removeCodexAccountsFirst: 'Verify and remove each added Codex account before uninstalling Codex.',
  compactWindow: 'Auto-compact window',
  compactAt: 'Auto-compact at',
  compactReserve: 'Kept free before compacting',
  allModels: 'All models',
  auto: 'Auto',
  compactInput: 'Type a value',
  compactRange: 'From {min} to {max}',
  promptCache: 'Prompt cache',
  cacheFiveMinutes: '5 minutes',
  cacheOneHour: '1 hour',
  nextSession: 'Sessions opened later use the change.',
  changeFailed: 'Could not save the change.',
  methodNotFound: 'Not found',
  cantRun: 'Can’t run',
};

const ZH: YuyuAgentText = {
  commands: '你的命令',
  yourCommands: '自己添加',
  pluginCommands: '来自插件',
  noCommands: '还没有命令。在这台电脑上添加提示词后，在会话里输入斜杠就能使用。',
  commandsUnread: '未能读取命令，请重试。',
  addAgent: '添加智能体',
  harness: '编程工具',
  name: '名称',
  folder: '配置文件夹',
  folderHint: '留空会新建一个文件夹，也可以填电脑上已有文件夹的完整路径。',
  noHarness: '这台电脑上没有可以再添加智能体的编程工具，请先安装一个。',
  binary: '程序路径',
  binaryHint: '电脑上的完整路径',
  turnOffTitle: '停用{name}？',
  turnOffMessage: '此账号在「{host}」上运行的会话会停下。会话记录、登录和设置都会保留。',
  turnOff: '停用',
  viewing: '正在查看 {name}',
  reselect: '此账号不可用，请重新选择账号。',
  defaultLabel: '新会话默认',
  setDefault: '设为新会话默认',
  removeAccount: '从这台电脑移除',
  removeTitle: '移除{name}？',
  removeMessage: '只从「{host}」移除此账号。正在运行的会话会停下，保留会话记录和文件，不退出登录，也不卸载程序。',
  removeCodexAccountsFirst: '请先逐个核实并移除附加的 Codex 账号，再卸载 Codex。',
  compactWindow: '自动压缩窗口',
  compactAt: '自动压缩时机',
  compactReserve: '压缩前保留的空间',
  allModels: '所有模型',
  auto: '自动',
  compactInput: '输入一个值',
  compactRange: '范围 {min} 到 {max}',
  promptCache: '提示词缓存',
  cacheFiveMinutes: '5 分钟',
  cacheOneHour: '1 小时',
  nextSession: '之后打开的会话会按新设置运行。',
  changeFailed: '没有保存成功。',
  methodNotFound: '未找到',
  cantRun: '无法运行',
};

export function yuyuAgentText(language: string): YuyuAgentText {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

export function compactTitle(unit: string, language: string): string {
  const copy = yuyuAgentText(language);
  return unit === 'window' ? copy.compactWindow : unit === 'reserve' ? copy.compactReserve : copy.compactAt;
}
