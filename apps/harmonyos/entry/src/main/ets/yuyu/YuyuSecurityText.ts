// Yuyu Code's own security-lock copy on HarmonyOS.
// Upstream's Strings.ets is replaced verbatim on sync, so Yuyu-only keys live here.

export interface YuyuSecurityStrings {
  promptChangeAutoLock: string;
  promptChangePinFallback: string;
}

const EN: YuyuSecurityStrings = {
  promptChangeAutoLock: 'Verify to change auto-lock delay',
  promptChangePinFallback: 'Verify to change device passcode fallback',
};

const ZH: YuyuSecurityStrings = {
  promptChangeAutoLock: '验证身份以更改自动锁定延迟',
  promptChangePinFallback: '验证身份以更改锁屏密码回退设置',
};

export function yuyuSecurityText(language: string): YuyuSecurityStrings {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}
