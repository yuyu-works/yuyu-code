import type { AsrFailure } from '../../../../../yuyu_kit/src/main/ets/voice/VolcengineAsrProtocol';

export interface VoiceText {
  title: string;
  system: string;
  onDevice: string;
  cloud: string;
  unavailable: string;
  consentTitle: string;
  consent: string;
  agree: string;
  auth: string;
  resource: string;
  hourly: string;
  concurrent: string;
  custom: string;
  save: string;
  saved: string;
  saveError: string;
  storage: string;
  clear: string;
  clearPrompt: string;
  cleared: string;
  polish: string;
  punctuation: string;
  numbers: string;
  fillers: string;
  refine: string;
  test: string;
  testing: string;
  verified: string;
  clip: string;
  invalid: string;
  supported: string;
  unsupported: string;
  preparing: string;
  finishing: string;
  cancel: string;
  finish: string;
  finishAndSend: string;
  useSystemOnce: string;
  settings: string;
  dismiss: string;
  systemFailed: string;
  denied: string;
  failed: string;
  network: string;
  credentials: string;
  server: string;
  quota: string;
  audio: string;
  readError: string;
  clearError: string;
  interrupted: string;
  empty: string;
}

const zh: VoiceText = {
  title: '语音输入',
  system: '系统识别',
  onDevice: '本机识别',
  cloud: '火山引擎',
  unavailable: '当前环境无法使用火山引擎。',
  consentTitle: '允许火山引擎识别语音？',
  consent: '使用火山引擎时，设备会将录音直接发送给火山引擎，由火山引擎识别并返回文字。识别和测试都可能产生费用，由你的火山引擎账号支付。',
  agree: '同意',
  auth: '验证方式',
  resource: '资源 ID',
  hourly: '按时长',
  concurrent: '按并发',
  custom: '自定义',
  save: '保存并使用火山引擎',
  saved: '已安全保存，下一次录音生效。',
  saveError: '无法保存语音凭据，请解锁设备后重试。',
  storage: '凭据仅保存在本机安全存储中，不参与备份或同步。留空可保留已保存的值。',
  clear: '清除凭据',
  clearPrompt: '清除本机凭据和授权，切换到系统识别？',
  cleared: '已清除凭据和授权。',
  polish: '润色与纠正',
  punctuation: '自动标点',
  numbers: '数字规范化',
  fillers: '去掉语气词和重复内容',
  refine: '二次识别修正',
  test: '测试凭据',
  testing: '正在测试…',
  verified: '连接验证成功。',
  clip: '测试会向火山引擎发送 0.6 秒的内置音频，不会打开麦克风。',
  invalid: '请检查凭据和资源 ID，不能包含空格或换行。',
  supported: '使用系统识别时，普通话会在本机离线转成文字。',
  unsupported: '这台设备不支持系统离线识别普通话，仍可打字输入。',
  preparing: '正在准备…',
  finishing: '正在识别…',
  cancel: '取消',
  finish: '完成',
  finishAndSend: '结束并发送',
  useSystemOnce: '本次改用系统识别',
  settings: '语音设置',
  dismiss: '关闭',
  systemFailed: '系统识别暂时不可用。可以在语音设置里配置火山引擎，或用键盘输入。',
  denied: '仍可打字。要使用语音输入，请在系统设置的「隐私与安全 → 权限管理 → 麦克风」中允许鱼鱼 Code 使用麦克风。',
  failed: '无法使用语音输入，请稍后再试或打字输入。',
  network: '无法连接火山引擎，请检查网络后重试。',
  credentials: '火山引擎拒绝了凭据或资源 ID，请在语音输入设置里检查 API Key 或 App ID 和 Token。',
  quota: '火山引擎额度用完、欠费或并发超限，请到火山引擎控制台查看。',
  server: '火山引擎服务暂时出错，请重试或切换到系统识别。',
  audio: '无法录音或识别音频，请检查麦克风和流式语音识别的资源 ID。',
  readError: '无法读取本机安全存储中的语音凭据，请解锁设备后重试。',
  clearError: '未能清除本机的火山引擎凭据，请在语音输入设置里再试一次。',
  interrupted: '语音输入已中断，识别到的文字没有保留。',
  empty: '没听清，请再试一次。',
};

