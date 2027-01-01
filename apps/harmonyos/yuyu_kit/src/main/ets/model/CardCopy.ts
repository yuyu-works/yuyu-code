// Bilingual (English / Simplified Chinese) copy and pure formatting helpers
// for approval card completeness across HarmonyOS surfaces.

import type {
  BotAvatar,
  BotChangeCardFields,
  BotChangeEntry,
  BotHostTarget,
  BotToolItem,
  BotToolKind,
} from './BotModels';
import { normalizeBotProjectPath } from './BotModels';
import { botTargetAccessReceipt, managedSshServerEndpoint, maxBotGrantLevel, minBotGrantLevel } from './BotModelsV2';
import type { BotLimits } from './BotLimits';
import type {
  BotGrant,
  BotGrantLevel,
  BotHandoffAsk,
  BotReplyFileProblem,
  BotTargetAccessEntry,
  BotTargetAccessOutcome,
  BotTargetAccessProjectItem,
  ChannelFileKind,
  ManagedSshServer,
} from './BotModelsV2';
import { formatEffortChoiceLabel, formatModelChoiceLabel } from './AgentProviderModels';
import type { HostSummary, Project } from './DomainModels';
import { visibleInlineText } from './PermissionTarget';
import { displayYuyuMcpToolName, displayYuyuServerName } from '../yuyu/YuyuBrand';
import type { ProjectMcpAnswer } from './ThreadRequestModels';

export const REPLY_FILES_FOLD_LIMIT: number = 4;
export const BOT_TOOLS_FOLD_LIMIT: number = 6;

export interface ApprovalCardCopy {
  workEditContentMissing: string;
  workEditContentMissingInSession: string;
  botChangeUnlistedWarning: string;
  botChangeBefore: string;
  botChangeNow: string;
  botChangeRoleLabel: string;
  botChangeToolsLabel: string;
  botChangeInstalledLabel: string;
  botChangeInstalledOn: string;
  botChangeInstalledOff: string;
  botChangeToolUninstallNote: string;
  botChangeNameLabel: string;
  botChangeHandleLabel: string;
  botChangeAboutLabel: string;
  botChangeAvatarLabel: string;
  botChangeAgentModelLabel: string;
  botChangeLimitsLabel: string;
  botChangeShowWorkLabel: string;
  botChangeOn: string;
  botChangeOff: string;
  botChangeNone: string;
  botChangeUnlimited: string;
  botChangeSkillKind: string;
  botChangeMcpKind: string;
  folderTrustAction: string;
  folderTrustSkip: string;
  folderTrustAllowed: string;
  folderTrustSkipped: string;
  folderTrustTimedOut: string;
  replyFileImage: string;
  replyFileOther: string;
  replyProblemUnsupported: string;
  replyProblemMissing: string;
  replyProblemChanged: string;
}

const EN_COPY: ApprovalCardCopy = {
  workEditContentMissing: 'The computer did not send the edit details. Open the session to review.',
  workEditContentMissingInSession: 'Edit details are not shown.',
  botChangeUnlistedWarning: 'This phone doesn\'t recognize some details. Review them on your computer.',
  botChangeBefore: 'Before',
  botChangeNow: 'Now',
  botChangeRoleLabel: 'Role instructions',
  botChangeToolsLabel: 'Skills & MCP',
  botChangeInstalledLabel: 'Installed on computer',
  botChangeInstalledOn: 'Used too',
  botChangeInstalledOff: 'Not used',
  botChangeToolUninstallNote: 'Will be uninstalled from this computer',
  botChangeNameLabel: 'Name',
  botChangeHandleLabel: 'Handle',
  botChangeAboutLabel: 'About',
  botChangeAvatarLabel: 'Avatar',
  botChangeAgentModelLabel: 'Agent & model',
  botChangeLimitsLabel: 'Limits',
  botChangeShowWorkLabel: 'Show in Projects',
  botChangeOn: 'On',
  botChangeOff: 'Off',
  botChangeNone: 'None',
  botChangeUnlimited: 'Unlimited',
  botChangeSkillKind: 'Skill',
  botChangeMcpKind: 'MCP',
  folderTrustAction: 'Trust',
  folderTrustSkip: 'Skip',
  folderTrustAllowed: 'Folder trusted',
  folderTrustSkipped: 'Folder not trusted',
  folderTrustTimedOut: 'Not answered, folder not trusted',
  replyFileImage: 'Image',
  replyFileOther: 'File',
  replyProblemUnsupported: 'This channel cannot send files yet',
  replyProblemMissing: 'Not found, will not be sent',
  replyProblemChanged: 'Changed since, will not be sent',
};

