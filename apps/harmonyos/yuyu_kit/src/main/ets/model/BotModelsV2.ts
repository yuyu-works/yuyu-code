// Bots v2 domain models: unified resource grants, Managed SSH servers, multi-chat & native
// permission mode validation, 3-state code delivery, collaboration & notifications, 1:1 external
// channels & group moderation, webhooks, Bot space & external memory proposals, and all 8 new
// bot_* thread entry models.
// Ported 1:1 from Kettu for iOS (BotTypesV2.swift, PluginTypes.swift).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no Node/DOM globals).

import { wordedText } from '../yuyu/HostMessage';
import type { HostMessage } from '../yuyu/HostMessage';
import { approvalToolTitle, displayYuyuMcpToolName, displayYuyuServerName } from '../yuyu/YuyuBrand';
import type { ConfigChoice, PermissionRequest, SessionConfig, SessionSummary, ThreadEntry, ToolKind } from './DomainModels';
import { isBooleanOption } from './ConfigOptions';
import type { FromDevice } from './ThreadRequestModels';
import { standardBotLimits } from './BotLimits';
import { isHostVersionKnownOlderThan } from '../yuyu/StableVersion';
import type { BotLimits } from './BotLimits';
import type { BotDeliverable, BotReassignRef } from './PersonalAgentModels';
import type {
  BotAvatar,
  BotChannelConnectionState,
  BotHostProjectMode,
  BotPairingCode,
  BotRequestSourceKind,
  BotRequestStatus,
  BotView,
  BotWorkspaceEntry,
} from './BotModels';

// MARK: - Plugin Setting Declarations (PluginTypes.swift)

export interface PluginSettingOption {
  value: string;
  title: string;
  titles?: Record<string, string>;
}

export type PluginSettingType = 'boolean' | 'string' | 'select' | 'secret' | 'url' | string;

export interface PluginSetting {
  key: string;
  type: PluginSettingType;
  title: string;
  titles?: Record<string, string>;
  description?: string;
  descriptions?: Record<string, string>;
  defaultText?: string;
  defaultBool?: boolean;
  options?: PluginSettingOption[];
  required?: boolean;
}

export function pickPluginLocalizedText(
  texts: Record<string, string> | undefined,
  own: string,
  locale: string,
): string {
  if (texts === undefined) return own;
  const exact = texts[locale];
  if (exact !== undefined && exact.length > 0) return exact;
  const dashIdx = locale.indexOf('-');
  const short = dashIdx > 0 ? locale.substring(0, dashIdx) : locale;
  const byShort = texts[short];
  if (byShort !== undefined && byShort.length > 0) return byShort;
  if (locale.toLowerCase().startsWith('zh')) {
    const zhCn = texts['zh-CN'] ?? texts['zh-Hans'] ?? texts['zh'];
    if (zhCn !== undefined && zhCn.length > 0) return zhCn;
  }
  const en = texts['en'];
  if (en !== undefined && en.length > 0) return en;
  return own;
}

export function pluginSettingIsSecret(setting: PluginSetting): boolean {
  return setting.type === 'secret';
}

export function pluginSettingTitle(setting: PluginSetting, locale: string): string {
  return pickPluginLocalizedText(setting.titles, setting.title, locale);
}

export function pluginSettingDescription(setting: PluginSetting, locale: string): string | null {
  const picked = pickPluginLocalizedText(setting.descriptions, setting.description ?? '', locale);
  return picked.length > 0 ? picked : null;
}

export function pluginSettingOptionTitle(option: PluginSettingOption, locale: string): string {
  return pickPluginLocalizedText(option.titles, option.title, locale);
}

// MARK: - Bot v3 Settings Tabs & Legacy Compatibility

export type BotSettingsTab = 'brain' | 'access' | 'triggers' | 'system';

export const BOT_SETTINGS_TABS: BotSettingsTab[] = ['brain', 'access', 'triggers', 'system'];

/** Maps both Bot v3 tab ids and legacy v2 tab ids (role/resources/collab/entries/advanced) cleanly. */
export function normalizeBotSettingsTab(raw: string | undefined): BotSettingsTab {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'brain':
    case 'role':
      return 'brain';
    case 'access':
    case 'resources':
      return 'access';
    case 'triggers':
    case 'collab':
    case 'entries':
      return 'triggers';
    case 'system':
    case 'advanced':
      return 'system';
    default:
      return 'brain';
  }
}

// MARK: - Unified Resource Grants & Managed SSH

export type BotGrantLevel = 'read' | 'write' | 'commands' | 'full';

export const BOT_GRANT_LEVELS: BotGrantLevel[] = ['read', 'write', 'commands', 'full'];

export const BOT_EXTERNAL_GRANT_LEVELS: BotGrantLevel[] = ['read', 'write', 'commands'];

/** Selectable grant levels for webhooks and external channels, keeping a legacy 'full' visible until switched away. */
export function botExternalGrantLevels(current?: BotGrantLevel): BotGrantLevel[] {
  return current === 'full' ? BOT_GRANT_LEVELS : BOT_EXTERNAL_GRANT_LEVELS;
}

export function isBotGrantLevel(value: string): value is BotGrantLevel {
  return value === 'read' || value === 'write' || value === 'commands' || value === 'full';
}

export function botGrantLevelRank(level: BotGrantLevel): number {
  switch (level) {
    case 'read': return 0;
    case 'write': return 1;
    case 'commands': return 2;
    case 'full': return 3;
  }
}

export function botGrantLevelsUpTo(ceiling: BotGrantLevel): BotGrantLevel[] {
  const maxRank = botGrantLevelRank(ceiling);
  return BOT_GRANT_LEVELS.filter((lvl: BotGrantLevel): boolean => botGrantLevelRank(lvl) <= maxRank);
}

export function minBotGrantLevel(a: BotGrantLevel, b: BotGrantLevel): BotGrantLevel {
  return botGrantLevelRank(a) <= botGrantLevelRank(b) ? a : b;
}

export function maxBotGrantLevel(a: BotGrantLevel, b: BotGrantLevel): BotGrantLevel {
  return botGrantLevelRank(a) >= botGrantLevelRank(b) ? a : b;
}

export type BotSshGrantLevel = 'read' | 'exec';

export const BOT_SSH_GRANT_LEVELS: BotSshGrantLevel[] = ['read', 'exec'];

export function isBotSshGrantLevel(value: string): value is BotSshGrantLevel {
  return value === 'read' || value === 'exec';
}

export function botSshGrantLevelRank(level: BotSshGrantLevel): number {
  return level === 'exec' ? 1 : 0;
}

export type BotFolderAccess = 'read' | 'write';

export interface BotAuthorizedFolder {
  path: string;
  name?: string;
  access: BotFolderAccess;
}

export interface BotCheckFolderOk {
  ok: true;
  path: string;
  name: string;
}

export interface BotCheckFolderDenied {
  ok: false;
  code: string;
  reason: string;
}

export type BotCheckFolderResult = BotCheckFolderOk | BotCheckFolderDenied;

export interface BotGrantProject {
  kind: 'project';
  hostId: string | null;
  hostName?: string;
  path: string;
  name?: string;
  level: BotGrantLevel;
}

export interface BotGrantFolder {
  kind: 'folder';
  hostId: string | null;
  hostName?: string;
  path: string;
  name?: string;
  level: BotGrantLevel;
}

export interface BotGrantComputer {
  kind: 'computer';
  hostId: string | null;
  hostName?: string;
  level: BotGrantLevel;
}

export interface BotGrantSsh {
  kind: 'ssh';
  serverId: string;
  name?: string;
  level: BotSshGrantLevel;
}

export interface BotGrantMcpTool {
  kind: 'mcp_tool';
  server: string;
  tool: string;
  grantedAt?: number;
}

export type BotPlaceGrant = BotGrantProject | BotGrantFolder | BotGrantComputer;

