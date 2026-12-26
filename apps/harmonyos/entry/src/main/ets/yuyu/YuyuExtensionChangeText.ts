// Yuyu Code's own HarmonyOS copy and preview row formatting for Marketplace `extension_change`
// approval cards. Lives under `entry/src/main/ets/yuyu/` so upstream string table syncs never
// overwrite it. Supports English and Simplified Chinese.

import { previewText } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  ExtensionChangeCardState,
  ExtensionChangeDecision,
  ExtensionChangeEntry,
  ExtensionUndoState,
  ExtensionKind,
  ExtensionSwitchValue,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { formatRpcFailure } from './YuyuServerCopy';

export interface ExtensionPreviewRow {
  label: string;
  value: string;
}

/** Unique ArkUI ForEach key incorporating entry identity, language, position, label, and value. */
export function extensionPreviewRowKey(
  entryId: string,
  language: string,
  idx: number,
  row: ExtensionPreviewRow,
): string {
  return `${entryId}:${language}:${idx}:${row.label}:${row.value}`;
}

interface ExtensionChangeCopy {
  installHeading: string;
  switchHeading: string;
  installAction: string;
  applyAction: string;
  declineAction: string;
  retryAction: string;
  installingProgress: string;
  applyingProgress: string;
  decliningProgress: string;
  alreadyAnsweredElsewhere: string;
  offlineError: string;
  failedSendFallback: string;
  marketplaceKind: string;
  plugin: string;
  skill: string;
  theme: string;
  source: string;
  version: string;
  risk: string;
  activate: string;
  agents: string;
  allAgents: string;
  allowedTools: string;
  runtime: string;
  includes: string;
  permissions: string;
  script: string;
  hooks: string;
  runsWithYourPermissions: string;
  on: string;
  off: string;
  runtimeContentOnly: string;
  runtimeSandboxedScript: string;
  runtimeNativeCode: string;
  low: string;
  caution: string;
  high: string;
  official: string;
  verified: string;
  community: string;
  privateTrust: string;
  external: string;
  skills: string;
  servers: string;
  commands: string;
  roles: string;
  workflows: string;
  themes: string;
  templates: string;
  approved: string;
  installed: string;
  applied: string;
  needsSetup: string;
  undone: string;
  changedAgain: string;
  declined: string;
  expired: string;
  withdrawn: string;
  failed: string;
  settledFallback: string;
}

const EN_COPY: ExtensionChangeCopy = {
  installHeading: 'Install extension',
  switchHeading: 'Change extensions',
  installAction: 'Install',
  applyAction: 'Apply',
  declineAction: 'Decline',
  retryAction: 'Retry',
  installingProgress: 'Installing…',
  applyingProgress: 'Applying…',
  decliningProgress: 'Declining…',
  alreadyAnsweredElsewhere: 'Already answered on another device',
  offlineError: 'Computer is offline',
  failedSendFallback: 'Failed to send response. Tap to retry.',
  marketplaceKind: 'Marketplace',
  plugin: 'Plugin',
  skill: 'Skill',
  theme: 'Theme',
  source: 'Source',
  version: 'Version',
  risk: 'Risk',
  activate: 'Activate',
  agents: 'Agents',
  allAgents: 'All agents',
  allowedTools: 'Allowed without asking',
  runtime: 'Runtime',
  includes: 'Includes',
  permissions: 'Permissions',
  script: 'Script',
  hooks: 'Hooks',
  runsWithYourPermissions: 'Runs with your permissions',
  on: 'On',
  off: 'Off',
  runtimeContentOnly: 'Content only',
  runtimeSandboxedScript: 'Sandboxed script',
  runtimeNativeCode: 'Native code',
  low: 'Low',
  caution: 'Caution',
  high: 'High',
  official: 'Official',
  verified: 'Verified',
  community: 'Community',
  privateTrust: 'Private',
  external: 'External',
  skills: 'Skills',
  servers: 'Servers',
  commands: 'Commands',
  roles: 'Roles',
  workflows: 'Workflows',
  themes: 'Themes',
  templates: 'Templates',
  approved: 'Approved',
  installed: 'Installed',
  applied: 'Applied',
  needsSetup: 'Needs setup',
  undone: 'Undone',
  changedAgain: 'Changed again',
  declined: 'Declined',
  expired: 'Expired',
  withdrawn: 'Withdrawn',
  failed: 'Failed',
  settledFallback: 'Settled',
};

