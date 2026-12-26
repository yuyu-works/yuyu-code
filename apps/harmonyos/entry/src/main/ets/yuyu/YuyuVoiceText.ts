import type { AsrFailure } from '../../../../../yuyu_kit/src/main/ets/voice/VolcengineAsrProtocol';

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
  network: string;
  credentials: string;
  server: string;
  quota: string;
  audio: string;
  readError: string;
  clearError: string;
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
  network: '无法连接火山引擎，请检查网络后重试。',
  credentials: '火山引擎拒绝了凭据或资源 ID，请在语音输入设置里检查 API Key 或 App ID 和 Token。',
  quota: '火山引擎额度用完、欠费或并发超限，请到火山引擎控制台查看。',
  server: '火山引擎服务暂时出错，请重试或切换到系统识别。',
  audio: '无法录音或识别音频，请检查麦克风和流式语音识别的资源 ID。',
  readError: '无法读取本机安全存储中的语音凭据，请解锁设备后重试。',
  clearError: '未能清除本机的火山引擎凭据，已停用。请在语音输入设置里重试清除。',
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
  network: 'Couldn’t reach Volcengine. Check your network connection and try again.',
  credentials: 'Volcengine rejected your credentials or Resource ID. Check your API Key or App ID and Token in Voice input settings.',
  quota: 'Volcengine quota is exhausted, overdue, or over the concurrency limit. Check your billing console.',
  server: 'Volcengine returned a temporary server error. Try again or switch to system recognition.',
  audio: 'Couldn’t record or recognize audio. Check your microphone and streaming ASR Resource ID.',
  readError: 'Couldn’t read voice credentials from secure storage. Unlock this device and try again.',
  clearError: 'Couldn’t remove Volcengine credentials from this device. They’re disabled. Retry removal in Voice input settings.',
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