export type BotGrant = BotGrantProject | BotGrantFolder | BotGrantComputer | BotGrantSsh | BotGrantMcpTool;

export function isBotPlaceGrant(grant: BotGrant): grant is BotPlaceGrant {
  return grant.kind === 'project' || grant.kind === 'folder' || grant.kind === 'computer';
}

export function isBotMcpToolGrant(grant: BotGrant): grant is BotGrantMcpTool {
  return grant.kind === 'mcp_tool';
}

export function botGrantId(grant: BotGrant): string {
  switch (grant.kind) {
    case 'project': return `project:${grant.hostId ?? '__self__'}:${grant.path}`;
    case 'folder': return `folder:${grant.hostId ?? '__self__'}:${grant.path}`;
    case 'computer': return `computer:${grant.hostId ?? '__self__'}`;
    case 'ssh': return `ssh:${grant.serverId}`;
    case 'mcp_tool': return `mcp_tool:${grant.server}\0${grant.tool}`;
  }
}

function pathLastComponent(rawPath: string): string {
  const trimmed = rawPath.replace(/[\\/]+$/, '');
  if (trimmed.length === 0) return rawPath;
  const parts = trimmed.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? '';
  return last.length > 0 ? last : rawPath;
}

export function botGrantDisplayName(grant: BotGrant, language: string = 'en'): string {
  if (grant.kind === 'project' || grant.kind === 'folder') {
    if (grant.name !== undefined && grant.name.length > 0) return grant.name;
    return pathLastComponent(grant.path);
  }
  if (grant.kind === 'computer') {
    if (grant.hostName !== undefined && grant.hostName.length > 0) return grant.hostName;
    return grant.hostId ?? '';
  }
  if (grant.kind === 'mcp_tool') {
    const server = displayYuyuServerName(grant.server, language.toLowerCase().startsWith('zh'));
    const tool = displayYuyuMcpToolName(grant.server, grant.tool);
    return server.length > 0 ? `${server} / ${tool}` : tool;
  }
  if (grant.name !== undefined && grant.name.length > 0) return grant.name;
  return grant.serverId;
}

export function botGrantIsFullAccess(grant: BotGrant): boolean {
  if (grant.kind === 'ssh') return grant.level === 'exec';
  return grant.kind !== 'mcp_tool' && grant.level === 'full';
}

export function botGrantWithLevel(grant: BotGrant, level: BotGrantLevel): BotGrant {
  if (grant.kind === 'project') {
    const next: BotGrantProject = {
      kind: 'project', hostId: grant.hostId, hostName: grant.hostName, path: grant.path, name: grant.name, level,
    };
    return next;
  }
  if (grant.kind === 'folder') {
    const next: BotGrantFolder = {
      kind: 'folder', hostId: grant.hostId, hostName: grant.hostName, path: grant.path, name: grant.name, level,
    };
    return next;
  }
  if (grant.kind === 'computer') {
    const next: BotGrantComputer = {
      kind: 'computer', hostId: grant.hostId, hostName: grant.hostName, level,
    };
    return next;
  }
  return grant;
}

export function botGrantWithSshLevel(grant: BotGrant, level: BotSshGrantLevel): BotGrant {
  if (grant.kind === 'ssh') {
    const next: BotGrantSsh = { kind: 'ssh', serverId: grant.serverId, name: grant.name, level };
    return next;
  }
  return grant;
}

/** Merges grant lists, preserving order and replacing matching resources with the newest grant. */
export function mergeBotGrants(current: BotGrant[], added: BotGrant[]): BotGrant[] {
  const result: BotGrant[] = [];
  const indexById: Map<string, number> = new Map();
  const combined: BotGrant[] = current.concat(added);
  for (let i = 0; i < combined.length; i++) {
    const grant = combined[i];
    const id = botGrantId(grant);
    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      result[existingIdx] = grant;
    } else {
      indexById.set(id, result.length);
      result.push(grant);
    }
  }
  return result;
}

/** Extracts persistent Bot-scoped MCP tool grants in stored order. */
export function mcpToolGrantsOf(grants: BotGrant[]): BotGrantMcpTool[] {
  const out: BotGrantMcpTool[] = [];
  for (let i = 0; i < grants.length; i++) {
    const g = grants[i];
    if (g.kind === 'mcp_tool') out.push(g);
  }
  return out;
}

/** Ensures all existing MCP tool grants are preserved when updating place/SSH grants. */
export function preservingMcpToolGrants(nextGrants: BotGrant[], existing: BotGrant[]): BotGrant[] {
  const result: BotGrant[] = [];
  const seen: Set<string> = new Set();
  for (let i = 0; i < nextGrants.length; i++) {
    const g = nextGrants[i];
    const id = botGrantId(g);
    if (!seen.has(id)) {
      seen.add(id);
      result.push(g);
    }
  }
  for (let i = 0; i < existing.length; i++) {
    const g = existing[i];
    if (g.kind !== 'mcp_tool') continue;
    const id = botGrantId(g);
    if (!seen.has(id)) {
      seen.add(id);
      result.push(g);
    }
  }
  return result;
}

/** Removes the matching Bot-scoped MCP tool grant while keeping every other grant intact. */
export function removeBotMcpToolGrant(grants: BotGrant[], server: string, tool: string): BotGrant[] {
  const wantServer = server.trim();
  const wantTool = tool.trim();
  const out: BotGrant[] = [];
  for (let i = 0; i < grants.length; i++) {
    const g = grants[i];
    if (g.kind === 'mcp_tool' && g.server === wantServer && g.tool === wantTool) continue;
    out.push(g);
  }
  return out;
}

/** Returns a stable UI render key covering id and current level for any BotGrant variant. */
export function botGrantKey(grant: BotGrant): string {
  if (grant.kind === 'mcp_tool') {
    return `${botGrantId(grant)}-${grant.grantedAt ?? 0}`;
  }
  return `${botGrantId(grant)}-${grant.level}`;
}

export type ManagedSshServerTier = 'standard' | 'production';

export interface ManagedSshServer {
  id: string;
  alias: string;
  name?: string;
  host: string;
  port: number;
  username: string;
  groups: string[];
  tier: ManagedSshServerTier;
  note: string;
  deletedAt?: number;
}

export function managedSshServerEndpoint(server: ManagedSshServer): string {
  const user = server.username.length > 0 ? `${server.username}@` : '';
  const port = server.port === 22 ? '' : `:${server.port}`;
  return `${user}${server.host}${port}`;
}

export interface SshVaultSnapshot {
  enabled: boolean;
  servers: ManagedSshServer[];
}

export function emptySshVaultSnapshot(): SshVaultSnapshot {
  return { enabled: false, servers: [] };
}

export function activeSshServers(snapshot: SshVaultSnapshot): ManagedSshServer[] {
  return snapshot.servers.filter((s: ManagedSshServer): boolean => s.deletedAt === undefined);
}

// MARK: - Bot Multi-Chat & Native Permission Modes

export type BotChatKind = 'main' | 'user' | 'channel';

export interface BotChatChannel {
  channelKey: string;
  connectionId?: string;
  chatId: string;
  topicId?: string;
  chatTitle?: string;
  direct?: boolean;
}

export interface BotChat {
  id: string;
  kind: BotChatKind;
  sessionId?: string;
  titleManuallySet?: boolean;
  title: string;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  level?: BotGrantLevel;
  channel?: BotChatChannel;
}

export function isBotChatDefaultCandidate(chat: BotChat): boolean {
  return !chat.archived && (chat.kind === 'main' || chat.kind === 'user');
}

export function isBotChatOutsideGroup(chat: BotChat): boolean {
  return chat.kind === 'channel' && chat.channel?.direct !== true;
}

export interface BotChatStart {
  agentId?: string;
  model?: string;
  effort?: string;
  mode?: string;
}

export interface BotNewChatResult {
  chatId: string;
  bot: BotView;
}