const ZH_COPY: ApprovalCardCopy = {
  workEditContentMissing: '电脑没有把改动内容发过来，打开会话看。',
  workEditContentMissingInSession: '看不到改动内容。',
  botChangeUnlistedWarning: '还有这台手机看不懂的内容，请到电脑上看',
  botChangeBefore: '原来',
  botChangeNow: '现在',
  botChangeRoleLabel: '角色说明',
  botChangeToolsLabel: '技能和 MCP',
  botChangeInstalledLabel: '电脑里已装的',
  botChangeInstalledOn: '也用',
  botChangeInstalledOff: '不用',
  botChangeToolUninstallNote: '会从电脑上卸载',
  botChangeNameLabel: '名称',
  botChangeHandleLabel: '代号',
  botChangeAboutLabel: '简介',
  botChangeAvatarLabel: '头像',
  botChangeAgentModelLabel: '智能体与模型',
  botChangeLimitsLabel: '限额',
  botChangeShowWorkLabel: '在项目中显示',
  botChangeOn: '开启',
  botChangeOff: '关闭',
  botChangeNone: '无',
  botChangeUnlimited: '不限',
  botChangeSkillKind: '技能',
  botChangeMcpKind: 'MCP',
  folderTrustAction: '信任',
  folderTrustSkip: '跳过',
  folderTrustAllowed: '已信任文件夹',
  folderTrustSkipped: '未信任文件夹',
  folderTrustTimedOut: '未回答，文件夹未受信任',
  replyFileImage: '图片',
  replyFileOther: '文件',
  replyProblemUnsupported: '这个渠道还不能发文件',
  replyProblemMissing: '找不到了，不会发出',
  replyProblemChanged: '改过了，不会发出',
};

function isZhLang(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

export function approvalCardCopy(language: string): ApprovalCardCopy {
  return isZhLang(language) ? ZH_COPY : EN_COPY;
}

export function formatCardBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B';
  if (size < 1024) return `${Math.round(size)} B`;
  const kb = size / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
}

export function replyFilesHeaderText(count: number, language: string): string {
  if (isZhLang(language)) return `附带 ${count} 个文件`;
  return count === 1 ? '1 attached file' : `${count} attached files`;
}

export function replyFileKindLabel(kind: ChannelFileKind, language: string): string {
  const c = approvalCardCopy(language);
  return kind === 'image' ? c.replyFileImage : c.replyFileOther;
}

export function replyFileProblemText(problem: BotReplyFileProblem, language: string): string {
  const c = approvalCardCopy(language);
  if (problem === 'unsupported') return c.replyProblemUnsupported;
  if (problem === 'missing') return c.replyProblemMissing;
  return c.replyProblemChanged;
}

export function folderTrustTitleText(agentName: string, language: string): string {
  const name = agentName.trim().length > 0 ? agentName.trim() : (isZhLang(language) ? '智能体' : 'Agent');
  return isZhLang(language)
    ? `让 ${name} 信任这个文件夹？`
    : `Trust this folder for ${name}?`;
}

export function folderTrustBodyText(agentName: string, language: string): string {
  const name = agentName.trim().length > 0 ? agentName.trim() : (isZhLang(language) ? '智能体' : 'Agent');
  return isZhLang(language)
    ? `信任后，${name} 不再每条命令都问，还会加载这个文件夹里的设置、Hook 和服务器。`
    : `Once trusted, ${name} will stop asking before every command and will load this folder’s settings, hooks, and servers.`;
}

export function folderTrustSettledText(decision: ProjectMcpAnswer | undefined, language: string): string {
  const c = approvalCardCopy(language);
  if (decision === 'use' || decision === 'all') return c.folderTrustAllowed;
  if (decision === 'timeout') return c.folderTrustTimedOut;
  return c.folderTrustSkipped;
}

export function handoffTargetDisplay(handoff: BotHandoffAsk): string {
  const handle = handoff.handle.trim();
  const name = handoff.name.trim();
  if (name.length > 0 && handle.length > 0) return `${name} (@${handle})`;
  if (handle.length > 0) return `@${handle}`;
  return name;
}

export function handoffTitleText(handoff: BotHandoffAsk, language: string): string {
  const who = visibleInlineText(handoffTargetDisplay(handoff));
  return isZhLang(language)
    ? `要把这项工作转交给 ${who} 吗？`
    : `Hand this work to ${who}?`;
}

export function handoffSettledText(
  handoff: BotHandoffAsk,
  outcome: BotTargetAccessOutcome | undefined,
  language: string,
): string {
  const who = handoffTargetDisplay(handoff);
  const zh = isZhLang(language);
  if (outcome === undefined) return '';
  if (outcome.kind === 'allowed') {
    return zh ? `已同意转交给 ${who}` : `Allowed handing to ${who}`;
  }
  if (outcome.kind === 'declined') {
    return zh ? `已拒绝转交给 ${who}` : `Declined handing to ${who}`;
  }
  if (outcome.kind === 'expired') {
    return zh ? `没等到回答，未转交给 ${who}` : `No answer in time, not handed to ${who}`;
  }
  return zh ? `未转交给 ${who}` : `Not handed to ${who}`;
}

export interface BotProjectGrantPreview {
  text: string;
  level: BotGrantLevel;
  higher: boolean;
  register: boolean;
}

export function botProjectGrantPreview(
  entry: BotTargetAccessEntry | undefined, choice: BotGrantLevel, language: string,
): BotProjectGrantPreview | undefined {
  if (!entry || entry.handoff || entry.unregisterProjectOnly || entry.unknownLevel || entry.outcome ||
    !entry.requestedProjectPath) return undefined;
  const register = entry.requestedFolder === true || entry.registerProjectOnly === true;
  const folder = entry.existingFolderGrantLevel;
  const computer = entry.existingComputerGrantLevel;
  if (register ? (!entry.grantsChecked || entry.hostId !== null) : (!folder && !computer)) return undefined;
  const selected = minBotGrantLevel(choice, entry.level ?? 'read');
  const path = maxBotGrantLevel(selected, folder ?? selected);
  const level = maxBotGrantLevel(path, computer ?? path);
  const zh = isZhLang(language);
  const label = botGrantLevelReceiptName(level, language);
  const source = computer === level ? (zh ? '沿用整机授权' : 'existing computer grant')
    : folder === level ? (zh ? '沿用已有路径授权' : 'existing path grant') : (zh ? '按所选档位' : 'selected level');
  const text = zh ? `项目生效权限：${label}（${source}）` : `Project access: ${label} (${source})`;
  return { text, level, higher: level !== selected, register };
}

