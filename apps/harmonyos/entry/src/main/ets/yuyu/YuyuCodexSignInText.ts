// Yuyu Code's own Codex device-code sign-in copy on HarmonyOS.
// Sync replaces upstream *Strings.ets tables whole, so Yuyu-specific copy lives here
// and selects Chinese vs English by the same language prefix rule.

export interface YuyuCodexSignInCopy {
  buttonLabel: string;
  sheetTitle: string;
  starting: string;
  waiting: string;
  instructions: string;
  securityNote: string;
  copyCode: string;
  copyLink: string;
  copied: string;
  copyFailed: string;
  openPage: string;
  openFailed: string;
  cancel: string;
  tryAgain: string;
  close: string;
  signedInToast: string;
  failedTitle: string;
  failedDetail: string;
  disconnected: string;
  unsupported: string;
  accountHint: string;
}

const EN: YuyuCodexSignInCopy = {
  buttonLabel: 'Sign in with a device code',
  sheetTitle: 'Sign in with a device code',
  starting: 'Starting sign-in on {host}…',
  waiting: 'Waiting for sign-in',
  instructions: 'Enter this one-time code on the verification page in any browser. Never share the code.',
  securityNote: 'Use a private window, another browser or another device. If prompted, enable device code sign-in in ChatGPT under Settings › Security. For a managed workspace, ask your administrator.',
  copyCode: 'Copy code',
  copyLink: 'Copy link',
  copied: 'Copied',
  copyFailed: 'Copy failed',
  openPage: 'Open page',
  openFailed: 'Couldn’t open the browser. Copy the link instead.',
  cancel: 'Cancel',
  tryAgain: 'Try again',
  close: 'Close',
  signedInToast: 'Signed in',
  failedTitle: 'Couldn’t sign in',
  failedDetail: 'Please try again, or make sure device code sign-in is enabled in ChatGPT.',
  disconnected: 'Disconnected from {host}. Reconnect and try again.',
  unsupported: 'Update Yuyu Code on {host} to use remote device code sign-in.',
  accountHint: 'Sign-in finishes on {host}. This device keeps no credentials.',
};

const ZH: YuyuCodexSignInCopy = {
  buttonLabel: '使用设备码登录',
  sheetTitle: '使用设备码登录',
  starting: '正在 {host} 上发起登录…',
  waiting: '正在等待完成登录',
  instructions: '在任意浏览器中打开验证页，输入下方的一次性设备码。请勿将设备码分享给他人。',
  securityNote: '无痕窗口、其他浏览器或其他设备均可使用。如提示未开启，请在 ChatGPT 的「设置 › 安全」中启用设备码登录；受管理的工作区请联系管理员。',
  copyCode: '复制设备码',
  copyLink: '复制链接',
  copied: '已复制',
  copyFailed: '复制失败',
  openPage: '打开验证页',
  openFailed: '无法打开浏览器，请复制链接后手动打开。',
  cancel: '取消',
  tryAgain: '重试',
  close: '关闭',
  signedInToast: '已登录',
  failedTitle: '登录失败',
  failedDetail: '请重试，或确认已在 ChatGPT 中开启设备码登录。',
  disconnected: '已与 {host} 断开连接，请恢复连接后重试。',
  unsupported: '请更新 {host} 上的鱼鱼 Code 后再使用远程设备码登录。',
  accountHint: '登录会在 {host} 上完成，本机不会保存你的账号凭据。',
};

export function codexSignInText(language: string): YuyuCodexSignInCopy {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

export function codexSignInSubtitle(language: string, agentName: string, hostName: string): string {
  return language.toLowerCase().startsWith('zh')
    ? `${hostName} 上的 ${agentName}`
    : `${agentName} on ${hostName}`;
}