const EXACT_FULL_ACCESS_MODES: Set<string> = new Set([
  'bypassPermissions',
  'fullAccess',
  'agent-full-access',
  'danger-full-access',
  'dangerously-skip-permissions',
  'yolo',
  'full-access',
  'bypass_permissions',
]);

const UNRANKED_FULL_ACCESS_ALIASES: Set<string> = new Set([
  'bypasspermissions',
  'fullaccess',
  'agent-full-access',
  'danger-full-access',
  'dangerously-skip-permissions',
  'yolo',
  'full-access',
  'bypass_permissions',
  'full_access',
  'full access',
  'always-approve',
  'always_approve',
  'bypass',
]);

const SAFE_UNRANKED_MODES: Set<string> = new Set([
  'default',
  'ask',
  'read-only',
  'read_only',
  'readonly',
  'plan',
]);

const BOT_GATED_HARNESSES: Set<string> = new Set([
  'claude-code',
  'codex',
  'pi',
]);

function rankedPermissionModeLevel(harnessId: string, mode: string): number | undefined {
  switch (harnessId) {
    case 'claude-code':
      switch (mode) {
        case 'plan':
        case 'default':
        case 'dontAsk':
          return 1;
        case 'acceptEdits':
          return 2;
        case 'auto':
          return 3;
        case 'bypassPermissions':
          return 4;
        default:
          return undefined;
      }
    case 'codex':
      switch (mode) {
        case 'read-only':
          return 1;
        case 'workspace-write':
          return 2;
        case 'agent':
        case 'danger-full-access-ask':
          return 3;
        case 'agent-full-access':
          return 4;
        default:
          return undefined;
      }
    case 'deepseek':
      switch (mode) {
        case 'plan':
        case 'read-only':
          return 1;
        case 'workspace-write':
          return 2;
        case 'danger-full-access':
          return 4;
        default:
          return undefined;
      }
    case 'qoder':
    case 'qoder-cn':
      switch (mode) {
        case 'default':
        case 'dontAsk':
          return 1;
        case 'acceptEdits':
          return 2;
        case 'auto':
          return 3;
        case 'yolo':
          return 4;
        default:
          return undefined;
      }
    case 'codebuddy':
      switch (mode) {
        case 'plan':
        case 'default':
        case 'dontAsk':
          return 1;
        case 'acceptEdits':
          return 2;
        case 'auto':
          return 3;
        case 'bypassPermissions':
        case 'fullAccess':
          return 4;
        default:
          return undefined;
      }
    case 'antigravity':
      switch (mode) {
        case 'default':
        case 'plan':
          return 1;
        case 'accept-edits':
          return 2;
        case 'auto':
          return 3;
        case 'dangerously-skip-permissions':
          return 4;
        default:
          return undefined;
      }
    case 'grok':
      switch (mode) {
        case 'plan':
        case 'default':
          return 1;
        case 'auto':
          return 3;
        case 'bypassPermissions':
          return 4;
        default:
          return undefined;
      }
    case 'pi':
      switch (mode) {
        case 'default':
        case 'plan':
          return 1;
        case 'accept-edits':
          return 2;
        case 'auto':
          return 3;
        case 'full-access':
          return 4;
        default:
          return undefined;
      }
    case 'omp':
      switch (mode) {
        case 'default':
        case 'plan':
          return 1;
        case 'auto':
          return 3;
        case 'full-access':
          return 4;
        default:
          return undefined;
      }
    case 'droid':
      switch (mode) {
        case 'spec':
        case 'normal':
          return 1;
        case 'auto-low':
        case 'auto-medium':
          return 2;
        case 'auto-high':
          return 3;
        default:
          return undefined;
      }
    default:
      return undefined;
  }
}

function rankedModesOfHarness(harnessId: string): string[] | undefined {
  switch (harnessId) {
    case 'claude-code':
      return ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
    case 'codex':
      return ['read-only', 'workspace-write', 'agent', 'agent-full-access'];
    case 'deepseek':
      return ['plan', 'read-only', 'workspace-write', 'danger-full-access'];
    case 'qoder':
    case 'qoder-cn':
      return ['default', 'acceptEdits', 'auto', 'yolo'];
    case 'codebuddy':
      return ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
    case 'antigravity':
      return ['default', 'accept-edits', 'auto', 'plan', 'dangerously-skip-permissions'];
    case 'grok':
      return ['default', 'auto', 'plan', 'bypassPermissions'];
    case 'pi':
      return ['default', 'accept-edits', 'auto', 'plan', 'full-access'];
    case 'omp':
      return ['default', 'auto', 'plan', 'full-access'];
    case 'droid':
      return ['normal', 'auto-low', 'auto-medium', 'spec', 'auto-high'];
    default:
      return undefined;
  }
}

function fullAccessIdForRankedHarness(harnessId: string): string | undefined {
  switch (harnessId) {
    case 'claude-code':
    case 'codebuddy':
    case 'grok':
      return 'bypassPermissions';
    case 'codex':
      return 'agent-full-access';
    case 'deepseek':
      return 'danger-full-access';
    case 'qoder':
    case 'qoder-cn':
      return 'yolo';
    case 'antigravity':
      return 'dangerously-skip-permissions';
    case 'pi':
    case 'omp':
      return 'full-access';
    default:
      return undefined;
  }
}

function modeTierAliasRank(lower: string): number | undefined {
  switch (lower) {
    case 'ask':
    case 'default':
    case 'read-only':
    case 'read_only':
    case 'readonly':
      return 1;
    case 'accept-edits':
    case 'accept_edits':
    case 'accept edits':
    case 'acceptedits':
    case 'workspace-write':
    case 'workspace_write':
      return 2;
    case 'auto':
    case 'agent':
      return 3;
    case 'full-access':
    case 'full_access':
    case 'full access':
    case 'fullaccess':
    case 'bypasspermissions':
    case 'bypass-permissions':
    case 'bypass_permissions':
    case 'always-approve':
    case 'always_approve':
    case 'agent-full-access':
    case 'danger-full-access':
      return 4;
    default:
      return undefined;
  }
}

function askingModeForScope(harnessId: string, scopeLevel: 'read' | 'edit' | 'commands'): string | undefined {
  switch (harnessId) {
    case 'claude-code':
    case 'qoder':
    case 'qoder-cn':
    case 'codebuddy':
    case 'antigravity':
    case 'grok':
    case 'pi':
      return 'default';
    case 'codex':
    case 'deepseek':
      return scopeLevel === 'read' ? 'read-only' : 'workspace-write';
    case 'omp':
    case 'trae':
    case 'doubao':
      return scopeLevel === 'read' ? 'plan' : 'default';
    case 'opencode':
    case 'gitlab-duo':
      return scopeLevel === 'read' ? 'plan' : 'build';
    case 'zcode':
      return scopeLevel === 'read' ? 'plan' : (scopeLevel === 'edit' ? 'edit' : 'build');
    case 'cline':
      return scopeLevel === 'read' ? 'plan' : undefined;
    case 'fake-agent':
      return 'ask';
    default:
      return undefined;
  }
}

function harnessModeRulesSince(harnessId: string): string | undefined {
  if (harnessId === 'droid' || harnessId === 'doubao') return '0.2.19';
  return undefined;
}

function usesHarnessModeRules(harnessId: string, hostVersion?: string): boolean {
  const floor = harnessModeRulesSince(harnessId);
  if (floor === undefined) return true;
  return !isHostVersionKnownOlderThan(hostVersion, floor);
}

export function hasRankedPermissionHarness(harnessId: string, hostVersion?: string): boolean {
  return usesHarnessModeRules(harnessId, hostVersion) && rankedModesOfHarness(harnessId) !== undefined;
}

export function botPermissionHarness(agentId: string): string {
  const tilde = agentId.indexOf('~');
  const base = tilde >= 0 ? agentId.substring(0, tilde) : agentId;
  return base.toLowerCase();
}