const ZH_COPY: ExtensionChangeCopy = {
  installHeading: '安装扩展',
  switchHeading: '更改扩展',
  installAction: '安装',
  applyAction: '应用',
  declineAction: '拒绝',
  retryAction: '重试',
  installingProgress: '正在安装…',
  applyingProgress: '正在应用…',
  decliningProgress: '正在拒绝…',
  alreadyAnsweredElsewhere: '已在其他设备答复',
  offlineError: '电脑已离线',
  failedSendFallback: '发送答复失败，点按重试。',
  marketplaceKind: '市场',
  plugin: '插件',
  skill: '技能',
  theme: '主题',
  source: '来源',
  version: '版本',
  risk: '风险',
  activate: '启用',
  agents: '智能体',
  allAgents: '所有智能体',
  allowedTools: '不再询问的工具',
  runtime: '运行方式',
  includes: '包含内容',
  permissions: '权限',
  script: '脚本',
  hooks: '钩子',
  runsWithYourPermissions: '以你的权限运行',
  on: '开启',
  off: '关闭',
  runtimeContentOnly: '仅内容',
  runtimeSandboxedScript: '沙盒脚本',
  runtimeNativeCode: '原生代码',
  low: '低',
  caution: '注意',
  high: '高',
  official: '官方',
  verified: '已验证',
  community: '社区',
  privateTrust: '私有',
  external: '外部',
  skills: '技能',
  servers: '服务器',
  commands: '命令',
  roles: '角色',
  workflows: '工作流',
  themes: '主题',
  templates: '模板',
  approved: '已批准',
  installed: '已安装',
  applied: '已应用',
  needsSetup: '需要配置',
  undone: '已撤销',
  changedAgain: '已再次更改',
  declined: '已拒绝',
  expired: '已过期',
  withdrawn: '已撤回',
  failed: '失败',
  settledFallback: '已处理',
};

function copyFor(language: string): ExtensionChangeCopy {
  return language.toLowerCase().startsWith('zh') ? ZH_COPY : EN_COPY;
}

export function extensionChangeHeading(entry: ExtensionChangeEntry, language: string): string {
  const t = copyFor(language);
  return entry.action === 'install' ? t.installHeading : t.switchHeading;
}

export function extensionChangeConfirmLabel(entry: ExtensionChangeEntry, language: string): string {
  const t = copyFor(language);
  return entry.action === 'install' ? t.installAction : t.applyAction;
}

export function extensionChangeDeclineLabel(language: string): string {
  return copyFor(language).declineAction;
}

export function extensionChangeRetryLabel(language: string): string {
  return copyFor(language).retryAction;
}

export function extensionChangeInFlightLabel(
  entry: ExtensionChangeEntry,
  decision: ExtensionChangeDecision | undefined,
  language: string,
): string {
  const t = copyFor(language);
  if (decision === 'decline') return t.decliningProgress;
  return entry.action === 'install' ? t.installingProgress : t.applyingProgress;
}

export function extensionChangeAlreadyAnsweredText(language: string): string {
  return copyFor(language).alreadyAnsweredElsewhere;
}

export function extensionUndoCheckLabel(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '核实状态' : 'Check status';
}

export function extensionUndoError(state: ExtensionUndoState, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  switch (state) {
    case 'uncertain': return zh ? '还不能确认是否已撤销，请核实电脑上的记录。' :
      'Undo is unconfirmed. Check the record on the computer.';
    case 'retry': return zh ? '电脑上的记录仍未撤销，可以重试。' : 'The change is still in place. You can try again.';
    case 'conflict': return zh ? '后来已有改动，无法再撤销。' : 'A later change prevents undo.';
    case 'denied': return zh ? '没有权限撤销这次改动。' : 'No permission to undo this change.';
    case 'unsupported': return zh ? '这台电脑不支持撤销扩展改动。' : 'This computer cannot undo extension changes.';
    default: return '';
  }
}

export function extensionChangeErrorText(
  offline: boolean | undefined,
  rawMessage: string | undefined,
  language: string,
  code?: string,
  reason?: string,
): string {
  const t = copyFor(language);
  if (offline === true) return t.offlineError;
  const trimmed = rawMessage?.trim() ?? '';
  const snakeReason = reason ?? (/^[a-z][a-z0-9_]*$/.test(trimmed) ? trimmed : undefined);
  if (trimmed.length === 0 && code === undefined && snakeReason === undefined) {
    return t.failedSendFallback;
  }
  return formatRpcFailure(
    code,
    snakeReason,
    trimmed.length > 0 ? trimmed : undefined,
    language,
    t.failedSendFallback,
  );
}

export function extensionChangeInboxKindLabel(language: string): string {
  return copyFor(language).marketplaceKind;
}