const en: VoiceText = {
  title: 'Voice input',
  system: 'System recognition',
  onDevice: 'On-device',
  cloud: 'Volcengine',
  unavailable: 'Volcengine is unavailable in this environment.',
  consentTitle: 'Allow Volcengine to transcribe audio?',
  consent: 'This device sends audio directly to Volcengine, which transcribes it and returns the text. Volcengine may charge your account for recognition and tests.',
  agree: 'Allow',
  auth: 'Authentication',
  resource: 'Resource ID',
  hourly: 'Hourly',
  concurrent: 'Concurrent',
  custom: 'Custom',
  save: 'Save and use Volcengine',
  saved: 'Saved securely. Applies to the next recording.',
  saveError: 'Couldn’t save voice credentials. Unlock this device and try again.',
  storage: 'Credentials stay in secure storage on this device, excluded from backup and sync. Leave fields blank to keep saved values.',
  clear: 'Clear credentials',
  clearPrompt: 'Remove the credentials and consent from this device and switch to system recognition?',
  cleared: 'Credentials and consent removed.',
  polish: 'Polish and correction',
  punctuation: 'Automatic punctuation',
  numbers: 'Number normalization',
  fillers: 'Remove filler words and repetitions',
  refine: 'Two-pass refinement',
  test: 'Test credentials',
  testing: 'Testing…',
  verified: 'Connection verified.',
  clip: 'Tests send a 0.6-second built-in clip to Volcengine. The microphone stays off.',
  invalid: 'Enter valid credentials and a Resource ID without spaces or line breaks.',
  supported: 'System recognition transcribes Mandarin offline on this device.',
  unsupported: 'This device cannot recognize Mandarin offline. You can still type.',
  preparing: 'Getting ready…',
  finishing: 'Transcribing…',
  cancel: 'Cancel',
  finish: 'Done',
  finishAndSend: 'Finish and send',
  useSystemOnce: 'Use system recognition',
  settings: 'Voice settings',
  dismiss: 'Dismiss',
  systemFailed: 'System speech recognition is unavailable right now. Set up Volcengine in Voice settings or type instead.',
  denied: 'You can still type. To dictate, allow Yuyu Code in Settings → Privacy & security → Permission manager → Microphone.',
  failed: 'Voice input is unavailable. Try again later or type instead.',
  network: 'Couldn’t reach Volcengine. Check your network connection and try again.',
  credentials: 'Volcengine rejected your credentials or Resource ID. Check your API Key or App ID and Token in Voice input settings.',
  quota: 'Volcengine quota is exhausted, overdue, or over the concurrency limit. Check your billing console.',
  server: 'Volcengine returned a temporary server error. Try again or switch to system recognition.',
  audio: 'Couldn’t record or recognize audio. Check your microphone and streaming ASR Resource ID.',
  readError: 'Couldn’t read voice credentials from secure storage. Unlock this device and try again.',
  clearError: 'Couldn’t clear Volcengine credentials on this device. Try again in Voice input settings.',
  interrupted: 'Voice input was interrupted, and the recognized text wasn’t kept.',
  empty: 'No speech detected. Try again.',
};

export function voiceText(language: string): VoiceText {
  return language.startsWith('zh') ? zh : en;
}

export function voiceFailure(language: string, reason?: AsrFailure): string {
  const copy = voiceText(language);
  switch (reason) {
    case 'network': return copy.network;
    case 'credentials': return copy.credentials;
    case 'quota': return copy.quota;
    case 'server': return copy.server;
    case 'audio': return copy.audio;
    default: return copy.failed;
  }
}
