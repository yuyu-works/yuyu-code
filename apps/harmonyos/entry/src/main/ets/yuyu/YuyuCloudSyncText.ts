// What the Cloud Sync page calls the things a computer syncs, and how it says where sync stands there.

import { hostMessageText } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  HostConfigSyncState,
  HostSyncBackendOption,
  HostSyncConflict,
  HostSyncIssue,
  HostSyncPendingApproval,
} from '../../../../../yuyu_kit/src/main/ets/index';

export type SyncStanding = 'synced' | 'syncing' | 'notSynced' | 'waiting' | 'off' | 'noKey' | 'error' | 'unknown';

function isChinese(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** A key this app does not know is "other content". The key itself would tell the user nothing. */
export function syncDomainName(key: string, language: string): string {
  const zh = isChinese(language);
  switch (key) {
    case 'settings': return zh ? '设置和偏好' : 'Settings & preferences';
    case 'themes': return zh ? '主题' : 'Themes';
    case 'skills': return zh ? '技能' : 'Skills';
    case 'mcp': return zh ? 'MCP 服务器' : 'MCP servers';
    case 'workflows': return zh ? '工作流' : 'Workflows';
    case 'commands-roles': return zh ? '斜杠命令和角色' : 'Slash commands & roles';
    case 'plugins': return zh ? '插件' : 'Plugins';
    case 'memory': return zh ? '记忆（全局、项目和 Bot）' : 'Memory (global, project & bot)';
    case 'secrets': return zh ? '凭据库（端到端加密）' : 'Credentials vault (E2EE)';
    case 'hosts-network': return zh ? '电脑和中继偏好' : 'Hosts & relay preferences';
    case 'tasks-board': return zh ? '项目和脚本信息' : 'Projects & scripts metadata';
    case 'client-prefs': return zh ? '跨平台界面偏好' : 'Cross-platform UI preferences';
    case 'botPersonas': return zh ? 'Bot 人设' : 'Bot personas';
    case 'routines': return zh ? '定时任务模板' : 'Routines templates';
    case 'sshBookmarks': return zh ? 'SSH 服务器书签' : 'SSH server bookmarks';
    case 'modelProviders': return zh ? '模型供应商' : 'Model providers';
    case 'optional': return zh ? '扩展内容' : 'Extra content';
    default: return zh ? '其他内容' : 'Other content';
  }
}

export function syncUnknownText(language: string): string {
  return isChinese(language) ? '未知' : 'Unknown';
}

export function syncBackendName(state: HostConfigSyncState, language: string): string {
  const backend = state.availableBackends.find((b: HostSyncBackendOption): boolean => b.id === state.backendId);
  return backend !== undefined && backend.name.length > 0 ? backend.name : syncUnknownText(language);
}

function noName(language: string): string {
  return isChinese(language) ? '没有名称' : 'No name';
}

export function syncApprovalName(item: HostSyncPendingApproval, language: string): string {
  return item.summary.length > 0 ? item.summary : noName(language);
}

/**
 * Whether the host sent an id because it knows no name: the item's, or for a key the provider's.
 * Workflows and plugins always have a name, which may be the same as their id.
 */
function isIdForName(item: HostSyncConflict | HostSyncIssue): boolean {
  if (item.title === item.itemId) return item.domain !== 'workflows' && item.domain !== 'plugins';
  return item.domain === 'secrets' && item.itemId.endsWith(`:${item.title}`);
}

export function syncConflictName(conflict: HostSyncConflict, language: string): string {
  const name = conflict.title.length === 0 || isIdForName(conflict) ? noName(language) : conflict.title;
  return `${syncDomainName(conflict.domain, language)} · ${name}`;
}

export function syncStanding(state: HostConfigSyncState): SyncStanding {
  switch (state.status) {
    case 'syncing':
      return 'syncing';
    case 'error':
      return 'error';
    case 'account_confirm':
    case 'generation_mismatch':
      return 'waiting';
    case 'locked':
      return state.keyInitialized ? 'waiting' : 'noKey';
    case 'disabled':
      return state.keyInitialized ? 'off' : 'noKey';
    case 'pro_required':
      return 'notSynced';
    case 'idle':
      if (state.error !== undefined) return 'error';
      return state.lastSyncAt !== undefined ? 'synced' : 'notSynced';
    default:
      return 'unknown';
  }
}

export function syncWaitingText(language: string): string {
  return isChinese(language) ? '等你处理' : 'Waiting for you';
}

export function syncNotSyncedText(language: string): string {
  return isChinese(language) ? '尚未同步' : 'Not synced';
}

/** What the computer waits for, in place of the host's internal words, or why sync failed there. */
export function syncDetail(state: HostConfigSyncState, language: string): string {
  const zh = isChinese(language);
  if (state.status === 'account_confirm') {
    return zh
      ? '这台电脑上的内容之前和另一个账号同步过。要不要合并到现在的账号，请在电脑上确认。'
      : 'The content on this computer was synced with another account. Confirm on the computer whether to merge it.';
  }
  if (state.status === 'generation_mismatch') {
    return zh
      ? '云端的同步内容被重置过。请在电脑上确认，之后会继续同步。'
      : 'The synced content in the cloud was reset. Confirm on the computer to go on syncing.';
  }
  if (state.status === 'locked' && state.keyInitialized) {
    return zh
      ? '云端内容的恢复码换过了。请在电脑上输入新的恢复码。'
      : 'The cloud content has a new recovery code. Enter it on the computer.';
  }
  if (state.status === 'pro_required') {
    return zh ? '现在的账号套餐不能使用云同步。' : 'The current account plan does not include cloud sync.';
  }
  return state.error ?? '';
}

export function syncRequestKeyText(device: string, language: string): string {
  return isChinese(language) ? `从「${device}」请求密钥交接` : `Request the key from ${device}`;
}

export function syncNoPeerText(language: string): string {
  return isChinese(language)
    ? '现在没有已配对的其他电脑在线。'
    : 'No other paired computer is online right now.';
}

export function syncConfirmThereText(device: string, language: string): string {
  return isChinese(language)
    ? `请到「${device}」上核对同一个安全码并确认。`
    : `Check that ${device} shows the same code, and confirm there.`;
}

/** What the computer could not sync. Once sync is off, its list says nothing about now. */
export function syncIssues(state: HostConfigSyncState): HostSyncIssue[] {
  return state.enabled && state.keyInitialized ? state.issues : [];
}

/** One of the computer's own texts for that list. Empty for one this version does not know. */
export function syncIssuesText(name: string, language: string, count: number = 0): string {
  return hostMessageText({ key: `sync.issues.${name}`, params: { count } }, language) ?? '';
}

/** That the rest still syncs, while it does. */
export function syncIssuesDetail(state: HostConfigSyncState, language: string): string {
  const standing = syncStanding(state);
  return standing === 'synced' || standing === 'syncing' ? syncIssuesText('body', language) : '';
}

/** Only what kind of item it is where the host knows no name, or means all of that kind. */
export function syncIssueName(issue: HostSyncIssue, language: string): string {
  if (issue.domain === 'settings' && issue.itemId.startsWith('conflict-notice-')) {
    return hostMessageText({ key: 'sync.noticeTitle', params: {} }, language) ?? '';
  }
  const kind = syncDomainName(issue.domain, language);
  return issue.title.length === 0 || isIdForName(issue) ? kind : `${kind} · ${issue.title}`;
}

/** The limit an item passed depends on what it is, so the computer has a text for each. */
function reasonName(issue: HostSyncIssue): string {
  if (issue.reason === 'read_failed' && issue.itemId.length === 0) return 'folder_failed';
  if (issue.reason !== 'too_large') return issue.reason;
  switch (issue.domain) {
    case 'commands-roles': return 'too_large_command';
    case 'workflows': return 'too_large_workflow';
    case 'skills': return 'too_large_skill';
    default: return 'too_large';
  }
}

export function syncIssueReason(issue: HostSyncIssue, language: string): string {
  const reason = syncIssuesText(`reasons.${reasonName(issue)}`, language);
  if (reason.length > 0) return reason;
  return isChinese(language) ? '原因请到电脑的云同步页查看' : 'see why on the Cloud sync page of the computer';
}
