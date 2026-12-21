// Yuyu Code's own SSH probe copy on HarmonyOS. A sync takes upstream's ProvidersThemesStrings.ets
// whole, so text that is ours alone lives here, picked by the same language rule.

import type { SshProbeStatus } from '../../../../../yuyu_kit/src/main/ets/index';

/** Status badge label for a Git-only SSH host probe result. */
export function sshProbeGitOnlyBadgeText(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '仅用于 Git' : 'Git only';
}

/** Detail message shown when an SSH host only accepts Git and offers no shell access. */
export function sshProbeGitOnlyDetailText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '仅用于 Git 的 SSH 主机，不支持交互式 shell。'
    : 'Git-only SSH host. Shell access is not available.';
}

/** Status badge label when an SSH host cannot be reached during probing. */
export function sshProbeUnreachableBadgeText(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '连不上' : 'Unreachable';
}

/** Status badge label when an SSH probe fails with an error or unrecognized status. */
export function sshProbeErrorBadgeText(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '探测失败' : 'Probe failed';
}

/** Fallback detail when an unreachable or failed SSH probe provides no error string. */
export function sshProbeFailedDetailText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '无法连接服务器以检查主机密钥。'
    : 'Could not connect to server to inspect host key.';
}

/** Icon key rendered beside an SSH probe status badge and detail message. */
export function sshProbeStatusIcon(status: SshProbeStatus): string {
  if (status === 'git_only') return 'branch';
  if (status === 'matched') return 'check-circle';
  if (status === 'mismatch') return 'alert';
  if (status === 'unverified') return 'shield';
  return 'alert-circle';
}