export function botTargetAccessAllowedUnknownText(target: string, language: string): string {
  return isZhLang(language) ? `已允许：${target}` : `Allowed: ${target}`;
}

function botTargetPathLeaf(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter((part: string): boolean => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : filePath;
}

function botGrantLevelReceiptName(level: BotGrantLevel, language: string): string {
  const zh = isZhLang(language);
  switch (level) {
    case 'read': return zh ? '只读' : 'Read only';
    case 'write': return zh ? '读写文件' : 'Read-write files';
    case 'commands': return zh ? '读写 + 命令' : 'Read-write + commands';
    case 'full': return zh ? '完全访问' : 'Full access';
  }
}

function botTargetAccessReceiptTargetName(
  entry: BotTargetAccessEntry,
  outcome: BotTargetAccessOutcome,
  language: string,
): string {
  const zh = isZhLang(language);
  let raw: string;
  if (outcome.projectMode === 'all_projects') {
    const host = entry.hostName.trim();
    const whole = zh ? '整台电脑' : 'the whole computer';
    raw = host.length > 0 ? `${host} · ${whole}` : whole;
  } else if (outcome.projectPaths !== undefined && outcome.projectPaths.length > 0) {
    const requestedKey = entry.requestedProjectPath !== undefined
      ? normalizeBotProjectPath(entry.requestedProjectPath, entry.platform)
      : undefined;
    const names: string[] = outcome.projectPaths.map((p: string): string => {
      const key = normalizeBotProjectPath(p, entry.platform);
      const matched = entry.availableProjects.find(
        (proj: BotTargetAccessProjectItem): boolean =>
          normalizeBotProjectPath(proj.path, entry.platform) === key,
      );
      if (matched !== undefined && matched.name.trim().length > 0) return matched.name.trim();
      if (entry.requestedProjectName !== undefined && entry.requestedProjectName.trim().length > 0 &&
        (entry.requestedProjectPath === p || requestedKey === key)) {
        return entry.requestedProjectName.trim();
      }
      return botTargetPathLeaf(p);
    });
    raw = names.join(', ');
  } else if (entry.requestedProjectName !== undefined && entry.requestedProjectName.trim().length > 0) {
    raw = entry.requestedProjectName.trim();
  } else if (entry.requestedProjectPath !== undefined && entry.requestedProjectPath.trim().length > 0) {
    raw = botTargetPathLeaf(entry.requestedProjectPath);
  } else {
    raw = entry.hostName;
  }
  return visibleInlineText(raw);
}

/** Exact desktop wording when `registrationIncomplete === true` on an allowed `bot_target_access` outcome. */
export function botTargetAccessRegistrationReceiptText(
  entry: BotTargetAccessEntry,
  outcome: BotTargetAccessOutcome,
  language: string,
): string | undefined {
  if (outcome.kind !== 'allowed' || outcome.registrationIncomplete !== true) return undefined;
  const zh = isZhLang(language);
  const name = botTargetAccessReceiptTargetName(entry, outcome, language);
  const status = outcome.registrationStatus;
  if (status !== undefined) {
    if (status.archived === true) {
      return zh
        ? `“${name}”已归档。如需在侧边栏显示，请到设置的“已归档项目”中恢复。`
        : `“${name}” is archived. To show it in the sidebar, restore it from Archived projects in Settings.`;
    }
    if (status.availableLevel !== null) {
      const level = botGrantLevelReceiptName(status.availableLevel, language);
      return zh
        ? `未能确认项目已添加。Bot 仍可访问“${name}”（${level}），请重试添加项目。`
        : `Couldn’t confirm project registration. The Bot can still access ${name} (${level}). Try adding the project again.`;
    }
    return zh
      ? `未能确认项目已添加。Bot 暂时无法访问“${name}”，请重试添加项目。`
      : `Couldn’t confirm project registration. The Bot can’t access ${name} yet. Try adding the project again.`;
  }
  const receipt = botTargetAccessReceipt(entry, outcome);
  const level = receipt.level !== undefined
    ? botGrantLevelReceiptName(receipt.level, language)
    : (zh ? '档位未知，请到那台电脑上看' : 'Access level unknown. Check on that computer.');
  return zh
    ? `已保存“${name}”的授权记录（${level}）。暂时无法确认项目是否已添加、Bot 能否访问文件夹。`
    : `The grant for ${name} (${level}) was saved. Project registration and current folder access are unconfirmed.`;
}

export function botOutsideUncappedModeFooter(language: string): string {
  return isZhLang(language)
    ? '作用于 Bot 在其空间内的当前对话；派发到项目的工作会话仍受「设置 › 授权」约束。'
    : 'Applies to this Bot’s chat in its own space; work sessions dispatched to projects stay within Settings › Access.';
}

export function botToolTitle(item: BotToolItem): string {
  const title = item.title?.trim() ?? '';
  return title.length > 0 ? title : item.name;
}

export function botToolKindLabel(kind: BotToolKind, language: string): string {
  const c = approvalCardCopy(language);
  return kind === 'skill' ? c.botChangeSkillKind : c.botChangeMcpKind;
}

export interface BotChangeDiffRow {
  key: string;
  label: string;
  before: string;
  after: string;
}

export interface BotChangeToolLine {
  key: string;
  kind: 'added' | 'removed' | 'create';
  toolKind: BotToolKind;
  title: string;
  note: string;
}

export interface BotChangeGrantLine {
  key: string;
  kind: 'added' | 'removed' | 'changed' | 'create';
  label: string;
  /** Unbranded grant label for list keys (server / tool for MCP, resolved name for other grants). */
  rawLabel?: string;
  beforeLevel: string;
  afterLevel: string;
  grant: BotGrant;
  grantIndex: number;
}

export interface BotChangeSummary {
  mode: 'create' | 'update' | 'delete';
  rows: BotChangeDiffRow[];
  toolLines: BotChangeToolLine[];
  grantLines: BotChangeGrantLine[];
  roleChanged: boolean;
  roleBefore: string;
  roleAfter: string;
  unlistedDiff: boolean;
}

function botAgentSummary(
  fields: BotChangeCardFields,
  resolveAgent: (id: string) => string,
  resolveModel?: (agentId: string, model: string | undefined) => string | null,
  resolveEffort?: (agentId: string, model: string | undefined, effort: string | undefined) => string | null,
): string {
  const parts: string[] = [];
  const agent = resolveAgent(fields.agentId).trim();
  if (agent.length > 0) parts.push(agent);
  const model = (resolveModel !== undefined
    ? resolveModel(fields.agentId, fields.model)
    : formatModelChoiceLabel(fields.agentId, fields.model, [], [])) ?? '';
  if (model.length > 0) parts.push(model);
  const effort = (resolveEffort !== undefined
    ? resolveEffort(fields.agentId, fields.model, fields.effort)
    : formatEffortChoiceLabel(fields.agentId, fields.model, fields.effort, [], [])) ?? '';
  if (effort.length > 0) parts.push(effort);
  return parts.join(' · ');
}

export function botLimitsSummaryText(limits: BotLimits, language: string): string {
  const zh = isZhLang(language);
  const parts: string[] = [];
  if (limits.maxConcurrent !== null) {
    parts.push(zh ? `同时 ${limits.maxConcurrent}` : `${limits.maxConcurrent} at once`);
  }
  if (limits.maxDaily !== null) {
    parts.push(zh ? `每天 ${limits.maxDaily}` : `${limits.maxDaily} a day`);
  }
  if (limits.timeLimitMinutes !== null) {
    parts.push(zh ? `时长 ${limits.timeLimitMinutes} 分钟` : `${limits.timeLimitMinutes} min each`);
  }
  if (limits.maxUnattendedRounds !== null) {
    parts.push(zh ? `无人值守 ${limits.maxUnattendedRounds} 轮` : `${limits.maxUnattendedRounds} unattended rounds`);
  }
  if (limits.inactivityLimitMinutes !== undefined && limits.inactivityLimitMinutes !== null) {
    parts.push(zh
      ? `无操作 ${limits.inactivityLimitMinutes} 分钟停止`
      : `Stop after ${limits.inactivityLimitMinutes} min idle`);
  }
  return parts.length > 0 ? parts.join(' · ') : approvalCardCopy(language).botChangeUnlimited;
}

function avatarKeyOf(avatar: BotAvatar): string {
  const packKey = avatar.pack !== undefined ? `${avatar.pack.packId}:${avatar.pack.avatarId}:${avatar.pack.mode}` : '';
  return `${avatar.kind}:${avatar.preset ?? ''}:${avatar.palette ?? ''}:${avatar.set ?? ''}:${avatar.outfit ?? ''}:${avatar.text ?? ''}:${avatar.file ?? ''}:${packKey}`;
}

function avatarLabelOf(avatar: BotAvatar): string {
  if (avatar.kind === 'image') return avatar.file ?? 'image';
  if (avatar.kind === 'pack') return avatar.pack?.avatarId ?? avatar.file ?? 'pack';
  if (avatar.kind === 'monogram') return avatar.text ?? 'monogram';
  const preset = avatar.preset ?? 'avatar';
  const palette = avatar.palette ?? '';
  return palette.length > 0 ? `${preset} (${palette})` : preset;
}

function grantIdentityKey(g: BotGrant): string {
  if (g.kind === 'computer') return `computer:${g.hostId ?? 'local'}`;
  if (g.kind === 'project' || g.kind === 'folder') return `${g.kind}:${g.hostId ?? 'local'}:${g.path}`;
  if (g.kind === 'ssh') return `ssh:${g.serverId}`;
  return `mcp_tool:${g.server}:${g.tool}`;
}

export function isKnownBotGrantLevel(g: BotGrant): boolean {
  if (g.kind === 'mcp_tool') return true;
  if (g.kind === 'ssh') return g.level === 'read' || g.level === 'exec';
  return g.level === 'read' || g.level === 'write' || g.level === 'commands' || g.level === 'full';
}

const KNOWN_GRANT_KEYS_PATH: string[] = ['kind', 'hostId', 'hostName', 'path', 'name', 'level'];
const KNOWN_GRANT_KEYS_COMPUTER: string[] = ['kind', 'hostId', 'hostName', 'level'];
const KNOWN_GRANT_KEYS_SSH: string[] = ['kind', 'serverId', 'name', 'level'];
const KNOWN_GRANT_KEYS_MCP: string[] = ['kind', 'server', 'tool', 'grantedAt'];

export function hasUnknownBotGrantKeys(kind: string, keys: string[]): boolean {
  let known: string[];
  switch (kind) {
    case 'folder':
    case 'project': known = KNOWN_GRANT_KEYS_PATH; break;
    case 'computer': known = KNOWN_GRANT_KEYS_COMPUTER; break;
    case 'ssh': known = KNOWN_GRANT_KEYS_SSH; break;
    case 'mcp_tool': known = KNOWN_GRANT_KEYS_MCP; break;
    default: return true;
  }
  return keys.some((key: string): boolean => !known.includes(key));
}

function hasUnrecognizedGrants(grants: BotGrant[] | undefined): boolean {
  if (grants === undefined) return false;
  for (let i = 0; i < grants.length; i++) {
    const grant = grants[i];
    if (!isKnownBotGrantLevel(grant) || hasUnknownBotGrantKeys(grant.kind, Object.keys(grant))) return true;
  }
  return false;
}

function grantLevelSummary(g: BotGrant, language: string): string {
  const zh = isZhLang(language);
  if (g.kind === 'mcp_tool') return zh ? '始终允许' : 'Always allowed';
  if (g.kind === 'ssh') {
    if (g.level === 'exec') return zh ? '执行命令' : 'Run commands';
    if (g.level === 'read') return zh ? '只读' : 'Read-only';
    return zh ? '未知权限' : 'Unknown level';
  }
  if (g.level === 'full') return zh ? '完全访问' : 'Full access';
  if (g.level === 'commands') return zh ? '执行命令' : 'Run commands';
  if (g.level === 'write') return zh ? '编辑文件' : 'Edit files';
  if (g.level === 'read') return zh ? '只读' : 'Read-only';
  return zh ? '未知权限' : 'Unknown level';
}

function toolIdentityKey(item: BotToolItem): string {
  return `${item.kind}:${item.id}`;
}

function rawGrantLineLabel(g: BotGrant, displayLabel: string): string {
  if (g.kind === 'mcp_tool') {
    const server = visibleInlineText(g.server.trim());
    const tool = visibleInlineText(g.tool.trim());
    return server.length > 0 ? `${server} / ${tool}` : tool;
  }
  return displayLabel;
}

/** List key for a Bot change grant row using raw grant text and UI language (never branded display text). */
export function botChangeGrantLineKey(line: BotChangeGrantLine, language: string, prefix: string = ''): string {
  const raw = line.rawLabel ?? rawGrantLineLabel(line.grant, line.label);
  return `${prefix}${JSON.stringify([line.key, raw, language])}`;
}

export function analyzeBotChange(
  entry: BotChangeEntry,
  language: string,
  resolveAgent: (agentId: string) => string,
  resolveGrant: (grant: BotGrant) => string,
  resolveModel?: (agentId: string, model: string | undefined) => string | null,
  resolveEffort?: (agentId: string, model: string | undefined, effort: string | undefined) => string | null,
): BotChangeSummary {
  const c = approvalCardCopy(language);
  const rows: BotChangeDiffRow[] = [];
  const toolLines: BotChangeToolLine[] = [];
  const grantLines: BotChangeGrantLine[] = [];

  if (entry.action === 'delete') {
    const delGrants = entry.bot.grants ?? [];
    for (let i = 0; i < delGrants.length; i++) {
      const g = delGrants[i];
      grantLines.push({
        key: `del-${i}-${grantIdentityKey(g)}`,
        kind: 'create',
        label: resolveGrant(g),
        rawLabel: rawGrantLineLabel(g, resolveGrant(g)),
        beforeLevel: '',
        afterLevel: grantLevelSummary(g, language),
        grant: g,
        grantIndex: i,
      });
    }
    return {
      mode: 'delete',
      rows,
      toolLines,
      grantLines,
      roleChanged: false,
      roleBefore: '',
      roleAfter: '',
      unlistedDiff: false,
    };
  }

  const bot = entry.bot;
  const before = entry.before;

  if (entry.action === 'create' || before === undefined) {
    rows.push({
      key: 'agent',
      label: c.botChangeAgentModelLabel,
      before: '',
      after: botAgentSummary(bot, resolveAgent, resolveModel, resolveEffort),
    });
    if (bot.description.length > 0) {
      rows.push({ key: 'description', label: c.botChangeAboutLabel, before: '', after: bot.description });
    }
    rows.push({
      key: 'limits',
      label: c.botChangeLimitsLabel,
      before: '',
      after: botLimitsSummaryText(bot.limits, language),
    });
    if (bot.showWorkInProjects !== undefined) {
      rows.push({
        key: 'showWorkInProjects',
        label: c.botChangeShowWorkLabel,
        before: '',
        after: bot.showWorkInProjects ? c.botChangeOn : c.botChangeOff,
      });
    }
    if (bot.installedTools === false) {
      rows.push({
        key: 'installedTools',
        label: c.botChangeInstalledLabel,
        before: '',
        after: c.botChangeInstalledOff,
      });
    }
    const grants = bot.grants ?? [];
    for (let i = 0; i < grants.length; i++) {
      const g = grants[i];
      grantLines.push({
        key: `cr-${i}-${grantIdentityKey(g)}`,
        kind: 'create',
        label: resolveGrant(g),
        rawLabel: rawGrantLineLabel(g, resolveGrant(g)),
        beforeLevel: '',
        afterLevel: grantLevelSummary(g, language),
        grant: g,
        grantIndex: i,
      });
    }
    const ownTools = bot.ownTools ?? [];
    for (let i = 0; i < ownTools.length; i++) {
      const item = ownTools[i];
      toolLines.push({
        key: `cr-${i}-${toolIdentityKey(item)}`,
        kind: 'create',
        toolKind: item.kind,
        title: botToolTitle(item),
        note: '',
      });
    }
    const roleAfter = bot.roleMarkdown ?? '';
    const legacyOnlyOnCreate = bot.grants === undefined && (
      (Array.isArray(bot.targets) && bot.targets.length > 0) ||
      (bot.authorizedHosts !== undefined && bot.authorizedHosts.length > 0) ||
      (bot.targetMode !== undefined && bot.targetMode.length > 0) ||
      (bot.unassignedTargetPolicy !== undefined && bot.unassignedTargetPolicy.length > 0)
    );
    return {
      mode: entry.action === 'create' ? 'create' : 'update',
      rows,
      toolLines,
      grantLines,
      roleChanged: roleAfter.length > 0,
      roleBefore: '',
      roleAfter,
      unlistedDiff: entry.hasUnlistedChanges === true || legacyOnlyOnCreate || hasUnrecognizedGrants(bot.grants),
    };
  }

  // Update / role_edit with `before`: list only changed fields with before -> after.
  if (before.name !== bot.name) {
    rows.push({ key: 'name', label: c.botChangeNameLabel, before: before.name || c.botChangeNone, after: bot.name || c.botChangeNone });
  }
  if (before.handle !== bot.handle) {
    rows.push({ key: 'handle', label: c.botChangeHandleLabel, before: `@${before.handle}`, after: `@${bot.handle}` });
  }
  if (before.description !== bot.description) {
    rows.push({
      key: 'description',
      label: c.botChangeAboutLabel,
      before: before.description.length > 0 ? before.description : c.botChangeNone,
      after: bot.description.length > 0 ? bot.description : c.botChangeNone,
    });
  }
  if (avatarKeyOf(before.avatar) !== avatarKeyOf(bot.avatar)) {
    rows.push({
      key: 'avatar',
      label: c.botChangeAvatarLabel,
      before: avatarLabelOf(before.avatar),
      after: avatarLabelOf(bot.avatar),
    });
  }
  const beforeAgent = botAgentSummary(before, resolveAgent, resolveModel, resolveEffort);
  const afterAgent = botAgentSummary(bot, resolveAgent, resolveModel, resolveEffort);
  if (before.agentId !== bot.agentId || (before.model ?? '') !== (bot.model ?? '') || (before.effort ?? '') !== (bot.effort ?? '')) {
    rows.push({ key: 'agent', label: c.botChangeAgentModelLabel, before: beforeAgent, after: afterAgent });
  }
  const beforeLimits = botLimitsSummaryText(before.limits, language);
  const afterLimits = botLimitsSummaryText(bot.limits, language);
  if (beforeLimits !== afterLimits) {
    rows.push({ key: 'limits', label: c.botChangeLimitsLabel, before: beforeLimits, after: afterLimits });
  }
  if ((before.showWorkInProjects !== undefined || bot.showWorkInProjects !== undefined) &&
    Boolean(before.showWorkInProjects) !== Boolean(bot.showWorkInProjects)) {
    rows.push({
      key: 'showWorkInProjects',
      label: c.botChangeShowWorkLabel,
      before: before.showWorkInProjects === true ? c.botChangeOn : c.botChangeOff,
      after: bot.showWorkInProjects === true ? c.botChangeOn : c.botChangeOff,
    });
  }
  const beforeInstalled = before.installedTools !== false;
  const afterInstalled = bot.installedTools !== false;
  if (beforeInstalled !== afterInstalled) {
    rows.push({
      key: 'installedTools',
      label: c.botChangeInstalledLabel,
      before: beforeInstalled ? c.botChangeInstalledOn : c.botChangeInstalledOff,
      after: afterInstalled ? c.botChangeInstalledOn : c.botChangeInstalledOff,
    });
  }

  // Grants diff
  const beforeGrants = before.grants ?? [];
  const afterGrants = bot.grants ?? [];
  const beforeGrantMap = new Map<string, BotGrant>();
  for (let i = 0; i < beforeGrants.length; i++) {
    beforeGrantMap.set(grantIdentityKey(beforeGrants[i]), beforeGrants[i]);
  }
  const afterGrantKeys = new Set<string>();
  for (let i = 0; i < afterGrants.length; i++) {
    const g = afterGrants[i];
    const key = grantIdentityKey(g);
    afterGrantKeys.add(key);
    const prev = beforeGrantMap.get(key);
    if (prev === undefined) {
      grantLines.push({
        key: `add-${i}-${key}`,
        kind: 'added',
        label: resolveGrant(g),
        rawLabel: rawGrantLineLabel(g, resolveGrant(g)),
        beforeLevel: '',
        afterLevel: grantLevelSummary(g, language),
        grant: g,
        grantIndex: i,
      });
    } else if (grantLevelSummary(prev, language) !== grantLevelSummary(g, language)) {
      grantLines.push({
        key: `chg-${i}-${key}`,
        kind: 'changed',
        label: resolveGrant(g),
        rawLabel: rawGrantLineLabel(g, resolveGrant(g)),
        beforeLevel: grantLevelSummary(prev, language),
        afterLevel: grantLevelSummary(g, language),
        grant: g,
        grantIndex: i,
      });
    }
  }
  for (let i = 0; i < beforeGrants.length; i++) {
    const g = beforeGrants[i];
    const key = grantIdentityKey(g);
    if (!afterGrantKeys.has(key)) {
      grantLines.push({
        key: `rem-${i}-${key}`,
        kind: 'removed',
        label: resolveGrant(g),
        rawLabel: rawGrantLineLabel(g, resolveGrant(g)),
        beforeLevel: grantLevelSummary(g, language),
        afterLevel: '',
        grant: g,
        grantIndex: -1,
      });
    }
  }

  // Skills & MCP diff
  const beforeTools = before.ownTools ?? [];
  const afterTools = bot.ownTools ?? [];
  const beforeToolKeys = new Set<string>();
  for (let i = 0; i < beforeTools.length; i++) beforeToolKeys.add(toolIdentityKey(beforeTools[i]));
  const afterToolKeys = new Set<string>();
  for (let i = 0; i < afterTools.length; i++) afterToolKeys.add(toolIdentityKey(afterTools[i]));
  for (let i = 0; i < afterTools.length; i++) {
    const item = afterTools[i];
    const key = toolIdentityKey(item);
    if (!beforeToolKeys.has(key)) {
      toolLines.push({
        key: `add-${i}-${key}`,
        kind: 'added',
        toolKind: item.kind,
        title: botToolTitle(item),
        note: '',
      });
    }
  }
  for (let i = 0; i < beforeTools.length; i++) {
    const item = beforeTools[i];
    const key = toolIdentityKey(item);
    if (!afterToolKeys.has(key)) {
      toolLines.push({
        key: `rem-${i}-${key}`,
        kind: 'removed',
        toolKind: item.kind,
        title: botToolTitle(item),
        note: c.botChangeToolUninstallNote,
      });
    }
  }

  const roleBefore = before.roleMarkdown ?? '';
  const roleAfter = bot.roleMarkdown ?? '';
  const roleChanged = roleBefore !== roleAfter;

  const bothHaveGrants = before.grants !== undefined && bot.grants !== undefined;
  const extraFieldChanged = !bothHaveGrants && (
    JSON.stringify(before.targets ?? []) !== JSON.stringify(bot.targets ?? []) ||
    JSON.stringify(before.scope) !== JSON.stringify(bot.scope) ||
    JSON.stringify(before.authorizedHosts ?? []) !== JSON.stringify(bot.authorizedHosts ?? []) ||
    (before.unassignedTargetPolicy ?? '') !== (bot.unassignedTargetPolicy ?? '') ||
    (before.targetMode ?? '') !== (bot.targetMode ?? '')
  );

  const noListedChanges = rows.length === 0 && toolLines.length === 0 && grantLines.length === 0 && !roleChanged;
  const unlistedDiff = entry.hasUnlistedChanges === true || extraFieldChanged || noListedChanges ||
    hasUnrecognizedGrants(bot.grants) || hasUnrecognizedGrants(before.grants);

  return {
    mode: 'update',
    rows,
    toolLines,
    grantLines,
    roleChanged,
    roleBefore,
    roleAfter,
    unlistedDiff,
  };
}

export interface BotGrantLabelStore {
  hostById(hostId: string): HostSummary | undefined;
  botTargetsByHost?: Record<string, BotHostTarget[]>;
  hostProjectsByHost?: Record<string, Project[]>;
  sshServersByHost?: Record<string, ManagedSshServer[]>;
}

function grantPathLastSegment(rawPath: string): string {
  const trimmed = rawPath.replace(/[\\/]+$/, '');
  if (trimmed.length === 0) return rawPath;
  const parts = trimmed.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? '';
  return last.length > 0 ? last : rawPath;
}

function thisComputerFallback(language: string): string {
  return isZhLang(language) ? '这台电脑' : 'This computer';
}

function resolveGrantHostName(
  store: BotGrantLabelStore,
  homeHostId: string,
  targetHostId: string | null,
  language: string,
): string {
  const rawId = targetHostId !== null ? targetHostId.trim() : '';
  const targets = store.botTargetsByHost !== undefined ? store.botTargetsByHost[homeHostId] : undefined;
  if (rawId.length === 0) {
    const trimmedHomeId = homeHostId.trim();
    const home = trimmedHomeId.length > 0 ? (store.hostById(trimmedHomeId)?.name ?? '').trim() : '';
    if (home.length > 0) return home;
    if (targets !== undefined) {
      for (let i = 0; i < targets.length; i++) {
        if (targets[i].isSelf && targets[i].name.trim().length > 0) {
          return targets[i].name.trim();
        }
      }
    }
    return thisComputerFallback(language);
  }
  const paired = (store.hostById(rawId)?.name ?? '').trim();
  if (paired.length > 0) return paired;
  if (targets !== undefined) {
    for (let i = 0; i < targets.length; i++) {
      if (targets[i].hostId === rawId && targets[i].name.trim().length > 0) {
        return targets[i].name.trim();
      }
    }
  }
  return rawId;
}

function resolveGrantProjectName(
  store: BotGrantLabelStore,
  homeHostId: string,
  targetHostId: string | null,
  path: string,
): string {
  const trimmedPath = path.trim();
  if (trimmedPath.length === 0) return '';
  const rawId = targetHostId !== null ? targetHostId.trim() : '';
  const effectiveHostId = rawId.length > 0 ? rawId : homeHostId;
  const hostProjects = store.hostProjectsByHost !== undefined ? store.hostProjectsByHost[effectiveHostId] : undefined;
  if (hostProjects !== undefined) {
    for (let i = 0; i < hostProjects.length; i++) {
      if (hostProjects[i].path === path && hostProjects[i].name.trim().length > 0) {
        return hostProjects[i].name.trim();
      }
    }
  }
  const targets = store.botTargetsByHost !== undefined ? store.botTargetsByHost[homeHostId] : undefined;
  if (targets !== undefined) {
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      const matchesHost = rawId.length === 0 ? t.isSelf : t.hostId === rawId;
      if (!matchesHost) continue;
      for (let j = 0; j < t.projects.length; j++) {
        if (t.projects[j].path === path && t.projects[j].name.trim().length > 0) {
          return t.projects[j].name.trim();
        }
      }
    }
  }
  return '';
}

