// Words for the sounds a device makes for each kind of notification.

import type { NotificationSoundChoice, NotificationSoundScenario } from '../../../../../yuyu_kit/src/main/ets/index';

export interface SoundScenarioText {
  title: string;
  note: string;
}

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

export function subscriptionExpiryTitle(language: string): string {
  return isZh(language) ? '订阅到期' : 'Subscription expiry';
}

export function soundSectionTitle(language: string): string {
  return isZh(language) ? '提示音' : 'Sounds';
}

export function soundSectionNote(language: string): string {
  return isZh(language)
    ? '没改过的用主题自带的声音，主题没有就用系统默认。设备配对请求始终用系统默认。'
    : 'Unchanged ones use the theme\'s sound, or the system default when it has none. Pairing requests always use the system default.';
}

export function soundPreviewText(title: string, language: string): string {
  return isZh(language) ? `试听：${title}` : `Preview: ${title}`;
}

export function soundScenarioText(scenario: NotificationSoundScenario, language: string): SoundScenarioText {
  const zh = isZh(language);
  switch (scenario) {
    case 'approval':
      return zh ? { title: '需要你处理', note: '权限请求和智能体的提问' }
        : { title: 'Needs you', note: 'Permission requests and agent questions' };
    case 'turnEnded':
      return zh ? { title: '一轮完成', note: '普通会话跑完一轮' }
        : { title: 'Turn finished', note: 'A session finishes a turn' };
    case 'error':
      return zh ? { title: '出错或中断', note: '一轮对话失败、定时任务先停着或套餐额度用完' }
        : { title: 'Errors', note: 'Failed turns, routines on hold, and reached plan limits' };
    case 'bot':
      return zh ? { title: 'Bot 消息', note: 'Bot 的回复和工作总结' }
        : { title: 'Bot messages', note: 'Bot replies and work summaries' };
    default:
      return zh ? { title: '子任务和定时任务', note: '子智能体或定时任务完成' }
        : { title: 'Subtasks and routines', note: 'A subagent or a routine finishes' };
  }
}

export function soundChoiceText(choice: NotificationSoundChoice, themeHasSound: boolean, language: string): string {
  const zh = isZh(language);
  switch (choice) {
    case 'glass': return zh ? '玻璃' : 'Glass';
    case 'pop': return zh ? '水滴' : 'Pop';
    case 'tink': return zh ? '叮' : 'Tink';
    case 'chime': return zh ? '风铃' : 'Chime';
    case 'basso': return zh ? '低音' : 'Basso';
    case 'none': return zh ? '静音' : 'None';
    case 'system': return zh ? '系统默认' : 'System default';
    default: return themeHasSound ? (zh ? '跟随主题' : 'Theme') : (zh ? '系统默认' : 'System default');
  }
}