/** Kimi's auto also runs without confirmation. Keep yolo on the shared full access path. */
export function isKimiAuto(agentId: string, mode: string): boolean {
  if (!agentId) return false;
  return mode.toLowerCase() === 'auto' && botPermissionHarness(agentId) === 'kimi';
}

export function isBotFullAccessMode(mode: string, agentId: string = '', name: string = ''): boolean {
  if (isKimiAuto(agentId, mode)) return true;
  const lower = `${mode} ${name}`.toLowerCase();
  return (
    lower.includes('bypass') ||
    lower.includes('full') ||
    lower.includes('yolo') ||
    lower.includes('danger')
  );
}

/** Exact host full-access check matching `src/shared/agents.ts:isFullAccessMode` (no substring guesses). */
export function isExactBotFullAccessMode(mode: string, agentId: string = ''): boolean {
  if (mode === 'auto' && botPermissionHarness(agentId) === 'kimi') return true;
  return EXACT_FULL_ACCESS_MODES.has(mode);
}

function isUnrestrictedSandboxMode(mode: string): boolean {
  return mode === 'danger-full-access-ask';
}

function isUnrankedFullAccessMode(mode: string, agentId: string): boolean {
  const lower = mode.trim().toLowerCase();
  return isExactBotFullAccessMode(lower, agentId) || UNRANKED_FULL_ACCESS_ALIASES.has(lower);
}

function isSafeUnrankedMode(mode: string): boolean {
  return SAFE_UNRANKED_MODES.has(mode.trim().toLowerCase());
}

export function widestAllowedRankedPermissionMode(
  harnessId: string,
  ceiling: number,
  allowFullAccess: boolean,
  choiceSet?: Set<string>,
): string | undefined {
  const ordered = rankedModesOfHarness(harnessId);
  if (ordered === undefined) return undefined;
  let best: string | undefined = undefined;
  for (let i = 0; i < ordered.length; i++) {
    const mode = ordered[i];
    if (mode === 'plan' || (harnessId === 'droid' && mode === 'spec')) continue;
    const rank = rankedPermissionModeLevel(harnessId, mode);
    if (rank === undefined || rank > ceiling) continue;
    if (!allowFullAccess && rank === 4) continue;
    if (choiceSet !== undefined && !choiceSet.has(mode)) continue;
    best = mode;
  }
  return best;
}

export function normalizeBotPermissionModeAlias(harnessId: string, value: string): string {
  const trimmed = value.trim();
  if (!hasRankedPermissionHarness(harnessId)) return trimmed;
  if (rankedPermissionModeLevel(harnessId, trimmed) !== undefined) return trimmed;
  const tier = modeTierAliasRank(trimmed.toLowerCase());
  if (tier === undefined) return trimmed;
  if (tier === 4) return fullAccessIdForRankedHarness(harnessId) ?? trimmed;
  return widestAllowedRankedPermissionMode(harnessId, tier, false) ?? trimmed;
}

/** Only an explicit change to a Full access mode needs the mode picker check. */
export function picksFullAccess(option: SessionConfig | undefined, value: string | boolean,
  current: string | boolean | undefined = option?.value, agentId: string = ''): boolean {
  if (option?.category !== 'mode' || typeof value !== 'string' || value === current) return false;
  const choice = option.choices.find((item: ConfigChoice): boolean => item.value === value);
  return isBotFullAccessMode(value, agentId, choice?.name);
}

export function isBotPermissionModeAllowed(
  agentId: string,
  mode: string,
  ceiling: BotGrantLevel,
  hostVersion?: string,
): boolean {
  if (ceiling === 'full') return true;
  const harnessId = botPermissionHarness(agentId);
  if (harnessId === 'kimi') {
    if (isUnrankedFullAccessMode(mode, agentId)) return false;
    return isSafeUnrankedMode(mode);
  }
  if (isExactBotFullAccessMode(mode, agentId) || isUnrestrictedSandboxMode(mode)) return false;
  const unrankedAllowed = ceiling !== 'read' ||
    mode === 'plan' || mode === 'read-only' || mode === 'ask' || mode === 'default';
  if (rankedModesOfHarness(harnessId) !== undefined && usesHarnessModeRules(harnessId, hostVersion)) {
    const maxRank = ceiling === 'read' ? 1 : (ceiling === 'write' ? 2 : 3);
    const rank = rankedPermissionModeLevel(harnessId, mode);
    return rank !== undefined ? rank <= maxRank : ceiling !== 'read';
  }
  return unrankedAllowed;
}

export function isPermissionModeNotBroader(
  agentId: string,
  picked: string,
  given: string | undefined,
  hostVersion?: string,
): boolean {
  if (given !== undefined && picked === given) return true;
  const harnessId = botPermissionHarness(agentId);
  const ranked = usesHarnessModeRules(harnessId, hostVersion) && rankedModesOfHarness(harnessId) !== undefined;
  const rank = (mode: string): number | undefined => {
    if (ranked) {
      const level = rankedPermissionModeLevel(harnessId, mode);
      if (level !== undefined) return level;
      return isExactBotFullAccessMode(mode, agentId) ? 4 : undefined;
    }
    if (isUnrankedFullAccessMode(mode, agentId)) return 4;
    if (isSafeUnrankedMode(mode)) return 1;
    return undefined;
  };
  const pickedRank = rank(picked);
  const givenRank = given !== undefined ? rank(given) : undefined;
  if (pickedRank === 4 && givenRank !== 4) return false;
  if (pickedRank === undefined || givenRank === undefined) return true;
  return pickedRank <= givenRank;
}

export function workflowStartOptions(
  options: Record<string, string | boolean>,
  picked: Map<string, string | boolean>,
  givenConfig: SessionConfig[],
  agentId: string,
  hostVersion?: string,
  usedConfig: SessionConfig[] = givenConfig,
): Record<string, string | boolean> {
  const modeIds: Set<string> = new Set();
  for (let i = 0; i < usedConfig.length; i++) {
    const opt = usedConfig[i];
    if (opt.category === 'mode' && !isBooleanOption(opt)) modeIds.add(opt.id);
  }
  for (let i = 0; i < givenConfig.length; i++) {
    const opt = givenConfig[i];
    if (opt.category === 'mode' && !isBooleanOption(opt)) modeIds.add(opt.id);
  }
  if (modeIds.size === 0) return options;
  const result: Record<string, string | boolean> = {};
  const keys = Object.keys(options);
  for (let i = 0; i < keys.length; i++) {
    const id = keys[i];
    const value = options[id];
    if (!modeIds.has(id)) {
      result[id] = value;
      continue;
    }
    const pickedVal = picked.get(id);
    if (typeof pickedVal !== 'string' || typeof value !== 'string' || pickedVal !== value) continue;
    const givenOpt = givenConfig.find(
      (opt: SessionConfig): boolean => opt.id === id && opt.category === 'mode' && !isBooleanOption(opt),
    );
    const givenVal = givenOpt !== undefined && typeof givenOpt.value === 'string' ? givenOpt.value : undefined;
    if (isPermissionModeNotBroader(agentId, value, givenVal, hostVersion)) {
      result[id] = value;
    }
  }
  return result;
}