function resolveGrantSshName(
  store: BotGrantLabelStore,
  homeHostId: string,
  serverId: string,
  language: string,
): string {
  const rawId = serverId.trim();
  if (rawId.length === 0) return '';
  const servers = store.sshServersByHost !== undefined ? store.sshServersByHost[homeHostId] : undefined;
  if (servers !== undefined) {
    for (let i = 0; i < servers.length; i++) {
      if (servers[i].id === rawId) {
        const server = servers[i];
        const name = server.name ?? '';
        if (name.trim().length > 0) {
          const endpoint = server.host.trim().length > 0 ? managedSshServerEndpoint(server) : rawId;
          return language === 'zh-CN' ? `${name}（${endpoint}）` : `${name} (${endpoint})`;
        }
        const alias = server.alias.trim();
        if (alias.length > 0) return alias;
        const host = servers[i].host.trim();
        if (host.length > 0) return host;
      }
    }
  }
  return rawId;
}

/**
 * Resolves a trustworthy display label for a Bot grant across BotChangeCard, RequestDock,
 * BotSettingsPage, and NewBotPage. Never trusts agent-supplied hostName or project/folder name:
 * computer names are looked up by hostId (falling back to the ID itself, never the home host);
 * empty hostId resolves to the home computer's real name (or localized "This computer").
 */
