// Yuyu Code's own SSH probe copy on HarmonyOS. A sync takes upstream's ProvidersThemesStrings.ets
// whole, so text that is ours alone lives here, picked by the same language rule.

import type { SshProbeStatus } from '../../../../../yuyu_kit/src/main/ets/index';
import type { SshSaveProblem } from '../state/SshVaultEdits';

export function sshSaveNotice(problem: SshSaveProblem, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  switch (problem) {
    case 'notSent':
      return zh ? '保存请求没有发出去，请重试。' : 'Save request was not sent. Try again.';
    case 'rejected':
      return zh ? '电脑拒绝了这次保存。请检查填写的内容。' : 'The computer rejected the save. Check the fields.';
    case 'unsupported':
      return zh ? '这台电脑的版本不支持保存，请在电脑上操作。' : 'This version doesn’t support saving here. Edit on the computer.';
    case 'uncertain':
      return zh ? '无法确认是否保存。请先刷新清单核对。' : 'Couldn’t confirm the save. Refresh the list to check first.';
    case 'ambiguous':
      return zh ? '有多条匹配的记录，请返回清单核对。' : 'Several entries match. Go back to the list to check.';
    case 'matched':
      return zh ? '已找到匹配的记录，正在编辑这条记录。' : 'A matching entry was found. You’re now editing it.';
    default:
      return '';
  }
}

export function sshSavedRefreshFailed(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '已保存，清单没能更新。请刷新查看。'
    : 'Saved. Refresh to see the updated list.';
}

export function sshEditOnComputer(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '请在电脑上编辑这条凭据。' : 'Edit this credential on the computer.';
}

export function sshDeleteCredentialTitle(label: string, language: string): string {
  return language.toLowerCase().startsWith('zh') ? `删除凭据「${label}」？` : `Delete credential “${label}”?`;
}

export function sshDeleteCredentialMessage(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '如果有服务器还在使用这条凭据，请先为它们指定其他凭据。'
    : 'If any servers use this credential, assign them another one first.';
}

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

export interface SshImportCopy {
  title: string;
  empty: string;
  noMatches: string;
  selectAll: string;
  deselect: string;
  added: string;
  gitOnly: string;
  via: string;
  nonAscii: string;
  importCount: string;
  importing: string;
  unavailable: string;
  unreadable: string;
  missing: string;
  refreshFailed: string;
  notSent: string;
  uncertain: string;
  skipped: string;
  existing: string;
  full: string;
  invalid: string;
}

const importEn: SshImportCopy = {
  title: 'Import from SSH config',
  empty: 'No servers in the computer’s SSH config.',
  noMatches: 'No matching servers.',
  selectAll: 'Select all',
  deselect: 'Deselect all',
  added: 'Added',
  gitOnly: 'Git only',
  via: 'Through {jump}',
  nonAscii: 'Names with non-ASCII characters can’t be imported.',
  importCount: 'Import {n}',
  importing: 'Importing…',
  unavailable: 'This computer doesn’t support SSH imports.',
  unreadable: 'Couldn’t read the SSH settings on the computer.',
  missing: 'SSH isn’t installed on the computer.',
  refreshFailed: 'Couldn’t refresh the server list. Retry to check it without importing again.',
  notSent: 'Import request was not sent. Try again.',
  uncertain: 'The import may have gone through. Check the updated list before choosing again.',
  skipped: 'Skipped servers',
  existing: 'Already added',
  full: 'Server list full. The limit is {n}.',
  invalid: 'The computer rejected the name, address or port.',
};

const importZh: SshImportCopy = {
  title: '从 SSH 配置导入',
  empty: '电脑的 SSH 配置里没有服务器。',
  noMatches: '没有匹配的服务器。',
  selectAll: '全选',
  deselect: '取消全选',
  added: '已添加',
  gitOnly: '只用来收发代码',
  via: '经由 {jump} 跳转',
  nonAscii: '名字里有中文等字符，导不进来',
  importCount: '导入 {n} 台',
  importing: '正在导入…',
  unavailable: '这台电脑不支持从 SSH 配置导入。',
  unreadable: '读不到电脑的 SSH 配置。',
  missing: '电脑上没有安装 SSH。',
  refreshFailed: '没能刷新服务器列表。重试只会重新读取，不会再次导入。',
  notSent: '导入请求没有发出去，请重试。',
  uncertain: '不知道导进去没有。请核对刷新后的列表，再选择要导入的服务器。',
  skipped: '跳过的服务器',
  existing: '已经有了',
  full: '满了，最多 {n} 台',
  invalid: '名字、地址或端口电脑不收',
};

export function sshImportText(language: string): SshImportCopy {
  return language.toLowerCase().startsWith('zh') ? importZh : importEn;
}