export function defaultBotPermissionMode(
  choices: ConfigChoice[],
  level: BotGrantLevel,
  agentId: string = '',
  hostVersion?: string,
): string | undefined {
  const harnessId = botPermissionHarness(agentId);
  if (harnessId === 'kimi') return undefined;
  const choiceSet: Set<string> = new Set();
  let offersFullAccess = false;
  for (let i = 0; i < choices.length; i++) {
    const val = choices[i].value;
    choiceSet.add(val);
    if (isExactBotFullAccessMode(val, agentId)) offersFullAccess = true;
  }
  const usesRules = usesHarnessModeRules(harnessId, hostVersion);
  const ranked = hasRankedPermissionHarness(harnessId, hostVersion);

  if (level === 'full') {
    for (let i = 0; i < choices.length; i++) {
      if (isExactBotFullAccessMode(choices[i].value, agentId)) return choices[i].value;
    }
    if (ranked) {
      const clamped = widestAllowedRankedPermissionMode(harnessId, 4, false, choiceSet);
      if (clamped !== undefined && choiceSet.has(clamped)) return clamped;
    }
    return undefined;
  }

  const scopeKey: 'read' | 'edit' | 'commands' =
    level === 'read' ? 'read' : (level === 'write' ? 'edit' : 'commands');
  if (BOT_GATED_HARNESSES.has(harnessId)) {
    const asking = askingModeForScope(harnessId, scopeKey);
    return asking !== undefined && choiceSet.has(asking) ? asking : undefined;
  }

  if (ranked) {
    const rank = level === 'read' ? 1 : (level === 'write' ? 2 : 3);
    const mapped = widestAllowedRankedPermissionMode(harnessId, rank, offersFullAccess, choiceSet);
    return mapped !== undefined && choiceSet.has(mapped) ? mapped : undefined;
  }

  const asking = usesRules ? askingModeForScope(harnessId, scopeKey) : undefined;
  if (asking !== undefined && choiceSet.has(asking)) return asking;

  for (let i = 0; i < choices.length; i++) {
    const val = choices[i].value;
    if (level === 'commands' && (val === 'auto' || val === 'agent' || val === 'workspace-write' || val === 'build')) {
      return val;
    }
    if (level === 'write' &&
      (val === 'accept-edits' || val === 'acceptEdits' || val === 'workspace-write' || val === 'edit' || val === 'build')) {
      return val;
    }
    if (level === 'read' && (val === 'default' || val === 'read-only' || val === 'ask' || val === 'plan')) {
      return val;
    }
  }
  return undefined;
}

export interface BotChatDefault {
  key: string;
  full: boolean;
}

/** Capture the same start mode and fallback choices that the user is confirming. */
export function botChatDefault(agentId: string, startMode: string | undefined, config: SessionConfig[]): BotChatDefault | undefined {
  const option = config.find((item: SessionConfig): boolean => item.category === 'mode' && !isBooleanOption(item));
  const start = startMode?.trim() ?? '';
  const fallback = typeof option?.value === 'string' ? option.value.trim() : '';
  if (!start && !fallback) return undefined;
  const choices = option?.choices ?? [];
  const values = choices.map((item: ConfigChoice): string => item.value);
  const key = JSON.stringify([agentId, start, fallback, JSON.stringify(values)]);
  const harness = botPermissionHarness(agentId);
  const ranked = hasRankedPermissionHarness(harness);
  const dangerous = (mode: string): boolean => isExactBotFullAccessMode(mode, agentId) ||
    isUnrestrictedSandboxMode(mode) || (!ranked && isUnrankedFullAccessMode(mode, agentId));
  if (start) {
    const normalized = normalizeBotPermissionModeAlias(harness, start);
    if (values.includes(normalized)) return { key, full: dangerous(normalized) };
    const rank = rankedPermissionModeLevel(harness, normalized);
    if (!ranked || rank === undefined) return { key, full: true };
    if (values.length === 0) return { key, full: dangerous(normalized) };
    if (isExactBotFullAccessMode(normalized, agentId) &&
      !values.some((value: string): boolean => isExactBotFullAccessMode(value, agentId))) return { key, full: false };
    if (dangerous(normalized) || rank === 4) return { key, full: true };
    const resolved = defaultBotPermissionMode(choices, 'commands', agentId) ?? fallback;
    return resolved ? { key, full: dangerous(resolved) } : undefined;
  }
  const resolved = defaultBotPermissionMode(choices, 'commands', agentId) ?? fallback;
  if (values.includes(resolved)) return { key, full: dangerous(resolved) };
  const rank = rankedPermissionModeLevel(harness, resolved);
  return { key, full: ranked && rank !== undefined ? rank === 4 || isUnrestrictedSandboxMode(resolved) :
    !isSafeUnrankedMode(resolved) };
}

export interface BotPermissionModeHelper {
  harness: (agentId: string) => string;
  isFullAccess: (mode: string, agentId?: string) => boolean;
  isAllowed: (agentId: string, mode: string, ceiling: BotGrantLevel, hostVersion?: string) => boolean;
  defaultMode: (choices: ConfigChoice[], level: BotGrantLevel, agentId?: string, hostVersion?: string) => string | undefined;
}

export const BotPermissionMode: BotPermissionModeHelper = {
  harness: botPermissionHarness,
  isFullAccess: isBotFullAccessMode,
  isAllowed: isBotPermissionModeAllowed,
  defaultMode: defaultBotPermissionMode,
};

// MARK: - Collaboration, Notifications, Provenance, Handoffs, Paused Calls

export interface BotNotify {
  waiting: boolean;
  done: boolean;
  failed: boolean;
}

export function standardBotNotify(): BotNotify {
  return { waiting: true, done: true, failed: true };
}

export interface BotCollab {
  acceptHandoffs: boolean;
  isPrivate: boolean;
  exceptions: string[];
}

export function standardBotCollab(): BotCollab {
  return { acceptHandoffs: true, isPrivate: false, exceptions: [] };
}

export type BotCreatedByKind = 'user' | 'bot' | 'session';

export interface BotCreatedBy {
  kind: BotCreatedByKind;
  at: number;
  botId?: string;
  botName?: string;
  sessionId?: string;
  sessionTitle?: string;
  request?: string;
}

export interface BotProposerInfo {
  botId?: string;
  botName?: string;
  avatar?: BotAvatar;
  widerGrantIndices?: number[];
  createdBy?: BotCreatedBy;
}

export type BotHandoffViewStatus = 'running' | 'completed' | 'failed';

export interface BotHandoffView {
  id: string;
  fromBotId?: string;
  toBotId: string;
  fromSessionId: string;
  entryId?: string;
  title: string;
  chain: string[];
  status: BotHandoffViewStatus;
  createdAt: number;
  endedAt?: number;
  summary?: string;
  error?: string;
  reassignedTo?: BotReassignRef;
  reassignedFrom?: BotReassignRef;
  deliverables?: BotDeliverable[];
  routingReason?: string;
  targetHostId?: string | null;
  targetHostName?: string;
  projectPath?: string;
  projectName?: string;
  workspace?: boolean;
  originalPromptUnavailable?: boolean;
}

export interface BotGrantSshAsk {
  alias: string;
  level: BotSshGrantLevel;
}

export interface BotGrantAsk {
  id: string;
  sessionId: string;
  entryId: string;
  projectName?: string;
  hostName: string;
  level: BotGrantLevel;
  expiresAt: number;
  registerProjectOnly?: boolean;
  unregisterProjectOnly?: boolean;
  ssh?: BotGrantSshAsk;
}

export interface BotChannelReplyWait {
  id: string;
  chatId: string;
  sessionId: string;
  entryId: string;
  channelKey: string;
  chatTitle: string;
  createdAt: number;
}

export type BotPausedCallSource = 'channel' | 'webhook';

export interface BotPausedCall {
  id: string;
  at: number;
  source: BotPausedCallSource;
  channelKey?: string;
  title: string;
  chatTitle?: string;
  text: string;
}

// MARK: - 3-State Code Delivery

export type BotDeliveryStepKind = 'push' | 'pr' | 'ci' | 'merge' | 'cleanup';

export const BOT_DELIVERY_STEP_KINDS: BotDeliveryStepKind[] = ['push', 'pr', 'ci', 'merge', 'cleanup'];

export type BotDeliveryStepState = 'todo' | 'running' | 'done' | 'failed';

export interface BotDeliveryStep {
  kind: BotDeliveryStepKind;
  state: BotDeliveryStepState;
  pr?: number;
  passed?: number;
  total?: number;
  into?: string;
}