export function extensionKindLabel(kind: ExtensionKind, language: string): string {
  const t = copyFor(language);
  if (kind === 'plugin') return t.plugin;
  if (kind === 'skill') return t.skill;
  return t.theme;
}

export function extensionTokenLabel(key: string, language: string): string {
  const t = copyFor(language);
  switch (key) {
    case 'low': return t.low;
    case 'caution': return t.caution;
    case 'high': return t.high;
    case 'official': return t.official;
    case 'verified': return t.verified;
    case 'community': return t.community;
    case 'private': return t.privateTrust;
    case 'external': return t.external;
    case 'skills': return t.skills;
    case 'servers': return t.servers;
    case 'commands': return t.commands;
    case 'roles': return t.roles;
    case 'workflows': return t.workflows;
    case 'themes': return t.themes;
    case 'templates': return t.templates;
    default: return key;
  }
}

function formatSwitchValue(value: ExtensionSwitchValue, language: string): string {
  if (typeof value === 'boolean') {
    const t = copyFor(language);
    return value ? t.on : t.off;
  }
  return value;
}

function formatSwitchChange(
  field: string,
  from: ExtensionSwitchValue,
  to: ExtensionSwitchValue,
  language: string,
): string {
  const t = copyFor(language);
  const scope = field === 'agents' ? `${t.agents} · ` : '';
  return `${scope}${formatSwitchValue(from, language)} → ${formatSwitchValue(to, language)}`;
}

export function extensionChangePreviewRows(
  entry: ExtensionChangeEntry,
  language: string,
): ExtensionPreviewRow[] {
  const t = copyFor(language);
  const rows: ExtensionPreviewRow[] = [];
  const install = entry.install;
  if (install === undefined) {
    for (let i = 0; i < entry.items.length; i++) {
      const item = entry.items[i];
      const diff = formatSwitchChange(item.field, item.from, item.to, language);
      rows.push({
        label: extensionKindLabel(item.kind, language),
        value: `${item.title} · ${diff}`,
      });
    }
    return rows;
  }

  rows.push({ label: extensionKindLabel(install.kind, language), value: install.title });
  const trustLabel = extensionTokenLabel(install.trust, language);
  rows.push({
    label: t.source,
    value: install.sourceLabel.length > 0 ? `${install.sourceLabel} · ${trustLabel}` : trustLabel,
  });
  if (install.version !== undefined && install.version.length > 0) {
    rows.push({ label: t.version, value: install.version });
  }
  rows.push({ label: t.risk, value: extensionTokenLabel(install.risk, language) });

  if (install.kind === 'theme') {
    rows.push({ label: t.activate, value: install.activate === false ? t.off : t.on });
  }

  if (install.kind === 'skill') {
    const agentsValue = Array.isArray(install.agents) && install.agents.length > 0
      ? install.agents.join(', ')
      : t.allAgents;
    rows.push({ label: t.agents, value: agentsValue });
  }
  if (install.allowedTools !== undefined && install.allowedTools.length > 0) {
    rows.push({ label: t.allowedTools, value: install.allowedTools.join(', ') });
  }

  if (install.runtimeTier !== undefined) {
    let runtimeText = String(install.runtimeTier);
    if (install.runtimeTier === 1) runtimeText = t.runtimeContentOnly;
    else if (install.runtimeTier === 2) runtimeText = t.runtimeSandboxedScript;
    else if (install.runtimeTier === 3) runtimeText = t.runtimeNativeCode;
    rows.push({ label: t.runtime, value: runtimeText });
  }

  const includes: string[] = [];
  if (install.counts !== undefined) {
    const countKeys = Object.keys(install.counts).sort();
    for (let i = 0; i < countKeys.length; i++) {
      const k = countKeys[i];
      const countVal = install.counts[k];
      if (countVal > 0) {
        includes.push(`${extensionTokenLabel(k, language)} × ${countVal}`);
      }
    }
  }
  if (install.hasScript === true) includes.push(t.script);
  if (install.hasHooks === true) includes.push(t.hooks);
  if (includes.length > 0) {
    rows.push({ label: t.includes, value: includes.join(', ') });
  }

  if (install.servers !== undefined) {
    for (let i = 0; i < install.servers.length; i++) {
      const srv = install.servers[i];
      rows.push({ label: `MCP · ${srv.name}`, value: srv.runs });
    }
  }

  if (install.permissions !== undefined && install.permissions.length > 0) {
    const permParts: string[] = [];
    for (let i = 0; i < install.permissions.length; i++) {
      const p = install.permissions[i];
      if (p.risk === 'normal') {
        permParts.push(p.permission);
      } else {
        permParts.push(`${p.permission} (${extensionTokenLabel(p.risk, language)})`);
      }
    }
    rows.push({ label: t.permissions, value: permParts.join(', ') });
  }

  if (install.runtimeTier === 3 || (install.servers !== undefined && install.servers.length > 0)) {
    rows.push({ label: t.runtime, value: t.runsWithYourPermissions });
  }

  return rows;
}

