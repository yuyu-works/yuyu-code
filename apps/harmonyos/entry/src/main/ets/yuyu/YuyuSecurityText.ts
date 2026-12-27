// Yuyu Code's own security-lock copy on HarmonyOS.
// Upstream's Strings.ets is replaced verbatim on sync, so Yuyu-only keys live here.

export interface YuyuSecurityStrings {
  statusUnknown: string;
  lockReadFailed: string;
  approvalReadFailed: string;
  privacyFailed: string;
  privacyPending: string;
  saveFailed: string;
  sensitiveActions: string;
  confirmApprovals: string;
  confirmFullAccess: string;
  sensitiveFooter: string;
  promptChangeSecurity: string;
  promptAllow: string;
  verificationRequired: string;
  setupApprovalLock: string;
  unlockFirst: string;
  promptChangeAutoLock: string;
  promptChangePinFallback: string;
}

const EN: YuyuSecurityStrings = {
  statusUnknown: 'Temporarily unavailable',
  lockReadFailed: 'Could not read App Lock settings.',
  approvalReadFailed: 'Could not read the verification setting. Verification is required until you retry.',
  privacyFailed: 'Your choice is saved, but this setting has not taken effect. Try again.',
  privacyPending: 'Waiting for the system to confirm window privacy.',
  saveFailed: 'Could not save the setting. Try again.',
  sensitiveActions: 'Sensitive actions',
  confirmApprovals: 'Require verification to allow a request',
  confirmFullAccess: 'Require verification for Full access',
  sensitiveFooter: 'Allowing asks for biometric verification each time. Notifications offer only Deny. To allow, open Yuyu Code. Denying never asks.',
  promptChangeSecurity: 'Confirm security change',
  promptAllow: "Allow the agent's request",
  verificationRequired: 'Verify your identity to allow this request.',
  setupApprovalLock: 'Set a screen lock first, or turn off “{setting}”.',
  unlockFirst: 'Unlock the app to continue.',
  promptChangeAutoLock: 'Verify to change auto-lock delay',
  promptChangePinFallback: 'Verify to change device passcode fallback',
};

const ZH: YuyuSecurityStrings = {
  statusUnknown: '暂时无法查询',
  lockReadFailed: '未能读取应用锁设置。',
  approvalReadFailed: '未能读取验证设置。重新读取成功前，允许请求仍需验证。',
  privacyFailed: '已保存你的选择，但这项还没生效。请重试。',
  privacyPending: '正在等待系统确认窗口保护。',
  saveFailed: '设置未保存，请重试。',
  sensitiveActions: '敏感授权确认',
  confirmApprovals: '允许权限请求前需要验证',
  confirmFullAccess: '切换至「完全访问」前需要验证',
  sensitiveFooter: '每次允许都要先验证身份。开启后通知上只有「拒绝」，要允许请打开鱼鱼 Code。拒绝从不需要验证。',
  promptChangeSecurity: '确认安全设置变更',
  promptAllow: '允许智能体的请求',
  verificationRequired: '请验证身份以允许此请求。',
  setupApprovalLock: '先给手机设个锁屏密码，或者关掉「{setting}」。',
  unlockFirst: '请先解锁应用。',
  promptChangeAutoLock: '验证身份以更改自动锁定延迟',
  promptChangePinFallback: '验证身份以更改锁屏密码回退设置',
};

export function yuyuSecurityText(language: string): YuyuSecurityStrings {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}