export interface BotDeliveryCheck {
  name: string;
  ok: boolean;
  count?: number;
}

export type BotDeliveryChoice = 'discard' | 'push_pr' | 'merge';

export type BotDeliveryAction = 'discard' | 'push_pr' | 'merge' | 'hold' | 'continue';

export interface BotDelivery {
  summary: string;
  checks: BotDeliveryCheck[];
  checksMs?: number;
  rule?: string;
  steps: BotDeliveryStep[];
  base?: string;
  branch?: string;
  prUrl?: string;
  added?: number;
  removed?: number;
  files?: number;
  held?: boolean;
  choice?: BotDeliveryChoice;
  cleanedAt?: number;
  empty?: boolean;
  stoppedAt?: number;
  /** When a stuck rule-based delivery is being triaged by the Bot's owning chat. */
  triaging?: boolean;
  /** A legacy or reworked delivery stays closed unless the host explicitly marks a chat handoff. */
  passedAt?: number;
  /** Newer hosts send this marker on its own when chat quiets the reminder. */
  passedInChat?: boolean;
  reportedAt: number;
}

/** Whether a delivery's change is merged, by its `merge` step. */
export function isBotDeliveryMerged(delivery: BotDelivery | undefined): boolean {
  if (delivery === undefined) return false;
  for (let i = 0; i < delivery.steps.length; i++) {
    const step = delivery.steps[i];
    if (step.kind === 'merge' && step.state === 'done') return true;
  }
  return false;
}

/** Whether a delivery already opened a pull request (completed `pr` step or recorded number). */
export function botDeliveryHasPr(delivery: BotDelivery | undefined): boolean {
  if (delivery === undefined) return false;
  for (let i = 0; i < delivery.steps.length; i++) {
    const step = delivery.steps[i];
    if (step.kind === 'pr' && (step.state === 'done' || step.pr !== undefined)) return true;
  }
  return false;
}

export interface BotDeliveryStuckInfo {
  step: BotDeliveryStep;
  failed: boolean;
}

function botDeliveryPassed(delivery: BotDelivery): boolean {
  return delivery.passedAt !== undefined || delivery.passedInChat === true;
}

/**
 * The step a delivery with steps did not get through: one that failed, or once its turn ended,
 * the first non-cleanup step still unfinished (excluding a user-held merge).
 * Mirrors `botDeliveryStuck` in Kettu desktop.
 */
export function findBotDeliveryStuck(delivery: BotDelivery | undefined): BotDeliveryStuckInfo | null {
  if (delivery === undefined || delivery.empty === true || delivery.choice === 'discard') return null;
  if (
    delivery.cleanedAt !== undefined ||
    botDeliveryPassed(delivery) ||
    delivery.triaging === true ||
    isBotDeliveryMerged(delivery)
  ) {
    return null;
  }
  for (let i = 0; i < delivery.steps.length; i++) {
    const step = delivery.steps[i];
    if (step.kind === 'cleanup') continue;
    if (step.state === 'failed') return { step, failed: true };
  }
  if (delivery.stoppedAt === undefined) return null;
  for (let i = 0; i < delivery.steps.length; i++) {
    const step = delivery.steps[i];
    if (step.kind === 'cleanup') continue;
    if (step.state !== 'done' && !(delivery.held === true && step.kind === 'merge')) {
      return { step, failed: false };
    }
  }
  return null;
}

/** Whether a delivery stopped short, by its rule or by what the user chose, and waits for the user. */
export function botDeliveryIsUnfinished(delivery: BotDelivery): boolean {
  return findBotDeliveryStuck(delivery) !== null;
}

/** Whether nobody has said yet how to deliver a change that no rule delivers. */
export function botDeliveryAwaitsChoice(delivery: BotDelivery): boolean {
  if (delivery.choice !== undefined || delivery.empty === true || delivery.cleanedAt !== undefined ||
    botDeliveryPassed(delivery) || delivery.triaging === true) {
    return false;
  }
  return !delivery.steps.some((step: BotDeliveryStep): boolean => step.kind !== 'cleanup');
}

/** What stopped short: the merge or the pull request the user chose, or the steps of a rule. */
export type BotDeliveryStoppedKind = 'merge' | 'pr' | 'steps';

export function botDeliveryStoppedKind(delivery: BotDelivery): BotDeliveryStoppedKind | null {
  if (!botDeliveryIsUnfinished(delivery)) return null;
  if (delivery.choice === 'merge') return 'merge';
  return delivery.choice === 'push_pr' ? 'pr' : 'steps';
}

export function botDeliveryCanHold(delivery: BotDelivery): boolean {
  if (delivery.rule === undefined || delivery.held === true || delivery.stoppedAt !== undefined ||
    delivery.cleanedAt !== undefined || botDeliveryPassed(delivery) || delivery.empty === true ||
    delivery.triaging === true || isBotDeliveryMerged(delivery)) {
    return false;
  }
  for (let i = 0; i < delivery.steps.length; i++) {
    const st = delivery.steps[i].state;
    if (st === 'todo' || st === 'running') return true;
  }
  return false;
}

/** Whether the user stopped it before the merge. The computer takes no other way to deliver it then. */
export function botDeliveryHeldBack(delivery: BotDelivery): boolean {
  return delivery.held === true && delivery.choice !== 'discard' && delivery.empty !== true &&
    delivery.cleanedAt === undefined && !botDeliveryPassed(delivery) &&
    delivery.triaging !== true && !isBotDeliveryMerged(delivery);
}

/** Whether a delivery waits for the user, by the computer's own rule (`botDeliveryWaits`). */
export function botDeliveryAwaitsAction(delivery: BotDelivery | undefined): boolean {
  if (delivery === undefined) return false;
  return botDeliveryAwaitsChoice(delivery) || botDeliveryIsUnfinished(delivery);
}

/** Only an explicit chat handoff leaves the card actionable without restoring the reminder. */
export function botDeliveryCanActAfterChat(delivery: BotDelivery): boolean {
  return delivery.passedInChat === true &&
    delivery.empty !== true && delivery.triaging !== true && delivery.choice !== 'discard' &&
    delivery.cleanedAt === undefined && !isBotDeliveryMerged(delivery) &&
    (delivery.stoppedAt !== undefined ||
      !delivery.steps.some((step: BotDeliveryStep): boolean => step.state === 'running'));
}

/** Whether the card still accepts a delivery choice, independently of the reminder. */
export function botDeliveryCanAct(delivery: BotDelivery): boolean {
  return botDeliveryAwaitsAction(delivery) || botDeliveryCanActAfterChat(delivery);
}

export function botDeliveryAvailableActions(delivery: BotDelivery): BotDeliveryAction[] {
  if (botDeliveryCanAct(delivery)) {
    // A recorded PR may have been closed without merging. The host decides whether to reuse it.
    if (delivery.choice === undefined && delivery.steps.some((step: BotDeliveryStep): boolean => step.kind !== 'cleanup')) {
      return ['continue', 'push_pr', 'merge', 'discard'];
    }
    return ['push_pr', 'merge', 'discard'];
  }
  if (botDeliveryHeldBack(delivery)) {
    return ['continue', 'discard'];
  }
  if (botDeliveryCanHold(delivery)) {
    return ['hold'];
  }
  return [];
}

// MARK: - 1:1 External Channels & Group Moderation

export type BotChannelMode = 'connections' | 'shared' | 'legacy';

export type BotChannelOwnerIdentity = 'platform' | 'connection';

export interface BotChannelProject {
  hostId: string | null;
  path: string;
  name: string;
}

export function sameBotChannelProject(selected: BotChannelProject | undefined, choice: BotChannelProject): boolean {
  return selected !== undefined && selected.hostId === choice.hostId && selected.path === choice.path;
}

export interface BotChannelIdentity {
  id: string;
  label: string;
}

