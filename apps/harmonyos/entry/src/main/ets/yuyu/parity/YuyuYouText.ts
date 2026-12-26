export interface YouWords {
  local: string;
  paired: string;
  discover: string;
  reach: string;
  background: string;
  signIn: string;
  manageDevices: string;
  accountOpenFailed: string;
  linkOpenFailed: string;
  accountFailed: string;
  input: string;
  lock: string;
  unread: string;
  inApp: string;
  help: string;
  clearSignIn: string;
  deviceCount: string;
}

const zh: YouWords = {
  manageDevices: '在 %s 管理设备', accountOpenFailed: '无法打开账号网页', linkOpenFailed: '无法打开 GitHub 网页',
  local: '不登录使用鱼鱼 Code', paired: '可配合你配对的电脑使用',
  discover: '自动找到你的电脑', reach: '在任何地方连上它们', background: '应用关闭时也能收到通知',
  signIn: '登录或注册', accountFailed: '没能读到账号信息。', input: '对话与输入', lock: '应用锁定', unread: '没读到',
  inApp: '仅应用内刷新', help: '帮助与反馈', clearSignIn: '清除本机登录信息', deviceCount: '%s 台设备',
};

const en: YouWords = {
  manageDevices: 'Manage devices on %s', accountOpenFailed: 'Could not open the account page',
  linkOpenFailed: 'Could not open GitHub',
  local: 'Yuyu Code without an account', paired: 'Works with the computers you pair',
  discover: 'Find your computers by themselves', reach: 'Reach them from anywhere',
  background: 'Notifications when the app is closed', signIn: 'Sign in or create one',
  accountFailed: "Couldn't load your account.", input: 'Conversation and input', lock: 'App lock', unread: 'Couldn’t read',
  inApp: 'In-app only', help: 'Help and feedback', clearSignIn: 'Clear saved sign-in', deviceCount: '%s devices',
};

export function youWords(language: string): YouWords {
  return language === 'zh-CN' ? zh : en;
}

export function youLanguageName(preference: string, system: string): string {
  if (preference === 'zh-CN') return '简体中文';
  return preference === 'en' ? 'English' : system;
}