export function botGrantDisplayLabel(
  g: BotGrant,
  store: BotGrantLabelStore,
  homeHostId: string,
  language: string = 'en',
  wholeComputerLabel?: string,
): string {
  if (g.kind === 'mcp_tool') {
    const rawServer = g.server.trim();
    const server = visibleInlineText(displayYuyuServerName(rawServer, isZhLang(language)));
    const tool = visibleInlineText(displayYuyuMcpToolName(rawServer, g.tool.trim()));
    return server.length > 0 ? `${server} / ${tool}` : tool;
  }
  if (g.kind === 'ssh') return visibleInlineText(resolveGrantSshName(store, homeHostId, g.serverId, language));
  const host = visibleInlineText(resolveGrantHostName(store, homeHostId, g.hostId, language));
  if (g.kind === 'computer') {
    const suffix = visibleInlineText((wholeComputerLabel ?? '').trim());
    return suffix.length > 0 ? `${host} · ${suffix}` : host;
  }
  const rawPath = g.path.trim();
  const rawRegName = g.kind === 'project' ? resolveGrantProjectName(store, homeHostId, g.hostId, g.path) : '';
  const tail = grantPathLastSegment(rawPath);
  const showRegName = rawRegName.length > 0 && rawRegName !== tail;
  const path = visibleInlineText(rawPath);
  const regName = visibleInlineText(rawRegName);
  const target = path.length > 0
    ? (showRegName ? `${regName} · ${path}` : path)
    : regName;
  if (host.length > 0 && target.length > 0) return `${host} · ${target}`;
  return target.length > 0 ? target : host;
}

export function botChangeDefaultGrantLabel(
  g: BotGrant,
  resolvedHostName?: string,
  language: string = 'en',
): string {
  if (g.kind === 'mcp_tool') {
    const rawServer = g.server.trim();
    const server = visibleInlineText(displayYuyuServerName(rawServer, isZhLang(language)));
    const tool = visibleInlineText(displayYuyuMcpToolName(rawServer, g.tool.trim()));
    return server.length > 0 ? `${server} / ${tool}` : tool;
  }
  if (g.kind === 'ssh') {
    const resolved = (resolvedHostName ?? '').trim();
    return visibleInlineText(resolved.length > 0 ? resolved : g.serverId.trim());
  }
  const resolved = (resolvedHostName ?? '').trim();
  const rawId = g.hostId !== null ? g.hostId.trim() : '';
  const host = visibleInlineText(resolved.length > 0
    ? resolved
    : (rawId.length > 0 ? rawId : thisComputerFallback(language)));
  if (g.kind === 'computer') return host;
  const target = visibleInlineText(g.path.trim());
  if (host.length > 0 && target.length > 0) return `${host} · ${target}`;
  return target.length > 0 ? target : host;
}