export interface BotChannelOwner {
  id: string;
  label: string;
  pairedAt: number;
}

export type BotChannelGroupState = 'joined' | 'declined' | 'asking';

export interface BotChannelGroupAsk {
  senderLabel: string;
  text: string;
  at: number;
}

export interface BotChannelGroupView {
  chatId: string;
  title: string;
  state: BotChannelGroupState;
  at: number;
  lastAt?: number;
  ask?: BotChannelGroupAsk;
}

export interface BotChannelConnectionSpec {
  noun?: Record<string, string>;
  help?: Record<string, string>;
  fields: PluginSetting[];
  ownerIdentity: BotChannelOwnerIdentity;
}

export function botChannelConnectionNoun(spec: BotChannelConnectionSpec, locale: string): string | null {
  if (spec.noun === undefined || Object.keys(spec.noun).length === 0) return null;
  const picked = pickPluginLocalizedText(spec.noun, '', locale);
  return picked.length > 0 ? picked : null;
}

export function botChannelConnectionHelp(spec: BotChannelConnectionSpec, locale: string): string | null {
  if (spec.help === undefined || Object.keys(spec.help).length === 0) return null;
  const picked = pickPluginLocalizedText(spec.help, '', locale);
  return picked.length > 0 ? picked : null;
}

export interface BotChannelConnectionView {
  id: string;
  botId: string;
  identity?: BotChannelIdentity;
  fields: Record<string, string>;
  set: string[];
  active: boolean;
  state: BotChannelConnectionState;
  detail?: string;
  conflict: boolean;
  connectedAt?: number;
  owners: BotChannelOwner[];
  pairingCode?: BotPairingCode;
  groups?: BotChannelGroupView[];
}

// MARK: - Webhooks

export type BotWebhookAuthMode = 'signature' | 'token' | 'none';

export const BOT_WEBHOOK_AUTH_MODES: BotWebhookAuthMode[] = ['signature', 'token', 'none'];

export const BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS: number = 64;

export function isBotWebhookAuthMode(value: string): value is BotWebhookAuthMode {
  return value === 'signature' || value === 'token' || value === 'none';
}

/** Lower-cased valid custom webhook static-token HTTP header name, or undefined when empty or invalid. */
export function cleanBotWebhookAuthHeader(raw: string | undefined | null): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS) return undefined;
  return /^[a-z0-9-]+$/.test(trimmed) ? trimmed : undefined;
}

/** True when `raw` is blank (use built-in headers) or a valid custom webhook auth header name. */
export function isValidBotWebhookAuthHeaderInput(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length === 0 || cleanBotWebhookAuthHeader(trimmed) !== undefined;
}

export interface BotWebhook {
  id: string;
  name: string;
  instruction: string;
  maxLevel: BotGrantLevel;
  callbackUrl?: string;
  enabled: boolean;
  authMode: BotWebhookAuthMode;
  authHeader?: string;
  project?: BotChannelProject;
  createdAt: number;
  secretAt: number;
}

export interface BotWebhookInput {
  name?: string;
  instruction?: string;
  maxLevel?: BotGrantLevel;
  hasCallbackUrl?: boolean;
  callbackUrl?: string | null;
  enabled?: boolean;
  authMode?: BotWebhookAuthMode;
  hasAuthHeader?: boolean;
  authHeader?: string | null;
  hasProject?: boolean;
  project?: BotChannelProject | null;
}

export type BotWebhookAnswerStatus = 'accepted' | 'invalid_signature' | 'rate_limited' | 'rejected';

export type BotWebhookCause =
  | 'no_secret'
  | 'off'
  | 'paused'
  | 'private'
  | 'grant_gone'
  | 'start_failed'
  | 'queue_full'
  | 'other';

export type BotWebhookDeliveryOutcome = 'opened' | 'joined' | 'repeat';
export type BotWebhookCallbackState = 'sent' | 'failed';

export interface BotWebhookDelivery {
  id: string;
  webhookId: string;
  at: number;
  status: BotWebhookAnswerStatus;
  cause?: BotWebhookCause;
  reason?: string;
  outcome?: BotWebhookDeliveryOutcome;
  requestId?: string;
  callback?: BotWebhookCallbackState;
}

export interface BotWebhookSecretResult {
  bot: BotView;
  webhookId?: string;
  url: string;
  secret: string;
}

// MARK: - Bot Space, External Memory Proposals, Export, Copy & Examples

export interface BotSpaceList {
  botId: string;
  displayPath: string;
  totalBytes: number;
  notes: BotWorkspaceEntry[];
  inbox: BotWorkspaceEntry[];
  temp: BotWorkspaceEntry[];
}

export function emptyBotSpaceList(botId: string): BotSpaceList {
  return { botId, displayPath: '', totalBytes: 0, notes: [], inbox: [], temp: [] };
}

export function botSpaceTotalFileCount(space: BotSpaceList): number {
  return space.notes.length + space.inbox.length + space.temp.length;
}

export interface BotMemoryProposal {
  id: string;
  sessionId: string;
  entryId: string;
  title: string;
  description: string;
  body?: string;
  bodyIncomplete?: boolean;
  action?: string;
  targetTitle?: string;
  digest?: string;
  createdAt: number;
}

export interface BotExportResult {
  fileName: string;
  /** Base64url-encoded archive bytes delivered via HostDownloads. */
  bytesBase64: string;
}

export interface BotCopiedSessionResult {
  session: SessionSummary;
  hostId: string | null;
}

export interface BotExampleSpec {
  id: string;
  defaultHandle: string;
  avatar: BotAvatar;
  defaultChatLevel: BotGrantLevel;
  limits: BotLimits;
}

export const BOT_EXAMPLE_SPECS: BotExampleSpec[] = [
  {
    id: 'dev-manager',
    defaultHandle: 'dev',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    defaultChatLevel: 'commands',
    limits: standardBotLimits(),
  },
  {
    id: 'pr-reviewer',
    defaultHandle: 'reviewer',
    avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' },
    defaultChatLevel: 'read',
    limits: standardBotLimits(),
  },
  {
    id: 'ci-oncall',
    defaultHandle: 'oncall',
    avatar: { kind: 'preset', preset: 'penguin', palette: 'amber' },
    defaultChatLevel: 'commands',
    limits: standardBotLimits(),
  },
];

// MARK: - 8 New Bot v2 Thread Entries

export interface BotHandoffDispatchRef {
  requestId: string;
  title: string;
  status: BotRequestStatus;
  sessionId?: string;
  targetHostId?: string | null;
  targetHostName?: string;
  projectPath: string;
  projectName: string;
}

export type BotTargetAccessDecision = 'decline' | 'allow_once' | 'allow_permanent';

export interface BotRegistrationStatus {
  availableLevel: BotGrantLevel | null;
  archived?: true;
}

export interface BotTargetAccessOutcome {
  kind: 'allowed' | 'declined' | 'expired' | 'ended';
  permanent?: boolean;
  projectMode?: BotHostProjectMode;
  projectPaths?: string[];
  level?: BotGrantLevel;
  promotedProject?: boolean;
  registrationIncomplete?: boolean;
  registrationStatus?: BotRegistrationStatus;
}

export interface BotTargetAccessProjectItem {
  path: string;
  name: string;
}

export interface BotHandoffAsk {
  botId: string;
  name: string;
  handle: string;
  text: string;
}

export interface BotTargetAccessEntry {
  id: string;
  botId: string;
  botName: string;
  botHandle: string;
  hostId?: string | null;
  hostName: string;
  platform: string;
  online: boolean;
  alreadyAuthorizedHost: boolean;
  requestedProjectPath?: string;
  requestedProjectName?: string;
  requestedFolder?: boolean;
  grantsChecked?: boolean;
  registerProjectOnly?: boolean;
  unregisterProjectOnly?: boolean;
  existingFolderGrantLevel?: BotGrantLevel;
  existingComputerGrantLevel?: BotGrantLevel;
  availableProjects: BotTargetAccessProjectItem[];
  existingProjects: string[];
  reason: string;
  level?: BotGrantLevel;
  unknownLevel?: boolean;
  handoff?: BotHandoffAsk;
  expiresAt: number;
  outcome?: BotTargetAccessOutcome;
  device?: FromDevice;
  after?: string;
}

