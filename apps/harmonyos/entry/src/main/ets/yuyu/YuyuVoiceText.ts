export interface VoiceText {
  title: string;
  supported: string;
  unsupported: string;
  preparing: string;
  finishing: string;
  cancel: string;
  finish: string;
  denied: string;
  failed: string;
  empty: string;
}

const zh: VoiceText = {
  title: '语音输入',
  supported: '支持系统离线识别普通话，声音不会离开这台设备。',
  unsupported: '这台设备不支持系统离线识别普通话，仍可打字输入。',
  preparing: '正在准备…',
  finishing: '正在识别…',
  cancel: '取消',
  finish: '完成',
  denied: '仍可打字。要使用语音输入，请在系统设置的「隐私与安全 → 权限管理 → 麦克风」中允许鱼鱼 Code 使用麦克风。',
  failed: '无法使用语音输入，请稍后再试或打字输入。',
  empty: '没听清，请再试一次。',
};

const en: VoiceText = {
  title: 'Voice input',
  supported: 'System recognition supports Mandarin offline. Audio stays on this device.',
  unsupported: 'This device cannot recognize Mandarin offline. You can still type.',
  preparing: 'Getting ready…',
  finishing: 'Transcribing…',
  cancel: 'Cancel',
  finish: 'Done',
  denied: 'You can still type. To dictate, allow Yuyu Code in Settings → Privacy & security → Permission manager → Microphone.',
  failed: 'Voice input is unavailable. Try again later or type instead.',
  empty: 'No speech detected. Try again.',
};

export function voiceText(language: string): VoiceText {
  return language.startsWith('zh') ? zh : en;
}
