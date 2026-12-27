// Pure ArkTS/TypeScript helpers for HarmonyOS language-preference synchronization:
// maps in-app language settings to HarmonyOS system preferred-language tags, active locale tags,
// localized built-in theme names, notification re-publish decisions, and AppStore fallback errors.

import { yuyuShownName } from '../../../../../yuyu_kit/src/main/ets/index';

export type EffectiveAppLanguage = 'zh-CN' | 'en';

export type AppStoreFallbackErrorKind =
  | 'load_routines'
  | 'routines_corrupt'
  | 'routines_newer'
  | 'load_workflows'
  | 'load_ssh_vault'
  | 'load_remote_access'
  | 'computer_offline'
  | 'request_failed'
  | 'check_failed'
  | 'check_update'
  | 'download_update'
  | 'restart_update'
  | 'no_connected_computer'
  | 'theme_json_empty'
  | 'theme_json_too_large'
  | 'theme_zip_empty'
  | 'theme_zip_too_large';

/** Maps persisted in-app language preference to the argument accepted by `i18n.System.setAppPreferredLanguage`. */
export function preferredSystemLanguageTag(preference: string): string {
  const normalized = preference.trim().toLowerCase();
  if (normalized === 'system' || normalized.length === 0) {
    return 'default';
  }
  if (normalized.startsWith('zh')) {
    return 'zh-CN';
  }
  if (normalized.startsWith('en')) {
    return 'en-US';
  }
  return 'default';
}

/** Resolves the effective bilingual app language (`'zh-CN'` or `'en'`) from preference and OS language. */
export function effectiveAppLanguageTag(preference: string, systemLanguage: string): EffectiveAppLanguage {
  const normalized = preference.trim().toLowerCase();
  if (normalized.startsWith('zh')) {
    return 'zh-CN';
  }
  if (normalized.startsWith('en')) {
    return 'en';
  }
  return systemLanguage.trim().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

/** Resolves the BCP 47 locale tag for calendar/number formatting (follows OS locale only under `'system'`). */
export function effectiveLocaleTag(preference: string, systemLocale: string): string {
  const normalized = preference.trim().toLowerCase();
  if (normalized.startsWith('zh')) {
    return 'zh-CN';
  }
  if (normalized.startsWith('en')) {
    return 'en-US';
  }
  const trimmedSystem = systemLocale.trim();
  return trimmedSystem.length > 0 ? trimmedSystem : 'zh-CN';
}

/** Formats an integer count for an explicit app language rather than the ambient OS locale. */
export function formatCountForLanguage(value: number, language: string): string {
  const tag = language.trim().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
  return value.toLocaleString(tag);
}

/** Localized display name for the built-in default theme. */
export function builtinThemeDisplayName(language: string): string {
  return yuyuShownName(language.trim().toLowerCase().startsWith('zh'));
}

/** True when already-published notifications should be silently refreshed for a language change. */
export function shouldRepublishNotificationForLanguage(
  previousLanguage: string | null,
  nextLanguage: string,
): boolean {
  return previousLanguage !== null && previousLanguage !== nextLanguage;
}

/** Localized fallback error messages used when host/store calls fail without a specific message. */
export function appStoreFallbackError(kind: AppStoreFallbackErrorKind, language: string): string {
  const isZh = language.trim().toLowerCase().startsWith('zh');
  if (kind === 'load_routines') {
    return isZh ? '加载定时任务失败' : 'Failed to load routines';
  }
  if (kind === 'routines_corrupt') {
    return isZh ? '电脑上的定时任务文件已损坏。请在电脑上检查文件和备份。'
      : 'The routines file is damaged. Check the file and its backup on the computer.';
  }
  if (kind === 'routines_newer') {
    return isZh ? '定时任务文件由更新版本创建。请更新电脑上的鱼鱼 Code。'
      : 'A newer version created the routines file. Update Yuyu Code on the computer.';
  }
  if (kind === 'load_workflows') {
    return isZh ? '加载工作流失败' : 'Failed to load workflows';
  }
  if (kind === 'load_ssh_vault') {
    return isZh ? '加载 SSH 密钥库失败' : 'Failed to load SSH vault';
  }
  if (kind === 'load_remote_access') {
    return isZh ? '加载远程访问状态失败' : 'Failed to load remote access';
  }
  if (kind === 'computer_offline') {
    return isZh ? '电脑已离线' : 'Computer is offline';
  }
  if (kind === 'request_failed') {
    return isZh ? '请求失败' : 'Request failed';
  }
  if (kind === 'check_failed') {
    return isZh ? '检查失败' : 'Check failed';
  }
  if (kind === 'check_update') {
    return isZh ? '检查更新失败' : 'Check failed';
  }
  if (kind === 'download_update') {
    return isZh ? '下载更新失败' : 'Download failed';
  }
  if (kind === 'restart_update') {
    return isZh ? '重启更新失败' : 'Restart failed';
  }
  if (kind === 'theme_json_empty') {
    return isZh ? '主题 JSON 为空。' : 'Theme JSON is empty.';
  }
  if (kind === 'theme_json_too_large') {
    return isZh ? '主题 JSON 超过 256 KB 上限。' : 'Theme JSON exceeds the 256 KB limit.';
  }
  if (kind === 'theme_zip_empty') {
    return isZh ? '主题压缩包为空。' : 'Theme zip archive is empty.';
  }
  if (kind === 'theme_zip_too_large') {
    return isZh ? '主题压缩包超过 25 MB 上限。' : 'Theme zip exceeds the 25 MB limit.';
  }
  return isZh ? '当前没有已连接的电脑。' : 'No connected computer.';
}