export const EXTENSION_DOCK_PREVIEW_LIMIT: number = 4;

/** Orders install preview rows for the compact dock with MCP commands, permissions, and host-privilege notice first. */
export function extensionChangeDockPreviewRows(entry: ExtensionChangeEntry, language: string): ExtensionPreviewRow[] {
  const rows = extensionChangePreviewRows(entry, language);
  if (entry.install === undefined) return rows;
  const t = copyFor(language);
  const mcpRows: ExtensionPreviewRow[] = [];
  const permRows: ExtensionPreviewRow[] = [];
  const privilegeRows: ExtensionPreviewRow[] = [];
  const allowedRows: ExtensionPreviewRow[] = [];
  const restRows: ExtensionPreviewRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.label.startsWith('MCP · ')) mcpRows.push(r);
    else if (r.label === t.permissions) permRows.push(r);
    else if (r.value === t.runsWithYourPermissions) privilegeRows.push(r);
    else if (r.label === t.allowedTools) allowedRows.push(r);
    else restRows.push(r);
  }
  return mcpRows.concat(permRows, privilegeRows, allowedRows, restRows);
}

/** Whether the compact extension dock hides extra rows or long text until expanded. */
export function extensionDockHasHidden(rows: ExtensionPreviewRow[], expanded: boolean): boolean {
  if (expanded) return false;
  if (rows.length > EXTENSION_DOCK_PREVIEW_LIMIT) return true;
  let combined = '';
  for (let i = 0; i < rows.length; i++) {
    if (i > 0) combined += '\n';
    combined += `${rows[i].label}: ${rows[i].value}`;
  }
  return previewText(combined).cut;
}

export function extensionChangeSummary(entry: ExtensionChangeEntry, language: string): string {
  const install = entry.install;
  if (install !== undefined) {
    const parts: string[] = [install.title];
    if (install.version !== undefined && install.version.length > 0) {
      parts.push(install.version);
    }
    if (install.sourceLabel.length > 0) {
      parts.push(install.sourceLabel);
    }
    return parts.join(' · ');
  }
  const lines: string[] = [];
  for (let i = 0; i < entry.items.length; i++) {
    const item = entry.items[i];
    lines.push(`${item.title} · ${formatSwitchChange(item.field, item.from, item.to, language)}`);
  }
  return lines.join('\n');
}

export function extensionChangeHeadline(entry: ExtensionChangeEntry, language: string): string {
  const heading = extensionChangeHeading(entry, language);
  if (entry.install !== undefined && entry.install.title.length > 0) {
    return `${heading} · ${entry.install.title}`;
  }
  if (entry.items.length === 1 && entry.items[0].title.length > 0) {
    return `${heading} · ${entry.items[0].title}`;
  }
  return heading;
}

export function extensionChangeStatusLabel(
  state: ExtensionChangeCardState,
  language: string,
): string {
  const t = copyFor(language);
  switch (state.kind) {
    case 'approved_pending': return t.approved;
    case 'installed': return t.installed;
    case 'applied': return t.applied;
    case 'needs_setup': return t.needsSetup;
    case 'undone': return t.undone;
    case 'stale': return t.changedAgain;
    case 'declined': return t.declined;
    case 'expired': return t.expired;
    case 'ended': return t.withdrawn;
    case 'failed_outcome': return t.failed;
    case 'already_answered': return t.alreadyAnsweredElsewhere;
    case 'other_outcome':
      return state.rawOutcomeKind !== undefined && state.rawOutcomeKind.length > 0
        ? state.rawOutcomeKind
        : t.settledFallback;
    default: return '';
  }
}

export function extensionChangeSettledLineText(
  entry: ExtensionChangeEntry,
  state: ExtensionChangeCardState,
  language: string,
): string {
  const label = extensionChangeStatusLabel(state, language);
  const detail = state.outcomeMessage !== undefined && state.outcomeMessage.length > 0
    ? state.outcomeMessage
    : extensionChangeSummary(entry, language);
  if (label.length === 0) return detail;
  if (detail.length === 0) return label;
  return `${label} · ${detail}`;
}