export function botTargetAccessRequestedLevel(entry: BotTargetAccessEntry): BotGrantLevel {
  return entry.level ?? 'read';
}

export interface BotTargetAccessReceipt {
  registered: boolean;
  migrated: boolean;
  level?: BotGrantLevel;
}

/** Mirrors desktop botTargetAccessReceipt so legacy unchecked receipts never show a certain level. */
export function botTargetAccessReceipt(
  entry: BotTargetAccessEntry,
  outcome: BotTargetAccessOutcome,
): BotTargetAccessReceipt {
  const selected = outcome.level ?? entry.level;
  if (outcome.kind === 'allowed' && outcome.registrationIncomplete === true) {
    return { registered: false, migrated: false, level: selected };
  }
  const permanent = outcome.kind === 'allowed' && outcome.permanent === true;
  const registered = permanent && (outcome.promotedProject === true || entry.registerProjectOnly === true);
  const folder = entry.existingFolderGrantLevel;
  const computer = entry.existingComputerGrantLevel;
  const migrated =
    permanent &&
    !registered &&
    entry.requestedFolder !== true &&
    (folder !== undefined || computer !== undefined);
  if (!registered && !migrated) {
    return { registered, migrated, level: selected ?? 'read' };
  }
  if (entry.grantsChecked === true && outcome.level !== undefined) {
    return { registered, migrated, level: outcome.level };
  }
  let known: BotGrantLevel = outcome.level ?? 'read';
  if (folder !== undefined && botGrantLevelRank(folder) > botGrantLevelRank(known)) {
    known = folder;
  }
  if (computer !== undefined && botGrantLevelRank(computer) > botGrantLevelRank(known)) {
    known = computer;
  }
  const fallbackRank = botGrantLevelRank(entry.level ?? 'full');
  const uncertain =
    (computer === undefined && (folder === undefined || entry.grantsChecked !== true) && known !== 'full') ||
    (outcome.level === undefined && botGrantLevelRank(known) < fallbackRank);
  return { registered, migrated, level: uncertain ? undefined : known };
}

export type BotSshAccessDecision = 'decline' | 'allow_once' | 'allow_permanent';

export interface BotSshAccessOutcome {
  kind: 'allowed' | 'declined' | 'expired' | 'ended';
  permanent?: boolean;
  level?: BotSshGrantLevel;
}

export type BotSshAccessCurrent = 'none' | 'read';

export interface BotSshAccessEntry {
  id: string;
  botId: string;
  botName: string;
  serverId: string;
  alias: string;
  endpoint: string;
  production: boolean;
  current: BotSshAccessCurrent;
  level: BotSshGrantLevel;
  unknownLevel?: boolean;
  reason: string;
  expiresAt: number;
  outcome?: BotSshAccessOutcome;
  device?: FromDevice;
  after?: string;
}

export interface BotWorkRequestLocation {
  path: string;
  line?: number;
}

export interface BotWorkPermissionResult {
  kind: 'answered' | 'cancelled' | 'withdrawn';
  optionId?: string;
  permissionKind?: string;
  name?: string;
  note?: string;
  device?: FromDevice;
}

export interface AskingBot {
  botId: string;
  botName: string;
}

export interface BotWorkRequestEntry {
  id: string;
  workSessionId: string;
  workSessionTitle: string;
  workAgentId: string;
  workHostId?: string | null;
  workHostName?: string;
  toolTitle: string;
  toolTitleMessage?: HostMessage;
  toolKind: ToolKind;
  locations: BotWorkRequestLocation[];
  rawInput?: string;
  permission?: PermissionRequest;
  permissionResult?: BotWorkPermissionResult;
  reason?: string;
  /** The Bot whose work asks, where that is not the chat's own. */
  askedBy?: AskingBot;
  /** The request as the work's own session shows it: a permission, a question, a plan or a form. */
  step?: ThreadEntry;
  after?: string;
}

export function botWorkRequestWaits(entry: BotWorkRequestEntry): boolean {
  return entry.permission !== undefined &&
    entry.permissionResult === undefined &&
    entry.permission.resolvedOptionId === undefined;
}

export function botWorkRequestTitle(entry: BotWorkRequestEntry, shown: string): string {
  let perm: PermissionRequest | undefined = entry.permission;
  if (perm === undefined && entry.toolTitle.length > 0) {
    perm = {
      requestId: entry.id,
      sessionId: entry.workSessionId,
      actionKind: entry.toolKind === 'execute' ? 'execute' : (entry.toolKind === 'edit' ? 'edit' : 'review'),
      title: entry.toolTitle,
      titleMessage: entry.toolTitleMessage,
      toolKind: entry.toolKind,
      summary: '',
      options: [],
    };
  }
  const title = perm !== undefined ? approvalToolTitle(perm, shown) : undefined;
  if (title !== undefined) return title;
  return entry.toolTitle.length > 0 ? wordedText(entry.toolTitleMessage, entry.toolTitle, shown) : entry.workSessionTitle;
}

export interface BotChannelReplyAsk {
  senderLabel?: string;
  text: string;
}

export type ChannelFileKind = 'image' | 'file';
export type BotReplyFileProblem = 'unsupported' | 'missing' | 'changed';

export interface BotReplyFile {
  name: string;
  size: number;
  kind: ChannelFileKind;
  problem?: BotReplyFileProblem;
}

export type BotChannelReplyState = 'waiting' | 'sent' | 'kept' | 'failed';
export type BotChannelReplySentBy = 'auto' | 'owner';

export interface BotChannelReplyEntry {
  id: string;
  botId: string;
  replyId: string;
  channelKey: string;
  channelTitle: string;
  chatTitle?: string;
  sendAs?: string;
  ask?: BotChannelReplyAsk;
  body: string;
  files?: BotReplyFile[];
  state: BotChannelReplyState;
  report?: boolean;
  by?: BotChannelReplySentBy;
  tookMs?: number;
  at?: number;
  edited?: boolean;
  error?: string;
  after?: string;
}

export interface BotReceiptJob {
  requestId: string;
  title: string;
  agentId: string;
  targetHostId?: string | null;
  targetHostName: string;
  projectPath: string;
  projectName: string;
  workspace?: boolean;
  branch?: string;
  level?: BotGrantLevel;
  sessionId?: string;
  status: BotRequestStatus;
  waitsFor?: string;
  reassignedTo?: BotReassignRef;
  reassignedFrom?: BotReassignRef;
  routingReason?: string;
  deliverables?: BotDeliverable[];
}

export interface BotReceiptEntry {
  id: string;
  botId: string;
  jobs: BotReceiptJob[];
  after?: string;
}

export interface BotNoticeEntry {
  id: string;
  botId: string;
  requestId: string;
  sourceKind: BotRequestSourceKind;
  sourceLabel: string;
  channelKey?: string;
  senderLabel?: string;
  asked: string;
  externalUrl?: string;
  job: BotReceiptJob;
  after?: string;
}

export type BotEventKind = 'paused' | 'resumed';

export interface BotEventEntry {
  id: string;
  botId: string;
  botName: string;
  event: BotEventKind;
  at: number;
  after?: string;
}

export interface BotDeliveryEntry {
  id: string;
  botId: string;
  requestId: string;
  title: string;
  projectName: string;
  projectPath: string;
  targetHostId?: string | null;
  branch?: string;
  sessionId?: string;
  delivery: BotDelivery;
  after?: string;
  deliverables?: BotDeliverable[];
}
