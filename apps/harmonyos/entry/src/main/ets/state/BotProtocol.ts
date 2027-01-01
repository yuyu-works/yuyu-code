// Pure TypeScript wire decoders & encoders for Kettu Bots RPCs and live events.
// Mirrors YuyuKit/BotTypes.swift and YuyuKit/HostClient+Bots.swift.

import { parseClippedDetails } from './PermissionDetails';
import type {
  ModelChoiceOptionEntry,
  BotAuthorizedFolder,
  BotAuthorizedHost,
  BotAuthorizedProject,
  BotAvatar,
  BotAvatarCrop,
  BotAvatarPack,
  BotAvatarPalette,
  BotAvatarStateFiles,
  BotChangeAction,
  BotChangeCardFields,
  BotChangeEntry,
  BotChangeOutcome,
  BotChangeOutcomeKind,
  BotChanges,
  BotChannelBinding,
  BotChannelHold,
  BotChannelBindingPatch,
  BotChannelCapabilities,
  BotChannelConfig,
  BotChannelConfigPatch,
  BotChannelConnectionSpec,
  BotChannelConnectionState,
  BotChannelConnectionView,
  BotChannelGroupAsk,
  BotChannelGroupState,
  BotChannelGroupView,
  BotChannelIdentity,
  BotChannelMode,
  BotChannelOwner,
  BotChannelOwnerIdentity,
  BotChannelProject,
  BotChannelReplyAsk,
  BotChannelReplyEntry,
  BotReplyFile,
  BotReplyFileProblem,
  ChannelFileKind,
  BotChannelReplySentBy,
  BotChannelReplyState,
  BotChannelReplyWait,
  BotChannelsConfig,
  BotChannelTestResult,
  BotChannelView,
  BotChat,
  BotChatChannel,
  BotChatKind,
  BotChatPage,
  BotChatPageCursor,
  BotChatPageMark,
  BotChatsResult,
  BotChatStart,
  BotCheckFolderResult,
  BotCollab,
  BotCreatedBy,
  BotCreatedByKind,
  BotDeliverable,
  BotDeliverableArtifact,
  BotDeliverableArtifactType,
  BotDeliverableFile,
  BotDelivery,
  BotDeliveryCheck,
  BotDeliveryChoice,
  BotDeliveryEntry,
  BotDeliveryStep,
  BotDeliveryStepKind,
  BotDeliveryStepState,
  BotDispatchEntry,
  BotDispatchParams,
  BotDraft,
  BotEventEntry,
  BotEventKind,
  BotExportResult,
  BotFolderAccess,
  BotGrant,
  BotGrantAsk,
  BotGrantLevel,
  BotGrantMcpTool,
  BotGrantSshAsk,
  BotHandoffAsk,
  BotHandoffDispatchRef,
  BotHandoffEntry,
  BotHandoffStatus,
  BotHandoffView,
  BotHandoffViewStatus,
  BotHostAgent,
  BotHostLoad,
  BotHostProject,
  BotHostProjectMode,
  BotHostTarget,
  BotLimits,
  BotList,
  BotMemoryProposal,
  BotNewChatResult,
  BotNoticeEntry,
  BotNotify,
  BotPairingCode,
  BotPausedCall,
  BotPausedCallSource,
  BotPersonalState,
  BotProposerInfo,
  BotReassignParams,
  BotReassignRef,
  BotReassignResult,
  BotReceiptEntry,
  BotReceiptJob,
  BotRequest,
  BotRequestSource,
  BotRequestStatus,
  BotRoutineSchedule,
  BotRoutineSummary,
  BotRoutingMode,
  BotRoutingProfile,
  BotRoutingTarget,
  BotSendMainResult,
  BotSessionRef,
  BotSessionSpend,
  BotSpaceList,
  BotSpend,
  BotSpendCost,
  BotSshAccessCurrent,
  BotSshAccessEntry,
  BotSshAccessOutcome,
  BotSshGrantLevel,
  BotStatus,
  BotRegistrationStatus,
  BotTargetAccessEntry,
  BotTargetAccessOutcome,
  BotTargetAccessProjectItem,
  BotToolItem,
  BotToolKind,
  BotTargetRef,
  BotView,
  BotWebhook,
  BotWebhookAnswerStatus,
  BotWebhookAuthMode,
  BotWebhookCallbackState,
  BotWebhookCause,
  BotWebhookDelivery,
  BotWebhookDeliveryOutcome,
  BotWebhookInput,
  BotWebhookSecretResult,
  BotWorkModel,
  BotWorkPermissionResult,
  BotWorkRequestEntry,
  BotWorkRequestLocation,
  BotWorkspaceEntry,
  BotWorkspaceFileContent,
  BotWorkspaceList,
  BotWorkspaceMediaFile,
  ConfigChoice,
  FromDevice,
  ManagedSshServer,
  ManagedSshServerTier,
  PermissionOption,
  PermissionRequest,
  PermissionScope,
  PermissionScopeLevel,
  PluginSetting,
  FromHandoff,
  SessionConfig,
  SshVaultSnapshot,
  ToolKind,
} from '../../../../../yuyu_kit/src/main/ets/index';
import {
  BOT_MAX_DELIVERABLES,
  hasUnknownBotGrantKeys,
  BOT_REASSIGN_PROMPT_CHARS,
  BOT_REASSIGN_RULE_NOTE_CHARS,
  BOT_ROUTING_EXAMPLE_CHARS,
  BOT_ROUTING_MAX_EXAMPLES,
  BOT_ROUTING_MAX_SPECIALTIES,
  BOT_ROUTING_PATH_CHARS,
  BOT_ROUTING_REASON_CHARS,
  BOT_ROUTING_SPECIALTY_CHARS,
  cleanBotWebhookAuthHeader,
  hostMessage,
  isBotAvatarLookId,
  isBotDeliverableArtifactType,
  isBotGrantLevel,
  isBotId,
  isBotRoutingMode,
  isBotWebhookAuthMode,
  parseHostMessage,
  parseMcpToolRef,
  parsePendingConfig,
  parsePermissionRisk,
  parsePermissionRuleMeta,
  hasOtherRequestContent, parseRequestTexts,
  permissionCommandOf,
} from '../../../../../yuyu_kit/src/main/ets/index';

function isBotAvatarPalette(value: string): value is BotAvatarPalette {
  return value === 'fox' || value === 'slate' || value === 'sage' || value === 'indigo' ||
    value === 'amber' || value === 'rose' || value === 'cyan' || value === 'plum';
}

function defaultBotAvatar(): BotAvatar {
  return { kind: 'preset', preset: 'fox', palette: 'fox' };
}

function standardBotChannelConfig(): BotChannelConfig {
  return {
    enabled: false,
    defaultBotId: null,
    ownerIds: [],
    allowGroupMention: false,
    allowedChatIds: [],
  };
}

function standardPermissionScope(): PermissionScope {
  return { level: 'read', web: false };
}

function standardBotLimits(): BotLimits {
  return {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  };
}

import { parsePluginSettingEntry } from './MarketplaceProtocol';

type WireObj = Record<string, unknown>;

export interface AgentStartOptions extends ModelChoiceOptionEntry {
  remembered?: Record<string, string | boolean>;
  startMode?: string;
}

function asObj(value: unknown): WireObj | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WireObj : undefined;
}

function asArr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback: string = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function optStr(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function num(value: unknown, fallback: number = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function bool(value: unknown, fallback: boolean = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function optBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function strArray(value: unknown): string[] {
  const out: string[] = [];
  for (const item of asArr(value)) {
    if (typeof item === 'string') out.push(item);
  }
  return out;
}

function strMap(value: unknown): Record<string, string> {
  const raw = asObj(value);
  const out: Record<string, string> = {};
  if (raw === undefined) return out;
  for (const key of Object.keys(raw)) {
    const v = raw[key];
    if (typeof v === 'string') out[key] = v;
  }
  return out;
}

export function parseBotAvatar(value: unknown): BotAvatar {
  const raw = asObj(value);
  if (raw === undefined) return defaultBotAvatar();
  const kind = str(raw.kind, 'preset');
  const rawPal = str(raw.palette, 'fox');
  const palette: BotAvatarPalette = isBotAvatarPalette(rawPal) ? rawPal : 'fox';
  if (kind === 'monogram') {
    return { kind: 'monogram', text: str(raw.text, 'B'), palette };
  }
  if (kind === 'image') {
    const cropRaw = asObj(raw.crop);
    let crop: BotAvatarCrop | undefined;
    if (cropRaw !== undefined) {
      crop = { x: num(cropRaw.x, 0), y: num(cropRaw.y, 0), scale: num(cropRaw.scale, 1) };
    }
    return { kind: 'image', file: str(raw.file, ''), crop };
  }
  if (kind === 'pack') {
    const pack: BotAvatarPack = {
      packId: str(raw.packId, ''),
      avatarId: str(raw.avatarId, ''),
      mode: raw.mode === 'tinted' ? 'tinted' : 'fullBleed',
    };
    const states = asObj(raw.stateFiles);
    if (states !== undefined) {
      const files: BotAvatarStateFiles = {};
      if (typeof states.idle === 'string') files.idle = states.idle;
      if (typeof states.working === 'string') files.working = states.working;
      if (typeof states.needs === 'string') files.needs = states.needs;
      if (typeof states.paused === 'string') files.paused = states.paused;
      if (typeof states.done === 'string') files.done = states.done;
      pack.stateFiles = files;
    }
    if (typeof raw.rigFile === 'string') pack.rigFile = raw.rigFile;
    if (Array.isArray(raw.rigAssets)) {
      pack.rigAssets = raw.rigAssets.filter((file: unknown): boolean => typeof file === 'string') as string[];
    }
    const packed: BotAvatar = { kind: 'pack', file: str(raw.file, '') || str(states?.idle, ''), pack };
    if (isBotAvatarPalette(rawPal) && raw.palette !== undefined) packed.palette = rawPal;
    return packed;
  }
  const avatar: BotAvatar = { kind: 'preset', preset: str(raw.preset, 'fox'), palette };
  // One that is not an id is dropped, as the host drops it, rather than the whole avatar.
  const set = str(raw.set);
  if (isBotAvatarLookId(set)) avatar.set = set;
  const outfit = str(raw.outfit);
  if (isBotAvatarLookId(outfit)) avatar.outfit = outfit;
  return avatar;
}

export function parsePermissionScope(value: unknown): PermissionScope {
  const raw = asObj(value);
  if (raw === undefined) return standardPermissionScope();
  const rawLevel = str(raw.level, 'read');
  const level: PermissionScopeLevel =
    rawLevel === 'edit' || rawLevel === 'commands' ? rawLevel : 'read';
  return { level, web: bool(raw.web, false) };
}

function parseOptionalLimit(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value);
  }
  return null;
}

export function parseBotLimits(value: unknown): BotLimits {
  const raw = asObj(value);
  if (raw === undefined) return standardBotLimits();
  const parsed: BotLimits = {
    maxConcurrent: parseOptionalLimit(raw.maxConcurrent),
    maxDaily: parseOptionalLimit(raw.maxDaily),
    timeLimitMinutes: parseOptionalLimit(raw.timeLimitMinutes),
    maxUnattendedRounds: parseOptionalLimit(raw.maxUnattendedRounds),
  };
  if (raw.inactivityLimitMinutes !== undefined) {
    parsed.inactivityLimitMinutes = parseOptionalLimit(raw.inactivityLimitMinutes);
  }
  return parsed;
}

function parseBotStatus(value: unknown, paused: boolean): BotStatus {
  const s = str(value);
  if (s === 'needs_you' || s === 'running' || s === 'paused' || s === 'idle') return s;
  return paused ? 'paused' : 'idle';
}

function parseChannelState(value: unknown): BotChannelConnectionState {
  const s = str(value);
  if (s === 'off' || s === 'connecting' || s === 'connected' || s === 'reconnecting' || s === 'error') {
    return s;
  }
  return 'off';
}

export function parseBotPairingCode(value: unknown): BotPairingCode | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const code = str(raw.code);
  if (code.length === 0) return undefined;
  return { code, expiresAt: num(raw.expiresAt, 0) };
}

function parseGrantLevel(value: unknown, fallback: BotGrantLevel = 'read'): BotGrantLevel {
  const s = str(value);
  if (s === 'read' || s === 'write' || s === 'commands' || s === 'full') return s;
  return fallback;
}

function optGrantLevel(value: unknown): BotGrantLevel | undefined {
  const s = optStr(value);
  if (s === undefined) return undefined;
  return parseGrantLevel(s, 'read');
}

function strictOptGrantLevel(value: unknown): BotGrantLevel | undefined {
  if (typeof value === 'string' && isBotGrantLevel(value)) return value;
  return undefined;
}

function parseSshGrantLevel(value: unknown, fallback: BotSshGrantLevel = 'read'): BotSshGrantLevel {
  const s = str(value);
  if (s === 'read' || s === 'exec') return s;
  return fallback;
}

function parseFolderAccess(value: unknown, fallback: BotFolderAccess = 'read'): BotFolderAccess {
  return str(value) === 'write' ? 'write' : fallback;
}

function parseToolKind(value: unknown): ToolKind {
  const s = str(value);
  if (s === 'read' || s === 'edit' || s === 'delete' || s === 'move' || s === 'search' ||
    s === 'execute' || s === 'think' || s === 'fetch' || s === 'other') {
    return s;
  }
  return 'other';
}

function parseDevice(value: unknown): FromDevice | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const name = str(raw.name);
  if (id.length === 0 && name.length === 0) return undefined;
  return { id, name };
}

export function parsePluginSetting(value: unknown): PluginSetting | undefined {
  return parsePluginSettingEntry(value);
}

function parseBotAuthorizedFolders(value: unknown): BotAuthorizedFolder[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: BotAuthorizedFolder[] = [];
  for (const item of value) {
    const raw = asObj(item);
    if (raw === undefined) continue;
    const path = str(raw.path);
    if (path.length === 0) continue;
    out.push({
      path,
      name: optStr(raw.name),
      access: parseFolderAccess(raw.access, 'read'),
    });
  }
  return out;
}

export function parseBotGrant(value: unknown): BotGrant | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = str(raw.kind);
  if (kind === 'project') {
    return {
      kind: 'project',
      hostId: raw.hostId === null ? null : optStr(raw.hostId) ?? null,
      hostName: optStr(raw.hostName),
      path: str(raw.path),
      name: optStr(raw.name),
      level: parseGrantLevel(raw.level, 'read'),
    };
  }
  if (kind === 'folder') {
    return {
      kind: 'folder',
      hostId: raw.hostId === null ? null : optStr(raw.hostId) ?? null,
      hostName: optStr(raw.hostName),
      path: str(raw.path),
      name: optStr(raw.name),
      level: parseGrantLevel(raw.level, 'read'),
    };
  }
  if (kind === 'computer') {
    return {
      kind: 'computer',
      hostId: raw.hostId === null ? null : optStr(raw.hostId) ?? null,
      hostName: optStr(raw.hostName),
      level: parseGrantLevel(raw.level, 'read'),
    };
  }
  if (kind === 'ssh') {
    return {
      kind: 'ssh',
      serverId: str(raw.serverId),
      name: optStr(raw.name),
      level: parseSshGrantLevel(raw.level, 'read'),
    };
  }
  if (kind === 'mcp_tool') {
    const server = str(raw.server).trim();
    const tool = str(raw.tool).trim();
    if (server.length === 0 || tool.length === 0) return undefined;
    const rawGrantedAt = optNum(raw.grantedAt);
    const grant: BotGrantMcpTool = {
      kind: 'mcp_tool',
      server,
      tool,
      grantedAt: rawGrantedAt !== undefined && rawGrantedAt >= 0 ? Math.round(rawGrantedAt) : undefined,
    };
    return grant;
  }
  return undefined;
}

export function parseBotGrants(value: unknown): BotGrant[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: BotGrant[] = [];
  for (const item of value) {
    const parsed = parseBotGrant(item);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

export function parseManagedSshServer(value: unknown): ManagedSshServer | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const tier: ManagedSshServerTier = str(raw.tier) === 'production' ? 'production' : 'standard';
  return {
    id,
    alias: str(raw.alias),
    name: optStr(raw.name),
    host: str(raw.host),
    port: Math.round(num(raw.port, 22)),
    username: str(raw.username),
    groups: strArray(raw.groups),
    tier,
    note: str(raw.note),
    deletedAt: optNum(raw.deletedAt),
  };
}

export function parseSshVaultSnapshot(value: unknown): SshVaultSnapshot {
  const raw = asObj(value);
  if (raw === undefined) return { enabled: false, servers: [] };
  const servers: ManagedSshServer[] = [];
  for (const item of asArr(raw.servers)) {
    const parsed = parseManagedSshServer(item);
    if (parsed !== undefined) servers.push(parsed);
  }
  return {
    enabled: bool(raw.enabled, false),
    servers,
  };
}

export function parseBotCheckFolderResult(value: unknown): BotCheckFolderResult {
  const raw = asObj(value);
  if (raw !== undefined && raw.ok === true) {
    return {
      ok: true,
      path: str(raw.path),
      name: str(raw.name),
    };
  }
  return {
    ok: false,
    code: str(raw?.code, 'check_failed'),
    reason: str(raw?.reason),
  };
}

function parseBotChannelProject(value: unknown): BotChannelProject | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const path = str(raw.path);
  if (path.length === 0) return undefined;
  return {
    hostId: raw.hostId === null ? null : optStr(raw.hostId) ?? null,
    path,
    name: str(raw.name),
  };
}

function parseBotChatStart(value: unknown): BotChatStart | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const start: BotChatStart = {};
  const agentId = optStr(raw.agentId);
  const model = optStr(raw.model);
  const effort = optStr(raw.effort);
  const mode = optStr(raw.mode);
  if (agentId !== undefined) start.agentId = agentId;
  if (model !== undefined) start.model = model;
  if (effort !== undefined) start.effort = effort;
  if (mode !== undefined) start.mode = mode;
  return start;
}

function parseBotChatChannel(value: unknown): BotChatChannel | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const channelKey = str(raw.channelKey);
  const chatId = str(raw.chatId);
  if (channelKey.length === 0 && chatId.length === 0) return undefined;
  return {
    channelKey,
    connectionId: optStr(raw.connectionId),
    chatId,
    topicId: optStr(raw.topicId),
    chatTitle: optStr(raw.chatTitle),
    direct: optBool(raw.direct),
  };
}

export function parseBotChat(value: unknown): BotChat | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const rawKind = str(raw.kind, 'user');
  const kind: BotChatKind = rawKind === 'main' || rawKind === 'channel' ? rawKind : 'user';
  return {
    id,
    kind,
    sessionId: optStr(raw.sessionId),
    titleManuallySet: optBool(raw.titleManuallySet),
    title: str(raw.title),
    archived: bool(raw.archived, false),
    createdAt: num(raw.createdAt, 0),
    updatedAt: num(raw.updatedAt, 0),
    level: optGrantLevel(raw.level),
    channel: parseBotChatChannel(raw.channel),
  };
}

function parseBotChats(value: unknown): BotChat[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: BotChat[] = [];
  for (const item of value) {
    const parsed = parseBotChat(item);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

function parseBotChatPageCursor(value: unknown): BotChatPageCursor | null | undefined {
  if (value === null || value === undefined) return null;
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const at = optNum(raw.at);
  const id = optStr(raw.id);
  if (at === undefined || id === undefined || id.length === 0) return undefined;
  return { at, id };
}

function parseBotChatPageMark(value: unknown): BotChatPageMark | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const total = optNum(raw.total);
  if (total === undefined || total < 0 || Math.floor(total) !== total) return undefined;
  const before = parseBotChatPageCursor(raw.before);
  if (before === undefined) return undefined;
  return { total, before };
}

function parseBotChatPage(value: unknown): BotChatPage | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const open = parseBotChatPageMark(raw.open);
  const archived = parseBotChatPageMark(raw.archived);
  if (open === undefined || archived === undefined) return undefined;
  if (!Array.isArray(raw.removed)) return undefined;
  const removed: string[] = [];
  for (let i = 0; i < raw.removed.length; i++) {
    const item = raw.removed[i];
    if (typeof item !== 'string') return undefined;
    removed.push(item);
  }
  return { open, archived, removed };
}

export function parseBotChatsResult(value: unknown): BotChatsResult | undefined {
  const raw = asObj(value);
  if (raw === undefined || !Array.isArray(raw.chats)) return undefined;
  const chats: BotChat[] = [];
  for (let i = 0; i < raw.chats.length; i++) {
    const parsed = parseBotChat(raw.chats[i]);
    if (parsed === undefined) return undefined;
    chats.push(parsed);
  }
  const before = parseBotChatPageCursor(raw.before);
  if (before === undefined) return undefined;
  return { chats, before };
}

export function parseBotNewChatResult(value: unknown, hostId: string): BotNewChatResult | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const chatId = str(raw.chatId);
  const bot = parseBotView(raw.bot, hostId);
  if (chatId.length === 0 || bot === undefined) return undefined;
  return { chatId, bot };
}

function parseBotNotify(value: unknown): BotNotify | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  return {
    waiting: bool(raw.waiting, true),
    done: bool(raw.done, true),
    failed: bool(raw.failed, true),
  };
}

function parseBotCollab(value: unknown): BotCollab | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  return {
    acceptHandoffs: bool(raw.acceptHandoffs, true),
    isPrivate: bool(raw.private, false),
    exceptions: strArray(raw.exceptions),
  };
}

function normalizeRoutingList(raw: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.replace(/\s+/g, ' ').trim().slice(0, maxChars);
    if (clean.length === 0) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function parseBotRoutingProfile(value: unknown): BotRoutingProfile | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  let defaultTarget: BotRoutingTarget | null = null;
  const rawTarget = asObj(raw.defaultTarget);
  if (rawTarget !== undefined) {
    const projectPath = str(rawTarget.projectPath).trim();
    if (projectPath.length > 0 && projectPath.length <= BOT_ROUTING_PATH_CHARS && !projectPath.includes('\0')) {
      const hostId = rawTarget.hostId === null
        ? null
        : (typeof rawTarget.hostId === 'string' && rawTarget.hostId.trim().length > 0
          ? rawTarget.hostId.trim().slice(0, 128)
          : null);
      defaultTarget = { hostId, projectPath };
    }
  }
  return {
    acceptAutoRoute: raw.acceptAutoRoute !== false,
    specialties: normalizeRoutingList(raw.specialties, BOT_ROUTING_MAX_SPECIALTIES, BOT_ROUTING_SPECIALTY_CHARS),
    examples: normalizeRoutingList(raw.examples, BOT_ROUTING_MAX_EXAMPLES, BOT_ROUTING_EXAMPLE_CHARS),
    defaultTarget,
  };
}

export function parseBotReassignRef(value: unknown): BotReassignRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = str(raw.kind);
  if (kind !== 'bot' && kind !== 'self') return undefined;
  const botId = str(raw.botId).trim();
  if (!isBotId(botId)) return undefined;
  const atRaw = optNum(raw.at);
  const at = atRaw !== undefined && atRaw > 0 ? atRaw : 0;
  const botName = optStr(raw.botName)?.trim();
  const requestId = optStr(raw.requestId)?.trim();
  const handoffId = optStr(raw.handoffId)?.trim();
  const ref: BotReassignRef = { kind, botId, at };
  if (botName !== undefined && botName.length > 0) ref.botName = botName;
  if (requestId !== undefined && requestId.length > 0) ref.requestId = requestId;
  if (handoffId !== undefined && handoffId.length > 0) ref.handoffId = handoffId;
  return ref;
}

/** Whether a path stays inside the Bot's space it is read from. */
function isBotSpacePath(path: string): boolean {
  if (path.length === 0 || path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').every((part: string): boolean => part !== '' && part !== '.' && part !== '..');
}

export function parseBotDeliverable(value: unknown): BotDeliverable | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = str(raw.kind);
  if (kind === 'artifact') {
    const artifactId = str(raw.artifactId).trim();
    const title = str(raw.title).trim();
    if (artifactId.length === 0) return undefined;
    const rawType = str(raw.artifactType, 'page');
    const artifactType: BotDeliverableArtifactType = isBotDeliverableArtifactType(rawType) ? rawType : 'page';
    const rawVer = optNum(raw.version);
    const version = rawVer !== undefined && rawVer >= 1 ? Math.round(rawVer) : 1;
    const art: BotDeliverableArtifact = {
      kind: 'artifact',
      artifactId,
      version,
      title: title.length > 0 ? title : artifactId,
      artifactType,
      hostId: raw.hostId === null ? null : (optStr(raw.hostId)?.trim() || null),
      projectPath: str(raw.projectPath),
    };
    const bytes = optNum(raw.bytes);
    if (bytes !== undefined && bytes >= 0) art.bytes = Math.round(bytes);
    const summary = optStr(raw.summary)?.trim();
    if (summary !== undefined && summary.length > 0) art.summary = summary;
    return art;
  }
  if (kind === 'file') {
    const name = str(raw.name).trim();
    const relativePath = str(raw.relativePath).trim();
    if (!isBotSpacePath(relativePath)) return undefined;
    const fallbackName = relativePath.split('/').pop() ?? 'file';
    const file: BotDeliverableFile = {
      kind: 'file',
      name: name.length > 0 ? name : fallbackName,
      relativePath,
      bytes: Math.max(0, Math.round(num(raw.bytes, 0))),
      mimeType: raw.mimeType === null ? null : optStr(raw.mimeType) ?? null,
      hostId: raw.hostId === null ? null : (optStr(raw.hostId)?.trim() || null),
    };
    const botId = optStr(raw.botId)?.trim();
    if (botId !== undefined && botId.length > 0) file.botId = botId;
    return file;
  }
  if (kind === 'code_change') {
    const requestId = str(raw.requestId).trim();
    if (requestId.length === 0) return undefined;
    return { kind: 'code_change', requestId };
  }
  return undefined;
}

export function parseBotDeliverables(value: unknown): BotDeliverable[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const byKey = new Map<string, BotDeliverable>();
  for (const item of value) {
    const parsed = parseBotDeliverable(item);
    if (parsed === undefined) continue;
    if (parsed.kind === 'artifact') {
      const key = `artifact:${parsed.hostId ?? ''}:${parsed.artifactId}`;
      const prev = byKey.get(key);
      if (prev === undefined || prev.kind !== 'artifact' || parsed.version >= prev.version) {
        byKey.delete(key);
        byKey.set(key, parsed);
      }
      continue;
    }
    if (parsed.kind === 'file') {
      const key = `file:${parsed.hostId ?? ''}:${parsed.relativePath}`;
      byKey.delete(key);
      byKey.set(key, parsed);
      continue;
    }
    const key = `code_change:${parsed.requestId}`;
    byKey.delete(key);
    byKey.set(key, parsed);
  }
  return Array.from(byKey.values()).slice(0, BOT_MAX_DELIVERABLES);
}

/** The result of a job handed to a Bot, which its computer adds to the chat as a message from it. */
export function parseFromHandoff(value: unknown): FromHandoff | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const botId = str(raw.botId);
  const status = str(raw.status);
  if (id.length === 0 || botId.length === 0 || (status !== 'completed' && status !== 'failed')) return undefined;
  const files: WireObj[] = asArr(raw.files).map((item: unknown): WireObj => {
    const file = asObj(item);
    return { kind: 'file', name: file?.name, relativePath: file?.path, bytes: file?.bytes, hostId: null };
  });
  const result: FromHandoff = {
    id,
    botId,
    name: str(raw.name),
    title: str(raw.title),
    failed: status === 'failed',
    result: str(raw.result),
    tookMs: Math.max(0, num(raw.tookMs, 0)),
    deliverables: parseBotDeliverables(raw.deliverables) ?? parseBotDeliverables(files) ?? [],
  };
  if (asObj(raw.avatar) !== undefined) result.avatar = parseBotAvatar(raw.avatar);
  const reply = asObj(raw.replySuggestion);
  if (str(reply?.text).length > 0 && typeof reply?.rest === 'string') {
    result.reply = { label: str(reply?.label), text: str(reply?.text), rest: reply.rest };
  }
  return result;
}

export function parseBotPersonalState(value: unknown): BotPersonalState | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  let personalBotId: string | null = null;
  if (typeof raw.personalBotId === 'string' && isBotId(raw.personalBotId)) {
    personalBotId = raw.personalBotId;
  }
  const rawMode = optStr(raw.routingMode);
  const routingMode: BotRoutingMode = isBotRoutingMode(rawMode) ? rawMode : 'auto';
  return { personalBotId, routingMode };
}

/** The order a host keeps of its Bots, or undefined where it sends none. */
export function parseBotOrder(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const order: string[] = [];
  for (const id of value) {
    if (typeof id === 'string') order.push(id);
  }
  return order;
}

function cleanRoutingReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length === 0) return undefined;
  return clean.slice(0, BOT_ROUTING_REASON_CHARS);
}

export function parseBotReassignResult(value: unknown, hostId: string): BotReassignResult | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const previousRequestId = optStr(raw.previousRequestId);
  const previousHandoffId = optStr(raw.previousHandoffId);
  const request = raw.request !== undefined ? parseBotRequest(raw.request, hostId) : undefined;
  const handoff = raw.handoff !== undefined ? parseBotHandoffView(raw.handoff) : undefined;
  const originalPromptUnavailable = raw.originalPromptUnavailable === true ? true : undefined;
  const rememberedMemoryId = typeof raw.rememberedMemoryId === 'string' && raw.rememberedMemoryId.length > 0
    ? raw.rememberedMemoryId
    : null;
  return {
    previousRequestId,
    previousHandoffId,
    request,
    handoff,
    originalPromptUnavailable,
    rememberedMemoryId,
  };
}

function parseBotCreatedBy(value: unknown): BotCreatedBy | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const rawKind = str(raw.kind, 'user');
  const kind: BotCreatedByKind = rawKind === 'bot' || rawKind === 'session' ? rawKind : 'user';
  return {
    kind,
    at: num(raw.at, 0),
    botId: optStr(raw.botId),
    botName: optStr(raw.botName),
    sessionId: optStr(raw.sessionId),
    sessionTitle: optStr(raw.sessionTitle),
    request: optStr(raw.request),
  };
}

function parseBotProposerInfo(value: unknown): BotProposerInfo | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  let widerGrantIndices: number[] | undefined;
  if (Array.isArray(raw.widerGrantIndices)) {
    widerGrantIndices = [];
    for (const item of raw.widerGrantIndices) {
      if (typeof item === 'number' && Number.isFinite(item)) widerGrantIndices.push(Math.round(item));
    }
  }
  return {
    botId: optStr(raw.botId),
    botName: optStr(raw.botName),
    avatar: raw.avatar !== undefined && raw.avatar !== null ? parseBotAvatar(raw.avatar) : undefined,
    widerGrantIndices,
    createdBy: parseBotCreatedBy(raw.createdBy),
  };
}

function parseBotHandoffView(value: unknown): BotHandoffView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const rawStatus = str(raw.status, 'running');
  const status: BotHandoffViewStatus =
    rawStatus === 'completed' || rawStatus === 'failed' ? rawStatus : 'running';
  return {
    id,
    fromBotId: optStr(raw.fromBotId),
    toBotId: str(raw.toBotId),
    fromSessionId: str(raw.fromSessionId),
    entryId: optStr(raw.entryId),
    title: str(raw.title),
    chain: strArray(raw.chain),
    status,
    createdAt: num(raw.createdAt, 0),
    endedAt: optNum(raw.endedAt),
    summary: optStr(raw.summary),
    error: optStr(raw.error),
    reassignedTo: parseBotReassignRef(raw.reassignedTo),
    reassignedFrom: parseBotReassignRef(raw.reassignedFrom),
    deliverables: parseBotDeliverables(raw.deliverables),
    routingReason: cleanRoutingReason(raw.routingReason),
    targetHostId: raw.targetHostId === null ? null : optStr(raw.targetHostId),
    targetHostName: optStr(raw.targetHostName),
    projectPath: typeof raw.projectPath === 'string' ? raw.projectPath : undefined,
    projectName: optStr(raw.projectName),
    workspace: optBool(raw.workspace),
    originalPromptUnavailable: raw.originalPromptUnavailable === true ? true : undefined,
  };
}

function parseBotGrantAsk(value: unknown): BotGrantAsk | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const sessionId = str(raw.sessionId);
  const entryId = str(raw.entryId);
  if (sessionId.length === 0 || entryId.length === 0) return undefined;
  let ssh: BotGrantSshAsk | undefined;
  const rawSsh = asObj(raw.ssh);
  if (rawSsh !== undefined) {
    ssh = {
      alias: str(rawSsh.alias),
      level: parseSshGrantLevel(rawSsh.level, 'read'),
    };
  }
  return {
    id: `${sessionId}:${entryId}`,
    sessionId,
    entryId,
    projectName: optStr(raw.projectName),
    hostName: str(raw.hostName),
    level: parseGrantLevel(raw.level, 'read'),
    expiresAt: num(raw.expiresAt, 0),
    registerProjectOnly: optBool(raw.registerProjectOnly),
    unregisterProjectOnly: optBool(raw.unregisterProjectOnly),
    ssh,
  };
}

function parseBotChannelReplyWait(value: unknown): BotChannelReplyWait | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  return {
    id,
    chatId: str(raw.chatId),
    sessionId: str(raw.sessionId),
    entryId: str(raw.entryId),
    channelKey: str(raw.channelKey),
    chatTitle: str(raw.chatTitle),
    createdAt: num(raw.createdAt, 0),
  };
}

function parseBotPausedCall(value: unknown): BotPausedCall | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const source: BotPausedCallSource = str(raw.source) === 'webhook' ? 'webhook' : 'channel';
  return {
    id,
    at: num(raw.at, 0),
    source,
    channelKey: optStr(raw.channelKey),
    title: str(raw.title),
    chatTitle: optStr(raw.chatTitle),
    text: str(raw.text),
  };
}

function parseBotDeliveryStep(value: unknown): BotDeliveryStep | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const rawKind = str(raw.kind, 'push');
  const kind: BotDeliveryStepKind =
    rawKind === 'push' || rawKind === 'pr' || rawKind === 'ci' || rawKind === 'merge' || rawKind === 'cleanup'
      ? rawKind : 'push';
  const rawState = str(raw.state, 'todo');
  const state: BotDeliveryStepState =
    rawState === 'todo' || rawState === 'running' || rawState === 'done' || rawState === 'failed'
      ? rawState : 'todo';
  return {
    kind,
    state,
    pr: optNum(raw.pr) !== undefined ? Math.round(num(raw.pr, 0)) : undefined,
    passed: optNum(raw.passed) !== undefined ? Math.round(num(raw.passed, 0)) : undefined,
    total: optNum(raw.total) !== undefined ? Math.round(num(raw.total, 0)) : undefined,
    into: optStr(raw.into),
  };
}

function parseBotDeliveryCheck(value: unknown): BotDeliveryCheck | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const name = str(raw.name);
  if (name.length === 0) return undefined;
  return {
    name,
    ok: bool(raw.ok, false),
    count: optNum(raw.count) !== undefined ? Math.round(num(raw.count, 0)) : undefined,
  };
}

export function parseBotDelivery(value: unknown): BotDelivery | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const checks: BotDeliveryCheck[] = [];
  for (const c of asArr(raw.checks)) {
    const parsed = parseBotDeliveryCheck(c);
    if (parsed !== undefined) checks.push(parsed);
  }
  const steps: BotDeliveryStep[] = [];
  for (const s of asArr(raw.steps)) {
    const parsed = parseBotDeliveryStep(s);
    if (parsed !== undefined) steps.push(parsed);
  }
  const rawChoice = optStr(raw.choice);
  const choice: BotDeliveryChoice | undefined =
    rawChoice === 'discard' || rawChoice === 'push_pr' || rawChoice === 'merge' ? rawChoice : undefined;
  return {
    summary: str(raw.summary),
    checks,
    checksMs: optNum(raw.checksMs),
    rule: optStr(raw.rule),
    steps,
    base: optStr(raw.base),
    branch: optStr(raw.branch),
    prUrl: optStr(raw.prUrl),
    added: optNum(raw.added) !== undefined ? Math.round(num(raw.added, 0)) : undefined,
    removed: optNum(raw.removed) !== undefined ? Math.round(num(raw.removed, 0)) : undefined,
    files: optNum(raw.files) !== undefined ? Math.round(num(raw.files, 0)) : undefined,
    held: optBool(raw.held),
    choice,
    cleanedAt: optNum(raw.cleanedAt),
    empty: optBool(raw.empty),
    stoppedAt: optNum(raw.stoppedAt),
    triaging: optBool(raw.triaging),
    passedAt: optNum(raw.passedAt),
    passedInChat: optBool(raw.passedInChat),
    reportedAt: num(raw.reportedAt, 0),
  };
}

function emptyBotDelivery(): BotDelivery {
  return { summary: '', checks: [], steps: [], empty: true, reportedAt: 0 };
}

function parseBotChannelConnectionSpec(value: unknown): BotChannelConnectionSpec | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const fields: PluginSetting[] = [];
  for (const f of asArr(raw.fields)) {
    const parsed = parsePluginSetting(f);
    if (parsed !== undefined) fields.push(parsed);
  }
  const ownerIdentity: BotChannelOwnerIdentity = str(raw.ownerIdentity) === 'platform' ? 'platform' : 'connection';
  const nounRaw = asObj(raw.noun);
  const helpRaw = asObj(raw.help);
  return {
    noun: nounRaw !== undefined ? strMap(nounRaw) : undefined,
    help: helpRaw !== undefined ? strMap(helpRaw) : undefined,
    fields,
    ownerIdentity,
  };
}

function parseBotChannelOwner(value: unknown): BotChannelOwner | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  return {
    id,
    label: str(raw.label, id),
    pairedAt: num(raw.pairedAt, 0),
  };
}

function parseBotChannelGroupView(value: unknown): BotChannelGroupView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const chatId = str(raw.chatId);
  if (chatId.length === 0) return undefined;
  const rawState = str(raw.state, 'asking');
  const state: BotChannelGroupState =
    rawState === 'joined' || rawState === 'declined' ? rawState : 'asking';
  let ask: BotChannelGroupAsk | undefined;
  const rawAsk = asObj(raw.ask);
  if (rawAsk !== undefined) {
    ask = {
      senderLabel: str(rawAsk.senderLabel),
      text: str(rawAsk.text),
      at: num(rawAsk.at, 0),
    };
  }
  return {
    chatId,
    title: str(raw.title),
    state,
    at: num(raw.at, 0),
    lastAt: optNum(raw.lastAt),
    ask,
  };
}

function parseBotChannelConnectionView(value: unknown): BotChannelConnectionView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const botId = str(raw.botId);
  if (id.length === 0 || botId.length === 0) return undefined;
  let identity: BotChannelIdentity | undefined;
  const rawIdentity = asObj(raw.identity);
  if (rawIdentity !== undefined) {
    identity = { id: str(rawIdentity.id), label: str(rawIdentity.label) };
  }
  const owners: BotChannelOwner[] = [];
  for (const o of asArr(raw.owners)) {
    const parsed = parseBotChannelOwner(o);
    if (parsed !== undefined) owners.push(parsed);
  }
  let groups: BotChannelGroupView[] | undefined;
  if (Array.isArray(raw.groups)) {
    groups = [];
    for (const g of raw.groups) {
      const parsed = parseBotChannelGroupView(g);
      if (parsed !== undefined) groups.push(parsed);
    }
  }
  return {
    id,
    botId,
    identity,
    fields: strMap(raw.fields),
    set: strArray(raw.set),
    active: bool(raw.active, false),
    state: parseChannelState(raw.state),
    detail: optStr(raw.detail),
    conflict: bool(raw.conflict, false),
    connectedAt: optNum(raw.connectedAt),
    owners,
    pairingCode: parseBotPairingCode(raw.pairingCode),
    groups,
  };
}

function parseBotWebhook(value: unknown): BotWebhook | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const maxLevel: BotGrantLevel = parseGrantLevel(raw.maxLevel, 'read');
  const rawAuthMode = optStr(raw.authMode);
  const authMode: BotWebhookAuthMode =
    rawAuthMode !== undefined && isBotWebhookAuthMode(rawAuthMode) ? rawAuthMode : 'signature';
  const authHeader = cleanBotWebhookAuthHeader(optStr(raw.authHeader));
  const createdAt = num(raw.createdAt, 0);
  return {
    id,
    name: str(raw.name),
    instruction: str(raw.instruction),
    maxLevel,
    callbackUrl: optStr(raw.callbackUrl),
    enabled: bool(raw.enabled, true),
    authMode,
    authHeader,
    project: parseBotChannelProject(raw.project),
    createdAt,
    secretAt: num(raw.secretAt, createdAt),
  };
}

function parseBotWebhookDelivery(value: unknown): BotWebhookDelivery | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const rawStatus = str(raw.status, 'rejected');
  const status: BotWebhookAnswerStatus =
    rawStatus === 'accepted' || rawStatus === 'invalid_signature' || rawStatus === 'rate_limited'
      ? rawStatus : 'rejected';
  const rawCause = optStr(raw.cause);
  let cause: BotWebhookCause | undefined;
  if (rawCause !== undefined) {
    cause = rawCause === 'no_secret' || rawCause === 'off' || rawCause === 'paused' ||
      rawCause === 'private' || rawCause === 'grant_gone' || rawCause === 'start_failed' ||
      rawCause === 'queue_full' ? rawCause : 'other';
  }
  const rawOutcome = optStr(raw.outcome);
  const outcome: BotWebhookDeliveryOutcome | undefined =
    rawOutcome === 'opened' || rawOutcome === 'joined' || rawOutcome === 'repeat' ? rawOutcome : undefined;
  const rawCallback = optStr(raw.callback);
  const callback: BotWebhookCallbackState | undefined =
    rawCallback === 'sent' || rawCallback === 'failed' ? rawCallback : undefined;
  return {
    id,
    webhookId: str(raw.webhookId),
    at: num(raw.at, 0),
    status,
    cause,
    reason: optStr(raw.reason),
    outcome,
    requestId: optStr(raw.requestId),
    callback,
  };
}

export function parseBotWebhookSecretResult(value: unknown, hostId: string): BotWebhookSecretResult | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const bot = parseBotView(raw.bot, hostId);
  const url = str(raw.url);
  const secret = str(raw.secret);
  if (bot === undefined || url.length === 0 || secret.length === 0) return undefined;
  return {
    bot,
    webhookId: optStr(raw.webhookId),
    url,
    secret,
  };
}

export function parseBotWorkspaceEntry(value: unknown): BotWorkspaceEntry | undefined {
  const obj = asObj(value);
  if (obj === undefined) return undefined;
  const name = str(obj.name);
  const path = str(obj.path);
  if (name.length === 0 || path.length === 0) return undefined;
  return {
    name,
    path,
    kind: str(obj.kind) === 'folder' ? 'folder' : 'file',
    size: Math.max(0, Math.round(num(obj.size, 0))),
    itemCount: optNum(obj.itemCount) !== undefined ? Math.round(num(obj.itemCount, 0)) : undefined,
    updatedAt: num(obj.updatedAt, 0),
  };
}

export function parseBotSpaceList(value: unknown, fallbackBotId: string = ''): BotSpaceList {
  const raw = asObj(value);
  if (raw === undefined) {
    return { botId: fallbackBotId, displayPath: '', totalBytes: 0, notes: [], inbox: [], temp: [] };
  }
  const mapEntries = (items: unknown): BotWorkspaceEntry[] => {
    const out: BotWorkspaceEntry[] = [];
    for (const item of asArr(items)) {
      const parsed = parseBotWorkspaceEntry(item);
      if (parsed !== undefined) out.push(parsed);
    }
    return out;
  };
  return {
    botId: str(raw.botId, fallbackBotId),
    displayPath: str(raw.displayPath),
    totalBytes: Math.max(0, Math.round(num(raw.totalBytes, 0))),
    notes: mapEntries(raw.notes),
    inbox: mapEntries(raw.inbox),
    temp: mapEntries(raw.temp),
  };
}

export function parseBotMemoryProposal(value: unknown): BotMemoryProposal | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const sessionId = str(raw.sessionId);
  const entryId = str(raw.entryId);
  if (sessionId.length === 0 || entryId.length === 0) return undefined;
  return {
    id: `${sessionId}:${entryId}`,
    sessionId,
    entryId,
    title: str(raw.title),
    description: str(raw.description),
    body: optStr(raw.body),
    bodyIncomplete: optBool(raw.bodyIncomplete),
    action: optStr(raw.action),
    targetTitle: optStr(raw.targetTitle),
    digest: optStr(raw.digest),
    createdAt: num(raw.createdAt, 0),
  };
}

export function parseBotMemoryProposals(value: unknown): BotMemoryProposal[] {
  const out: BotMemoryProposal[] = [];
  for (const item of asArr(value)) {
    const parsed = parseBotMemoryProposal(item);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

export function parseBotExportResult(value: unknown): BotExportResult | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const fileName = str(raw.fileName);
  const bytesBase64 = str(raw.bytes);
  if (fileName.length === 0 || bytesBase64.length === 0) return undefined;
  return { fileName, bytesBase64 };
}

function parseBotChannelBinding(value: unknown): BotChannelBinding | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const binding: BotChannelBinding = { enabled: bool(raw.enabled, false) };
  const replyMode = optStr(raw.replyMode);
  if (replyMode !== undefined) binding.replyMode = replyMode;
  const replyLength = optStr(raw.replyLength);
  if (replyLength !== undefined) binding.replyLength = replyLength;
  if (Array.isArray(raw.scope)) binding.scope = strArray(raw.scope);
  const rawMaxLevel = optGrantLevel(raw.maxLevel);
  if (rawMaxLevel !== undefined) {
    binding.maxLevel = rawMaxLevel;
  }
  const start = parseBotChatStart(raw.start);
  if (start !== undefined) binding.start = start;
  const project = parseBotChannelProject(raw.project);
  if (project !== undefined) binding.project = project;
  if (asObj(raw.access) !== undefined) {
    binding.choosesWhoAsks = true;
    binding.access = strMap(raw.access);
  }
  return binding;
}

function parseBotChannelConfig(value: unknown): BotChannelConfig {
  const raw = asObj(value);
  if (raw === undefined) return standardBotChannelConfig();
  return {
    enabled: bool(raw.enabled, false),
    defaultBotId: raw.defaultBotId === null ? null : optStr(raw.defaultBotId) ?? null,
    ownerIds: strArray(raw.ownerIds),
    allowGroupMention: bool(raw.allowGroupMention, false),
    allowedChatIds: strArray(raw.allowedChatIds),
  };
}

function parseBotChannelCapabilities(value: unknown): BotChannelCapabilities {
  const raw = asObj(value);
  if (raw === undefined) return {};
  const caps: BotChannelCapabilities = {};
  const direct = optBool(raw.direct);
  const group = optBool(raw.group);
  const pairing = optBool(raw.pairing);
  const scopes = optBool(raw.scopes);
  const sharedApp = optBool(raw.sharedApp);
  if (direct !== undefined) caps.direct = direct;
  if (group !== undefined) caps.group = group;
  if (pairing !== undefined) caps.pairing = pairing;
  if (Array.isArray(raw.replyModes)) caps.replyModes = strArray(raw.replyModes);
  if (scopes !== undefined) caps.scopes = scopes;
  if (sharedApp !== undefined) caps.sharedApp = sharedApp;
  return caps;
}

export function parseBotChannelView(value: unknown, hostId: string): BotChannelView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const channelKey = str(raw.channelKey);
  if (channelKey.length === 0) return undefined;
  const descRaw = asObj(raw.description);
  const rawMode = optStr(raw.mode);
  const mode: BotChannelMode | undefined =
    rawMode === 'connections' || rawMode === 'shared' || rawMode === 'legacy' ? rawMode : undefined;
  let connections: BotChannelConnectionView[] | undefined;
  if (Array.isArray(raw.connections)) {
    connections = [];
    for (const item of raw.connections) {
      const parsed = parseBotChannelConnectionView(item);
      if (parsed !== undefined) connections.push(parsed);
    }
  }
  const view: BotChannelView = {
    hostId,
    channelKey,
    pluginId: str(raw.pluginId),
    pluginName: str(raw.pluginName),
    pluginTitle: str(raw.pluginTitle),
    pluginIcon: optStr(raw.pluginIcon),
    channelId: str(raw.channelId),
    title: strMap(raw.title),
    description: descRaw !== undefined ? strMap(descRaw) : undefined,
    shortLabel: str(raw.shortLabel),
    capabilities: parseBotChannelCapabilities(raw.capabilities),
    howToAsk: str(raw.howToAsk),
    missingRequiredSettings: strArray(raw.missingRequiredSettings),
    config: parseBotChannelConfig(raw.config),
    state: parseChannelState(raw.state),
    detail: optStr(raw.detail),
    connectedAt: optNum(raw.connectedAt),
    pairingCode: parseBotPairingCode(raw.pairingCode),
    mode,
    connection: parseBotChannelConnectionSpec(raw.connection),
    connections,
    replyReview: optBool(raw.replyReview),
  };
  return view;
}

function parseBotTargetRefs(value: unknown): BotTargetRef[] {
  const out: BotTargetRef[] = [];
  for (const item of asArr(value)) {
    const raw = asObj(item);
    if (raw === undefined) continue;
    const projectPath = str(raw.projectPath);
    if (projectPath.length === 0) continue;
    out.push({
      hostId: raw.hostId === null ? null : optStr(raw.hostId),
      projectPath,
      projectName: optStr(raw.projectName),
    });
  }
  return out;
}

function parseBotAuthorizedHosts(value: unknown): BotAuthorizedHost[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: BotAuthorizedHost[] = [];
  for (const item of value) {
    const raw = asObj(item);
    if (raw === undefined) continue;
    const rawMode = str(raw.projectMode, 'selected_projects');
    const projectMode: BotHostProjectMode = rawMode === 'all_projects' ? 'all_projects' : 'selected_projects';
    const projects: BotAuthorizedProject[] = [];
    for (const p of asArr(raw.projects)) {
      const po = asObj(p);
      if (po === undefined) continue;
      const path = str(po.path);
      if (path.length === 0) continue;
      projects.push({ path, name: optStr(po.name) });
    }
    out.push({
      hostId: raw.hostId === null ? null : optStr(raw.hostId) ?? null,
      hostName: optStr(raw.hostName),
      projectMode,
      projects,
      extraFolders: parseBotAuthorizedFolders(raw.extraFolders),
    });
  }
  return out;
}

export function parseBotWorkModel(value: unknown): BotWorkModel | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const agentId = str(raw.agentId).trim();
  if (agentId.length === 0) return undefined;
  const model = optStr(raw.model);
  const effort = optStr(raw.effort);
  const parsed: BotWorkModel = {
    agentId,
    model: model !== undefined && model.length > 0 ? model : null,
    effort: effort !== undefined && effort.length > 0 ? effort : null,
  };
  return parsed;
}

export interface BotSpendRequestParams {
  botId: string;
  from: number;
  to: number;
}

export function buildBotSpendParams(botId: string, from: number, to: number): BotSpendRequestParams {
  const params: BotSpendRequestParams = { botId, from, to };
  return params;
}

function parseBotSessionSpend(value: unknown): BotSessionSpend | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const rawCosts = asObj(raw.costs);
  if (rawCosts === undefined) return undefined;
  const tokens = optNum(raw.tokens);
  const unpricedTokens = optNum(raw.unpricedTokens);
  if (tokens === undefined || tokens < 0 || unpricedTokens === undefined || unpricedTokens < 0) return undefined;
  const costs: BotSpendCost[] = [];
  const keys = Object.keys(rawCosts);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const code = key.trim().toUpperCase();
    const amount = rawCosts[key];
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return undefined;
    if (code.length > 0 && amount > 0) {
      const entry: BotSpendCost = { currency: code, amount };
      costs.push(entry);
    }
  }
  const parsed: BotSessionSpend = {
    costs,
    tokens: Math.min(Number.MAX_SAFE_INTEGER, Math.round(tokens)),
    unpricedTokens: Math.min(Number.MAX_SAFE_INTEGER, Math.round(unpricedTokens)),
  };
  return parsed;
}

export function parseBotSpend(value: unknown): BotSpend | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const chat = parseBotSessionSpend(raw.chat);
  const work = parseBotSessionSpend(raw.work);
  if (chat === undefined || work === undefined) return undefined;
  if (raw.missingHosts !== undefined && !Array.isArray(raw.missingHosts)) return undefined;
  const missingHosts: string[] = [];
  const seen = new Set<string>();
  const rawMissing = Array.isArray(raw.missingHosts) ? raw.missingHosts : [];
  for (let i = 0; i < rawMissing.length; i++) {
    const item = rawMissing[i];
    if (typeof item !== 'string') return undefined;
    const name = item.trim();
    if (name.length > 0 && !seen.has(name)) {
      seen.add(name);
      missingHosts.push(name);
    }
  }
  const parsed: BotSpend = { chat, work, missingHosts };
  return parsed;
}

export function parseBotView(value: unknown, hostId: string): BotView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const name = str(raw.name);
  if (id.length === 0 || name.length === 0) return undefined;
  const paused = bool(raw.paused, false);
  let grantHolds: BotChannelHold[] | undefined;
  if (Array.isArray(raw.grantHolds)) {
    grantHolds = [];
    for (const item of raw.grantHolds) {
      const hold = asObj(item);
      if (hold?.kind === 'channel' && typeof hold.channelKey === 'string') {
        grantHolds.push({ kind: 'channel', channelKey: hold.channelKey });
      }
    }
  }
  let channels: BotChannelsConfig | undefined;
  const rawChannels = asObj(raw.channels);
  if (rawChannels !== undefined) {
    channels = {};
    for (const key of Object.keys(rawChannels)) {
      if (!key.startsWith('plugin:')) continue;
      const binding = parseBotChannelBinding(rawChannels[key]);
      if (binding !== undefined) channels[key] = binding;
    }
  }
  let webhooks: BotWebhook[] | undefined;
  if (Array.isArray(raw.webhooks)) {
    webhooks = [];
    for (const item of raw.webhooks) {
      const parsed = parseBotWebhook(item);
      if (parsed !== undefined) webhooks.push(parsed);
    }
  }
  let webhookDeliveries: BotWebhookDelivery[] | undefined;
  if (Array.isArray(raw.webhookDeliveries)) {
    webhookDeliveries = [];
    for (const item of raw.webhookDeliveries) {
      const parsed = parseBotWebhookDelivery(item);
      if (parsed !== undefined) webhookDeliveries.push(parsed);
    }
  }
  let channelReplies: BotChannelReplyWait[] | undefined;
  if (Array.isArray(raw.channelReplies)) {
    channelReplies = [];
    for (const item of raw.channelReplies) {
      const parsed = parseBotChannelReplyWait(item);
      if (parsed !== undefined) channelReplies.push(parsed);
    }
  }
  let handoffs: BotHandoffView[] | undefined;
  if (Array.isArray(raw.handoffs)) {
    handoffs = [];
    for (const item of raw.handoffs) {
      const parsed = parseBotHandoffView(item);
      if (parsed !== undefined) handoffs.push(parsed);
    }
  }
  let grantAsks: BotGrantAsk[] | undefined;
  if (Array.isArray(raw.grantAsks)) {
    grantAsks = [];
    for (const item of raw.grantAsks) {
      const parsed = parseBotGrantAsk(item);
      if (parsed !== undefined) grantAsks.push(parsed);
    }
  }
  let pausedCalls: BotPausedCall[] | undefined;
  if (Array.isArray(raw.pausedCalls)) {
    pausedCalls = [];
    for (const item of raw.pausedCalls) {
      const parsed = parseBotPausedCall(item);
      if (parsed !== undefined) pausedCalls.push(parsed);
    }
  }
  return {
    id,
    hostId,
    name,
    handle: str(raw.handle).replace(/^@+/, ''),
    description: str(raw.description),
    avatar: parseBotAvatar(raw.avatar),
    work: parseBotWorkModel(raw.work),
    agentId: str(raw.agentId, 'claude-code'),
    model: optStr(raw.model),
    effort: optStr(raw.effort),
    grants: parseBotGrants(raw.grants),
    showWorkInProjects: optBool(raw.showWorkInProjects),
    authorizedHosts: parseBotAuthorizedHosts(raw.authorizedHosts),
    unassignedTargetPolicy: optStr(raw.unassignedTargetPolicy),
    targetMode: optStr(raw.targetMode),
    targets: parseBotTargetRefs(raw.targets),
    scope: parsePermissionScope(raw.scope),
    ownerPermissionMode: optStr(raw.ownerPermissionMode),
    limits: parseBotLimits(raw.limits),
    channels,
    grantHolds,
    webhooks,
    paused,
    mainSessionId: optStr(raw.mainSessionId),
    defaultChatId: optStr(raw.defaultChatId),
    chats: parseBotChats(raw.chats),
    chatPage: parseBotChatPage(raw.chatPage),
    chatLevel: optGrantLevel(raw.chatLevel),
    notify: parseBotNotify(raw.notify),
    collab: parseBotCollab(raw.collab),
    routing: parseBotRoutingProfile(raw.routing),
    roleChangedAt: optNum(raw.roleChangedAt),
    createdBy: parseBotCreatedBy(raw.createdBy),
    lastWorkAt: optNum(raw.lastWorkAt),
    lastFinishedAt: optNum(raw.lastFinishedAt),
    idleDismissedAt: optNum(raw.idleDismissedAt),
    createdAt: num(raw.createdAt, 0),
    updatedAt: num(raw.updatedAt, 0),
    roleMarkdown: str(raw.roleMarkdown),
    status: parseBotStatus(raw.status, paused),
    activeCount: Math.round(num(raw.activeCount, 0)),
    needsYouCount: Math.round(num(raw.needsYouCount, 0)),
    pendingHostCount: Math.round(num(raw.pendingHostCount, 0)),
    todayCount: Math.round(num(raw.todayCount, 0)),
    memoryCount: Math.round(num(raw.memoryCount, 0)),
    lastActivityAt: optNum(raw.lastActivityAt),
    unread: bool(raw.unread, false),
    webhookBaseUrl: optStr(raw.webhookBaseUrl),
    webhookDeliveries,
    channelReplies,
    handoffs,
    grantAsks,
    pausedCalls,
  };
}

function parseBotRequestSource(value: unknown): BotRequestSource {
  const raw = asObj(value);
  if (raw === undefined) return { kind: 'main' };
  return {
    kind: str(raw.kind, 'main'),
    sessionId: optStr(raw.sessionId),
    hostId: optStr(raw.hostId),
    channelKey: optStr(raw.channelKey),
    channelTitle: optStr(raw.channelTitle),
    channelShortLabel: optStr(raw.channelShortLabel),
    deliveryId: optStr(raw.deliveryId),
    chatId: optStr(raw.chatId),
    threadId: optStr(raw.threadId),
    messageId: optStr(raw.messageId),
    senderLabel: optStr(raw.senderLabel),
    webhookId: optStr(raw.webhookId),
    webhookKey: optStr(raw.webhookKey),
    handoffId: optStr(raw.handoffId),
    routineId: optStr(raw.routineId),
    runId: optStr(raw.runId),
    asked: optStr(raw.asked),
    externalUrl: optStr(raw.externalUrl),
    repliedAt: optNum(raw.repliedAt),
  };
}

export function parseBotRequest(value: unknown, hostId: string): BotRequest | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const botId = str(raw.botId);
  if (id.length === 0 || botId.length === 0) return undefined;
  const rawFolderAccess = optStr(raw.folderAccess);
  const waitingTitle = optStr(raw.waitingTitle);
  return {
    id,
    hostId,
    botId,
    title: str(raw.title),
    prompt: str(raw.prompt),
    source: parseBotRequestSource(raw.source),
    targetHostId: raw.targetHostId === null ? null : optStr(raw.targetHostId),
    targetHostName: str(raw.targetHostName),
    targetPlatform: str(raw.targetPlatform, 'darwin'),
    projectPath: str(raw.projectPath),
    projectName: str(raw.projectName),
    extraFolder: optBool(raw.extraFolder),
    folderAccess: rawFolderAccess !== undefined ? parseFolderAccess(rawFolderAccess) : undefined,
    workspace: optBool(raw.workspace),
    parentRequestId: optStr(raw.parentRequestId),
    handedOff: optBool(raw.handedOff),
    handoffChain: Array.isArray(raw.handoffChain) ? strArray(raw.handoffChain) : undefined,
    handoffOrigin: optStr(raw.handoffOrigin),
    agentId: str(raw.agentId, 'claude-code'),
    model: optStr(raw.model),
    effort: optStr(raw.effort),
    scope: parsePermissionScope(raw.scope),
    permissionMode: optStr(raw.permissionMode),
    level: optGrantLevel(raw.level),
    worktree: bool(raw.worktree, false),
    branch: optStr(raw.branch),
    sessionId: optStr(raw.sessionId),
    status: str(raw.status, 'queued') as BotRequestStatus,
    summary: optStr(raw.summary),
    error: optStr(raw.error),
    errorMessage: hostMessage(raw.errorCode, raw.errorParams),
    failureSeen: optBool(raw.failureSeen),
    dedupKey: optStr(raw.dedupKey),
    createdAt: num(raw.createdAt, 0),
    updatedAt: num(raw.updatedAt, 0),
    startedAt: optNum(raw.startedAt),
    endedAt: optNum(raw.endedAt),
    archivedAt: optNum(raw.archivedAt),
    workedMs: optNum(raw.workedMs),
    waitingSince: optNum(raw.waitingSince),
    waitingUserSince: optNum(raw.waitingUserSince),
    askedAt: optNum(raw.askedAt),
    releasedAt: optNum(raw.releasedAt),
    cutAt: optNum(raw.cutAt),
    reconnectedAt: optNum(raw.reconnectedAt),
    interruptions: optNum(raw.interruptions) !== undefined ? Math.round(num(raw.interruptions, 0)) : undefined,
    taskId: optStr(raw.taskId),
    attempt: optNum(raw.attempt) !== undefined ? Math.round(num(raw.attempt, 1)) : undefined,
    supersededBy: optStr(raw.supersededBy),
    waitsFor: optStr(raw.waitsFor),
    waitsForWriter: optBool(raw.waitsForWriter),
    queuedSince: optNum(raw.queuedSince),
    queueAt: optNum(raw.queueAt),
    inPlace: optBool(raw.inPlace),
    waitingTitle,
    waitingTitleMessage: waitingTitle !== undefined ? parseHostMessage(raw.waitingTitleTemplate) : undefined,
    escalatedEntryId: optStr(raw.escalatedEntryId),
    escalatedSessionId: optStr(raw.escalatedSessionId),
    delivery: parseBotDelivery(raw.delivery),
    reassignedTo: parseBotReassignRef(raw.reassignedTo),
    reassignedFrom: parseBotReassignRef(raw.reassignedFrom),
    deliverables: parseBotDeliverables(raw.deliverables),
    routingReason: cleanRoutingReason(raw.routingReason),
  };
}

export function parseBotList(value: unknown, hostId: string): BotList {
  const raw = asObj(value);
  if (raw === undefined) return { bots: [], requests: [], channels: [] };
  const bots: BotView[] = [];
  for (const item of asArr(raw.bots)) {
    const parsed = parseBotView(item, hostId);
    if (parsed !== undefined) bots.push(parsed);
  }
  const requests: BotRequest[] = [];
  for (const item of asArr(raw.requests)) {
    const parsed = parseBotRequest(item, hostId);
    if (parsed !== undefined) requests.push(parsed);
  }
  const channels: BotChannelView[] = [];
  for (const item of asArr(raw.channels)) {
    const parsed = parseBotChannelView(item, hostId);
    if (parsed !== undefined) channels.push(parsed);
  }
  const list: BotList = { bots, requests, channels };
  if (raw.personalBotId === null) {
    list.personalBotId = null;
  } else if (typeof raw.personalBotId === 'string' && isBotId(raw.personalBotId)) {
    list.personalBotId = raw.personalBotId;
  }
  const rawMode = optStr(raw.routingMode);
  if (isBotRoutingMode(rawMode)) {
    list.routingMode = rawMode;
  }
  const order = parseBotOrder(raw.order);
  if (order !== undefined) list.order = order;
  return list;
}

export function parseBotHostTargets(value: unknown): BotHostTarget[] {
  const raw = asObj(value);
  const list = raw !== undefined && Array.isArray(raw.targets) ? raw.targets : asArr(value);
  const out: BotHostTarget[] = [];
  for (const item of list) {
    const obj = asObj(item);
    if (obj === undefined) continue;
    const hostId = obj.hostId === null ? null : optStr(obj.hostId) ?? null;
    const isSelf = bool(obj.self, hostId === null);
    const projects: BotHostProject[] = [];
    for (const p of asArr(obj.projects)) {
      const po = asObj(p);
      if (po === undefined) continue;
      const path = str(po.path);
      if (path.length === 0) continue;
      projects.push({ path, name: str(po.name) });
    }
    const agents: BotHostAgent[] = [];
    for (const a of asArr(obj.agents)) {
      const ao = asObj(a);
      if (ao === undefined) continue;
      const id = str(ao.id);
      if (id.length === 0) continue;
      agents.push({
        id,
        name: str(ao.name, id),
        ready: bool(ao.ready, false),
        mcp: bool(ao.mcp, false),
      });
    }
    let load: BotHostLoad | undefined;
    const lo = asObj(obj.load);
    if (lo !== undefined) {
      load = {
        cpuPct: optNum(lo.cpuPct),
        memPct: optNum(lo.memPct),
        workingSessions: Math.round(num(lo.workingSessions, 0)),
      };
    }
    out.push({
      hostId,
      name: str(obj.name),
      platform: str(obj.platform, 'darwin'),
      online: bool(obj.online, false),
      isSelf,
      projects,
      // A partial or missing list cannot establish that a granted project was removed.
      projectsUnavailable: !Array.isArray(obj.projects) || projects.length !== obj.projects.length,
      extraFolders: parseBotAuthorizedFolders(obj.extraFolders),
      agents,
      load,
    });
  }
  return out;
}

export function parseBotWorkspaceList(value: unknown, fallbackBotId: string = ''): BotWorkspaceList {
  const raw = asObj(value);
  if (raw === undefined) {
    return { botId: fallbackBotId, displayPath: '', currentPath: '', totalBytes: 0, entries: [] };
  }
  const entries: BotWorkspaceEntry[] = [];
  for (const item of asArr(raw.entries)) {
    const obj = asObj(item);
    if (obj === undefined) continue;
    const name = str(obj.name);
    const path = str(obj.path);
    if (name.length === 0 || path.length === 0) continue;
    entries.push({
      name,
      path,
      kind: str(obj.kind) === 'folder' ? 'folder' : 'file',
      size: Math.max(0, Math.round(num(obj.size, 0))),
      itemCount: optNum(obj.itemCount) !== undefined ? Math.round(num(obj.itemCount, 0)) : undefined,
      updatedAt: num(obj.updatedAt, 0),
    });
  }
  return {
    botId: str(raw.botId, fallbackBotId),
    displayPath: str(raw.displayPath),
    currentPath: str(raw.currentPath),
    totalBytes: Math.max(0, Math.round(num(raw.totalBytes, 0))),
    entries,
  };
}

function parseBotWorkspaceMediaFile(value: unknown): BotWorkspaceMediaFile | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const rawKind = str(raw.kind);
  const kind: 'image' | 'video' | 'audio' | 'document' | 'other' =
    rawKind === 'image' || rawKind === 'video' || rawKind === 'audio' || rawKind === 'document'
      ? rawKind
      : 'other';
  const name = str(raw.name);
  const mimeType = str(raw.mimeType, 'application/octet-stream');
  const size = Math.max(0, Math.round(num(raw.size, 0)));
  const mediaFile: BotWorkspaceMediaFile = { name, kind, mimeType, size };
  const width = optNum(raw.width);
  const height = optNum(raw.height);
  if (width !== undefined && width > 0) mediaFile.width = Math.round(width);
  if (height !== undefined && height > 0) mediaFile.height = Math.round(height);
  const mtimeMs = optNum(raw.mtimeMs);
  if (mtimeMs !== undefined) mediaFile.mtimeMs = mtimeMs;
  const version = optStr(raw.version);
  if (version !== undefined) mediaFile.version = version;
  return mediaFile;
}

export function parseBotWorkspaceFileContent(value: unknown): BotWorkspaceFileContent {
  const raw = asObj(value);
  if (raw === undefined) {
    return { path: '', content: '', truncated: false, size: 0, binary: false };
  }
  return {
    path: str(raw.path),
    content: str(raw.content),
    truncated: bool(raw.truncated, false),
    size: Math.max(0, Math.round(num(raw.size, 0))),
    binary: bool(raw.binary, false),
    workspacePath: optStr(raw.workspacePath),
    mediaFile: parseBotWorkspaceMediaFile(raw.mediaFile),
  };
}

export function parseBotSendMainResult(value: unknown, hostId: string): BotSendMainResult | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const sessionId = str(raw.sessionId);
  const bot = parseBotView(raw.bot, hostId);
  if (sessionId.length === 0 || bot === undefined) return undefined;
  return { sessionId, bot };
}

export function parseBotChannelTestResult(value: unknown): BotChannelTestResult {
  const raw = asObj(value);
  if (raw === undefined) return { ok: false, error: 'Invalid response' };
  return {
    ok: bool(raw.ok, false),
    label: optStr(raw.label),
    error: optStr(raw.error),
    errorMessage: hostMessage(raw.errorCode, raw.errorParams),
    conflict: optBool(raw.conflict),
  };
}

export function parseBotSessionRef(value: unknown): BotSessionRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const botId = str(raw.botId);
  if (botId.length === 0) return undefined;
  return {
    botId,
    role: str(raw.role) === 'main' ? 'main' : 'work',
    visibility: raw.visibility === 'project' ? 'project' :
      raw.visibility === undefined ? undefined : 'bot_private',
    requestId: optStr(raw.requestId),
    homeHostId: optStr(raw.homeHostId),
    botName: optStr(raw.botName),
    botHandle: optStr(raw.botHandle),
    sourceKind: optStr(raw.sourceKind),
  };
}

export function parseBotDispatchEntry(raw: WireObj): BotDispatchEntry | undefined {
  const id = str(raw.id);
  const requestId = str(raw.requestId);
  const botId = str(raw.botId);
  if (id.length === 0 || requestId.length === 0 || botId.length === 0) return undefined;
  return {
    id,
    requestId,
    botId,
    title: str(raw.title),
    targetHostId: raw.targetHostId === null ? null : optStr(raw.targetHostId),
    targetHostName: str(raw.targetHostName),
    targetPlatform: str(raw.targetPlatform, 'darwin'),
    projectPath: str(raw.projectPath),
    projectName: str(raw.projectName),
    agentId: str(raw.agentId, 'claude-code'),
    model: optStr(raw.model),
    branch: optStr(raw.branch),
    scope: parsePermissionScope(raw.scope),
    sessionId: optStr(raw.sessionId),
    status: str(raw.status, 'queued') as BotRequestStatus,
    sourceKind: optStr(raw.sourceKind),
    sourceLabel: optStr(raw.sourceLabel),
    repliedAt: optNum(raw.repliedAt),
    summary: optStr(raw.summary),
    error: optStr(raw.error),
    after: optStr(raw.after),
  };
}

function parseBotHandoffDispatchRef(value: unknown): BotHandoffDispatchRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const requestId = str(raw.requestId);
  if (requestId.length === 0) return undefined;
  return {
    requestId,
    title: str(raw.title),
    status: str(raw.status, 'queued') as BotRequestStatus,
    sessionId: optStr(raw.sessionId),
    targetHostId: raw.targetHostId === null ? null : optStr(raw.targetHostId),
    targetHostName: optStr(raw.targetHostName),
    projectPath: str(raw.projectPath),
    projectName: str(raw.projectName),
  };
}

export function parseBotHandoffEntry(raw: WireObj): BotHandoffEntry | undefined {
  const id = str(raw.id);
  const botId = str(raw.botId);
  if (id.length === 0 || botId.length === 0) return undefined;
  const rawStatus = str(raw.status, 'sent');
  const status: BotHandoffStatus =
    rawStatus === 'completed' || rawStatus === 'failed' ? rawStatus : 'sent';
  let dispatches: BotHandoffDispatchRef[] | undefined;
  if (Array.isArray(raw.dispatches)) {
    dispatches = [];
    for (const d of raw.dispatches) {
      const parsed = parseBotHandoffDispatchRef(d);
      if (parsed !== undefined) dispatches.push(parsed);
    }
  }
  return {
    id,
    botId,
    botName: str(raw.botName),
    botHandle: str(raw.botHandle),
    botSessionId: optStr(raw.botSessionId),
    prompt: str(raw.prompt),
    status,
    summary: optStr(raw.summary),
    dispatches,
    fromBot: optBool(raw.fromBot),
    title: optStr(raw.title),
    endedAt: optNum(raw.endedAt),
    after: optStr(raw.after),
    handoffId: optStr(raw.handoffId),
    reassignedTo: parseBotReassignRef(raw.reassignedTo),
    reassignedFrom: parseBotReassignRef(raw.reassignedFrom),
    deliverables: parseBotDeliverables(raw.deliverables),
    routingReason: cleanRoutingReason(raw.routingReason),
    targetHostId: raw.targetHostId === null ? null : optStr(raw.targetHostId),
    targetHostName: optStr(raw.targetHostName),
    projectPath: typeof raw.projectPath === 'string' ? raw.projectPath : undefined,
    projectName: optStr(raw.projectName),
    workspace: optBool(raw.workspace),
  };
}

const KNOWN_BOT_CARD_KEYS: string[] = [
  'name', 'handle', 'description', 'avatar', 'agentId', 'model', 'effort',
  'grants', 'limits', 'showWorkInProjects', 'ownTools', 'installedTools',
  'roleMarkdown', 'keepSessions',
];

// Derived from grants on desktop for legacy clients (see desktop legacyCardFields).
const LEGACY_GRANT_CARD_KEYS: string[] = [
  'authorizedHosts', 'targets', 'targetMode', 'scope', 'unassignedTargetPolicy',
];

const KNOWN_BOT_LIMIT_KEYS: string[] = [
  'maxConcurrent', 'maxDaily', 'timeLimitMinutes', 'maxUnattendedRounds', 'inactivityLimitMinutes',
];

interface ParsedBotTools {
  items?: BotToolItem[];
  invalid: boolean;
}

function parseBotToolItems(value: unknown): ParsedBotTools {
  if (value === undefined || value === null) return { invalid: false };
  if (!Array.isArray(value)) return { invalid: true };
  const items: BotToolItem[] = [];
  let invalid = false;
  for (let i = 0; i < value.length; i++) {
    const obj = asObj(value[i]);
    if (obj === undefined) {
      invalid = true;
      continue;
    }
    const rawKind = str(obj.kind);
    const id = str(obj.id);
    const name = str(obj.name);
    const source = str(obj.source);
    if ((rawKind !== 'skill' && rawKind !== 'mcp') || id.length === 0 || name.length === 0 || source.length === 0) {
      invalid = true;
      continue;
    }
    const kind: BotToolKind = rawKind;
    const rawVia = optStr(obj.via);
    const via: 'computer' | 'self' | undefined = rawVia === 'computer' || rawVia === 'self' ? rawVia : undefined;
    items.push({
      kind,
      id,
      name,
      title: optStr(obj.title),
      source,
      via,
    });
  }
  return { items, invalid };
}

function stableWireJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) parts.push(stableWireJson(value[i]));
    return `[${parts.join(',')}]`;
  }
  const obj = value as WireObj;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (obj[k] === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${stableWireJson(obj[k])}`);
  }
  return `{${parts.join(',')}}`;
}

function hasUnknownBotGrants(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (!Array.isArray(value)) return true;
  for (let i = 0; i < value.length; i++) {
    const obj = asObj(value[i]);
    if (obj === undefined) return true;
    const parsed = parseBotGrant(obj);
    if (parsed === undefined || hasUnknownBotGrantKeys(parsed.kind, Object.keys(obj))) return true;
    const kind = str(obj.kind);
    if (kind === 'project' || kind === 'folder') {
      if (typeof obj.level !== 'string') return true;
      const lv = obj.level;
      if (lv !== 'read' && lv !== 'write' && lv !== 'commands' && lv !== 'full') return true;
      if (typeof obj.path !== 'string' || obj.path.trim().length === 0) return true;
      if (obj.hostId !== undefined && obj.hostId !== null && typeof obj.hostId !== 'string') return true;
    } else if (kind === 'computer') {
      if (typeof obj.level !== 'string') return true;
      const lv = obj.level;
      if (lv !== 'read' && lv !== 'write' && lv !== 'commands' && lv !== 'full') return true;
      if (obj.hostId !== undefined && obj.hostId !== null && typeof obj.hostId !== 'string') return true;
    } else if (kind === 'ssh') {
      if (typeof obj.level !== 'string') return true;
      const lv = obj.level;
      if (lv !== 'read' && lv !== 'exec') return true;
      if (typeof obj.serverId !== 'string' || obj.serverId.trim().length === 0) return true;
    } else if (kind !== 'mcp_tool') {
      return true;
    }
  }
  return false;
}

function hasUnknownLimitsChange(afterLimits: unknown, beforeLimits: unknown): boolean {
  const afterObj = asObj(afterLimits);
  const beforeObj = asObj(beforeLimits);
  if (beforeObj !== undefined) {
    const keys = new Set<string>();
    if (afterObj !== undefined) {
      const ak = Object.keys(afterObj);
      for (let i = 0; i < ak.length; i++) keys.add(ak[i]);
    }
    const bk = Object.keys(beforeObj);
    for (let i = 0; i < bk.length; i++) keys.add(bk[i]);
    let found = false;
    keys.forEach((key: string): void => {
      if (found || KNOWN_BOT_LIMIT_KEYS.includes(key)) return;
      const aVal = afterObj !== undefined ? afterObj[key] : undefined;
      if (stableWireJson(aVal) !== stableWireJson(beforeObj[key])) found = true;
    });
    return found;
  }
  if (afterObj === undefined) return false;
  const ak = Object.keys(afterObj);
  for (let i = 0; i < ak.length; i++) {
    const key = ak[i];
    if (KNOWN_BOT_LIMIT_KEYS.includes(key)) continue;
    if (afterObj[key] !== undefined && afterObj[key] !== null) return true;
  }
  return false;
}

function hasLegacyCreatePayload(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  return asObj(value) !== undefined;
}

function hasUnknownBotCardDiff(afterRaw: WireObj | undefined, beforeRaw: WireObj | undefined): boolean {
  if (afterRaw === undefined) return false;
  if (beforeRaw === undefined) {
    const hasGrants = Array.isArray(afterRaw.grants);
    const aKeys = Object.keys(afterRaw);
    for (let i = 0; i < aKeys.length; i++) {
      const key = aKeys[i];
      const val = afterRaw[key];
      if (val === undefined || val === null) continue;
      if (KNOWN_BOT_CARD_KEYS.includes(key)) continue;
      if (LEGACY_GRANT_CARD_KEYS.includes(key)) {
        if (!hasGrants && hasLegacyCreatePayload(val)) return true;
        continue;
      }
      return true;
    }
    return hasUnknownLimitsChange(afterRaw.limits, undefined);
  }
  const bothHaveGrants = Array.isArray(afterRaw.grants) && Array.isArray(beforeRaw.grants);
  const keys = new Set<string>();
  const aKeys = Object.keys(afterRaw);
  for (let i = 0; i < aKeys.length; i++) keys.add(aKeys[i]);
  const bKeys = Object.keys(beforeRaw);
  for (let i = 0; i < bKeys.length; i++) keys.add(bKeys[i]);
  let found = false;
  keys.forEach((key: string): void => {
    if (found || KNOWN_BOT_CARD_KEYS.includes(key)) return;
    if (LEGACY_GRANT_CARD_KEYS.includes(key) && bothHaveGrants) return;
    if (stableWireJson(afterRaw[key]) !== stableWireJson(beforeRaw[key])) {
      found = true;
    }
  });
  return found || hasUnknownLimitsChange(afterRaw.limits, beforeRaw.limits);
}

interface ParsedBotChangeCard {
  fields: BotChangeCardFields;
  invalidTools: boolean;
  invalidGrants: boolean;
}

function parseBotChangeCardFields(value: unknown): ParsedBotChangeCard {
  const raw = asObj(value);
  if (raw === undefined) {
    return {
      fields: {
        name: '',
        handle: '',
        description: '',
        avatar: defaultBotAvatar(),
        agentId: 'claude-code',
        targets: [],
        scope: standardPermissionScope(),
        limits: standardBotLimits(),
      },
      invalidTools: false,
      invalidGrants: false,
    };
  }
  const parsedTools = parseBotToolItems(raw.ownTools);
  return {
    fields: {
      name: str(raw.name),
      handle: str(raw.handle),
      description: str(raw.description),
      avatar: parseBotAvatar(raw.avatar),
      agentId: str(raw.agentId, 'claude-code'),
      model: optStr(raw.model),
      effort: optStr(raw.effort),
      grants: parseBotGrants(raw.grants),
      authorizedHosts: parseBotAuthorizedHosts(raw.authorizedHosts),
      targets: parseBotTargetRefs(raw.targets),
      scope: parsePermissionScope(raw.scope),
      limits: parseBotLimits(raw.limits),
      roleMarkdown: optStr(raw.roleMarkdown),
      keepSessions: optBool(raw.keepSessions),
      ownTools: parsedTools.items,
      installedTools: typeof raw.installedTools === 'boolean' ? raw.installedTools : undefined,
      showWorkInProjects: optBool(raw.showWorkInProjects),
      unassignedTargetPolicy: optStr(raw.unassignedTargetPolicy),
      targetMode: optStr(raw.targetMode),
    },
    invalidTools: parsedTools.invalid,
    invalidGrants: hasUnknownBotGrants(raw.grants),
  };
}

export function parseBotChangeEntry(raw: WireObj): BotChangeEntry | undefined {
  const id = str(raw.id);
  const rawAction = str(raw.action);
  if (id.length === 0) return undefined;
  if (rawAction !== 'create' && rawAction !== 'update' && rawAction !== 'delete' && rawAction !== 'role_edit') {
    return undefined;
  }
  const action: BotChangeAction = rawAction;
  const botId = optStr(raw.botId);
  let outcome: BotChangeOutcome | undefined;
  const rawOutcome = asObj(raw.outcome);
  if (rawOutcome !== undefined) {
    const kind = str(rawOutcome.kind);
    if (kind === 'done' || kind === 'declined' || kind === 'expired' || kind === 'ended' || kind === 'failed') {
      outcome = {
        kind: kind as BotChangeOutcomeKind,
        botId: kind === 'done' ? (optStr(rawOutcome.botId) ?? botId ?? '') : undefined,
        message: kind === 'failed' ? str(rawOutcome.message) : undefined,
      };
    }
  }
  const device = asObj(raw.device);
  const botObj = asObj(raw.bot);
  const beforeObj = asObj(raw.before);
  const parsedBot = parseBotChangeCardFields(botObj);
  const parsedBefore = beforeObj !== undefined ? parseBotChangeCardFields(beforeObj) : undefined;
  const unlisted = parsedBot.invalidTools ||
    (parsedBefore?.invalidTools === true) ||
    parsedBot.invalidGrants ||
    (parsedBefore?.invalidGrants === true) ||
    (action !== 'delete' && hasUnknownBotCardDiff(botObj, beforeObj));
  return {
    id,
    action,
    botId,
    bot: parsedBot.fields,
    before: parsedBefore?.fields,
    sessions: optNum(raw.sessions) !== undefined ? Math.round(num(raw.sessions, 0)) : undefined,
    proposer: parseBotProposerInfo(raw.proposer),
    expiresAt: num(raw.expiresAt, 0),
    outcome,
    deviceName: optStr(device?.name),
    after: optStr(raw.after),
    hasUnlistedChanges: unlisted ? true : undefined,
  };
}

// MARK: - 8 New Bots v2 Thread Entry Decoders

function parseBotReceiptJob(value: unknown): BotReceiptJob | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const requestId = str(raw.requestId);
  if (requestId.length === 0) return undefined;
  return {
    requestId,
    title: str(raw.title),
    agentId: str(raw.agentId, 'claude-code'),
    targetHostId: raw.targetHostId === null ? null : optStr(raw.targetHostId),
    targetHostName: str(raw.targetHostName),
    projectPath: str(raw.projectPath),
    projectName: str(raw.projectName),
    workspace: optBool(raw.workspace),
    branch: optStr(raw.branch),
    level: optGrantLevel(raw.level),
    sessionId: optStr(raw.sessionId),
    status: str(raw.status, 'queued') as BotRequestStatus,
    waitsFor: optStr(raw.waitsFor),
    reassignedTo: parseBotReassignRef(raw.reassignedTo),
    reassignedFrom: parseBotReassignRef(raw.reassignedFrom),
    routingReason: cleanRoutingReason(raw.routingReason),
    deliverables: parseBotDeliverables(raw.deliverables),
  };
}

export function parseBotReceiptEntry(raw: WireObj): BotReceiptEntry | undefined {
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const jobs: BotReceiptJob[] = [];
  for (const j of asArr(raw.jobs)) {
    const parsed = parseBotReceiptJob(j);
    if (parsed !== undefined) jobs.push(parsed);
  }
  return {
    id,
    botId: str(raw.botId),
    jobs,
    after: optStr(raw.after),
  };
}

export function parseBotDeliveryEntry(raw: WireObj): BotDeliveryEntry | undefined {
  const id = str(raw.id);
  const deliverables = parseBotDeliverables(raw.deliverables);
  // Work that only left files has no steps to show, also once those files are gone.
  const delivery = parseBotDelivery(raw.delivery) ?? (deliverables !== undefined ? emptyBotDelivery() : undefined);
  if (id.length === 0 || delivery === undefined) return undefined;
  return {
    id,
    botId: str(raw.botId),
    requestId: str(raw.requestId),
    title: str(raw.title),
    projectName: str(raw.projectName),
    projectPath: str(raw.projectPath),
    targetHostId: raw.targetHostId === null ? null : optStr(raw.targetHostId),
    branch: optStr(raw.branch),
    sessionId: optStr(raw.sessionId),
    delivery,
    after: optStr(raw.after),
    deliverables,
  };
}

export function parseBotNoticeEntry(raw: WireObj): BotNoticeEntry | undefined {
  const id = str(raw.id);
  const job = parseBotReceiptJob(raw.job);
  if (id.length === 0 || job === undefined) return undefined;
  return {
    id,
    botId: str(raw.botId),
    requestId: str(raw.requestId),
    sourceKind: str(raw.sourceKind, 'channel'),
    sourceLabel: str(raw.sourceLabel),
    channelKey: optStr(raw.channelKey),
    senderLabel: optStr(raw.senderLabel),
    asked: str(raw.asked),
    externalUrl: optStr(raw.externalUrl),
    job,
    after: optStr(raw.after),
  };
}

export function parseBotEventEntry(raw: WireObj): BotEventEntry | undefined {
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const event: BotEventKind = str(raw.event) === 'resumed' ? 'resumed' : 'paused';
  return {
    id,
    botId: str(raw.botId),
    botName: str(raw.botName),
    event,
    at: num(raw.at, 0),
    after: optStr(raw.after),
  };
}

function parseBotRegistrationStatus(raw: unknown): BotRegistrationStatus | undefined {
  const obj = asObj(raw);
  if (obj === undefined) return undefined;
  const levelRaw = obj.availableLevel;
  let availableLevel: BotGrantLevel | null;
  if (levelRaw === null) {
    availableLevel = null;
  } else {
    const parsed = strictOptGrantLevel(levelRaw);
    if (parsed === undefined) return undefined;
    availableLevel = parsed;
  }
  if (obj.archived !== undefined && typeof obj.archived !== 'boolean') {
    return undefined;
  }
  return obj.archived === true ? { availableLevel, archived: true } : { availableLevel };
}

export function parseBotTargetAccessEntry(raw: WireObj): BotTargetAccessEntry | undefined {
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const availableProjects: BotTargetAccessProjectItem[] = [];
  for (const item of asArr(raw.availableProjects)) {
    const obj = asObj(item);
    if (obj === undefined) continue;
    const path = str(obj.path);
    if (path.length === 0) continue;
    availableProjects.push({ path, name: str(obj.name) });
  }
  let outcome: BotTargetAccessOutcome | undefined;
  const rawOutcome = asObj(raw.outcome);
  if (rawOutcome !== undefined) {
    const decision = str(rawOutcome.decision);
    if (decision === 'allow_once' || decision === 'allow_permanent') {
      const rawMode = str(rawOutcome.projectMode, 'selected_projects');
      const projectMode: BotHostProjectMode = rawMode === 'all_projects' ? 'all_projects' : 'selected_projects';
      const registrationIncomplete = rawOutcome.registrationIncomplete === true ? true : undefined;
      const registrationStatus = registrationIncomplete === true
        ? parseBotRegistrationStatus(rawOutcome.registrationStatus)
        : undefined;
      outcome = {
        kind: 'allowed',
        permanent: decision === 'allow_permanent',
        projectMode,
        projectPaths: strArray(rawOutcome.projectPaths),
        level: strictOptGrantLevel(rawOutcome.level),
        promotedProject: optBool(rawOutcome.promotedProject),
        registrationIncomplete,
        registrationStatus,
      };
    } else if (decision === 'decline') {
      outcome = { kind: 'declined' };
    } else if (decision === 'expired') {
      outcome = { kind: 'expired' };
    } else if (decision === 'ended') {
      outcome = { kind: 'ended' };
    }
  }
  let handoff: BotHandoffAsk | undefined;
  const rawHandoff = asObj(raw.handoff);
  if (rawHandoff !== undefined &&
    typeof rawHandoff.botId === 'string' &&
    typeof rawHandoff.name === 'string' &&
    typeof rawHandoff.handle === 'string' &&
    typeof rawHandoff.text === 'string') {
    handoff = {
      botId: rawHandoff.botId,
      name: rawHandoff.name,
      handle: rawHandoff.handle,
      text: rawHandoff.text,
    };
  }
  return {
    id,
    botId: str(raw.botId),
    botName: str(raw.botName),
    botHandle: str(raw.botHandle),
    hostId: raw.hostId === null ? null : optStr(raw.hostId),
    hostName: str(raw.hostName),
    platform: str(raw.platform, 'darwin'),
    online: bool(raw.online, true),
    alreadyAuthorizedHost: bool(raw.alreadyAuthorizedHost, false),
    requestedProjectPath: optStr(raw.requestedProjectPath),
    requestedProjectName: optStr(raw.requestedProjectName),
    requestedFolder: optBool(raw.requestedFolder),
    grantRevision: typeof raw.grantRevision === 'number' && Number.isSafeInteger(raw.grantRevision) &&
      raw.grantRevision > 0 ? raw.grantRevision : undefined,
    grantsChecked: raw.grantsChecked === true ? true : undefined,
    registerProjectOnly: optBool(raw.registerProjectOnly),
    unregisterProjectOnly: optBool(raw.unregisterProjectOnly),
    existingFolderGrantLevel: strictOptGrantLevel(raw.existingFolderGrantLevel),
    existingComputerGrantLevel: strictOptGrantLevel(raw.existingComputerGrantLevel),
    availableProjects,
    existingProjects: strArray(raw.existingProjects),
    reason: str(raw.reason),
    level: optGrantLevel(raw.level),
    unknownLevel: raw.level !== undefined && raw.level !== null &&
      (typeof raw.level !== 'string' ||
        (raw.level !== 'read' && raw.level !== 'write' && raw.level !== 'commands' && raw.level !== 'full'))
      ? true : undefined,
    handoff,
    expiresAt: num(raw.expiresAt, 0),
    outcome,
    device: parseDevice(raw.device),
    after: optStr(raw.after),
  };
}

export function parseBotSshAccessEntry(raw: WireObj): BotSshAccessEntry | undefined {
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const current: BotSshAccessCurrent = str(raw.current) === 'read' ? 'read' : 'none';
  let outcome: BotSshAccessOutcome | undefined;
  const rawOutcome = asObj(raw.outcome);
  if (rawOutcome !== undefined) {
    const decision = str(rawOutcome.decision);
    if (decision === 'allow_once' || decision === 'allow_permanent') {
      outcome = {
        kind: 'allowed',
        permanent: decision === 'allow_permanent',
        level: parseSshGrantLevel(rawOutcome.level, 'read'),
      };
    } else if (decision === 'decline') {
      outcome = { kind: 'declined' };
    } else if (decision === 'expired') {
      outcome = { kind: 'expired' };
    } else if (decision === 'ended') {
      outcome = { kind: 'ended' };
    }
  }
  return {
    id,
    botId: str(raw.botId),
    botName: str(raw.botName),
    serverId: str(raw.serverId),
    alias: str(raw.alias),
    endpoint: str(raw.endpoint),
    production: bool(raw.production, false),
    current,
    level: parseSshGrantLevel(raw.level, 'read'),
    unknownLevel: typeof raw.level !== 'string' || (raw.level !== 'read' && raw.level !== 'exec') ? true : undefined,
    reason: str(raw.reason),
    expiresAt: num(raw.expiresAt, 0),
    outcome,
    device: parseDevice(raw.device),
    after: optStr(raw.after),
  };
}

export function parseBotChannelReplyEntry(raw: WireObj): BotChannelReplyEntry | undefined {
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  let ask: BotChannelReplyAsk | undefined;
  const rawAsk = asObj(raw.ask);
  if (rawAsk !== undefined) {
    ask = {
      senderLabel: optStr(rawAsk.senderLabel),
      text: str(rawAsk.text),
    };
  }
  const rawState = str(raw.state, 'waiting');
  const state: BotChannelReplyState =
    rawState === 'sent' || rawState === 'kept' || rawState === 'failed' ? rawState : 'waiting';
  const files: BotReplyFile[] = [];
  for (const rawFile of asArr(raw.files)) {
    const fObj = asObj(rawFile);
    if (fObj === undefined || typeof fObj.name !== 'string') continue;
    const rawKind = str(fObj.kind);
    const kind: ChannelFileKind = rawKind === 'image' ? 'image' : 'file';
    const rawProblem = optStr(fObj.problem);
    const problem: BotReplyFileProblem | undefined =
      rawProblem === 'unsupported' || rawProblem === 'missing' || rawProblem === 'changed' ? rawProblem : undefined;
    const size = typeof fObj.size === 'number' && Number.isFinite(fObj.size) && fObj.size >= 0 ? fObj.size : 0;
    files.push({ name: fObj.name, size, kind, problem });
  }
  const rawBy = optStr(raw.by);
  const by: BotChannelReplySentBy | undefined = rawBy === 'auto' || rawBy === 'owner' ? rawBy : undefined;
  return {
    id,
    botId: str(raw.botId),
    replyId: str(raw.replyId),
    channelKey: str(raw.channelKey),
    channelTitle: str(raw.channelTitle),
    chatTitle: optStr(raw.chatTitle),
    sendAs: optStr(raw.sendAs),
    ask,
    body: str(raw.body),
    files: files.length > 0 ? files : undefined,
    state,
    report: optBool(raw.report),
    by,
    tookMs: optNum(raw.tookMs),
    at: optNum(raw.at),
    edited: optBool(raw.edited),
    error: optStr(raw.error),
    after: optStr(raw.after),
  };
}

export function parseBotWorkRequestEntry(raw: WireObj): BotWorkRequestEntry | undefined {
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const workSessionId = str(raw.workSessionId);
  const toolKind = parseToolKind(raw.toolKind);
  const toolTitle = str(raw.toolTitle);
  const toolTitleMessage = parseHostMessage(raw.toolTitleTemplate);
  const locations: BotWorkRequestLocation[] = [];
  for (const item of asArr(raw.locations)) {
    const loc = asObj(item);
    if (loc === undefined) continue;
    const path = str(loc.path);
    if (path.length === 0) continue;
    locations.push({
      path,
      line: optNum(loc.line) !== undefined ? Math.round(num(loc.line, 0)) : undefined,
    });
  }
  let permissionResult: BotWorkPermissionResult | undefined;
  if (typeof raw.permissionResult === 'string') {
    const rk = raw.permissionResult === 'withdrawn' ? 'withdrawn' : 'cancelled';
    permissionResult = { kind: rk };
  } else {
    const pr = asObj(raw.permissionResult);
    if (pr !== undefined) {
      const k = str(pr.kind);
      const isDirectPermissionKind =
        k === 'allow_once' || k === 'allow_always' || k === 'reject_once' || k === 'reject_always';
      const kind: 'answered' | 'cancelled' | 'withdrawn' =
        isDirectPermissionKind || k === 'answered'
          ? 'answered'
          : (k === 'withdrawn' ? 'withdrawn' : 'cancelled');
      const permissionKind = isDirectPermissionKind ? k : optStr(pr.permissionKind);
      permissionResult = {
        kind,
        optionId: optStr(pr.optionId),
        permissionKind,
        name: optStr(pr.name),
        note: optStr(pr.note),
        device: parseDevice(pr.device),
      };
    }
  }
  let permission: PermissionRequest | undefined;
  const rawPerm = asObj(raw.permission);
  if (rawPerm !== undefined) {
    const requestId = str(rawPerm.requestId) || id;
    const reason = str(rawPerm.reason);
    const mcpTool = parseMcpToolRef(rawPerm.mcpTool);
    const displayMcpTool = parseMcpToolRef(rawPerm.displayMcpTool);
    const options: PermissionOption[] = [];
    for (const item of asArr(rawPerm.options)) {
      const opt = asObj(item);
      if (opt === undefined) continue;
      const optionId = str(opt.id) || str(opt.optionId);
      if (optionId.length === 0) continue;
      const kind = str(opt.kind);
      options.push({
        optionId,
        label: str(opt.name) || str(opt.label) || optionId,
        kind: kind.length > 0 ? kind : undefined,
        description: optStr(opt.description),
        preferred: opt.preferred === true ? true : undefined,
        tone: kind.startsWith('reject') ? 'danger' : (kind === 'allow_once' || opt.preferred === true ? 'primary' : 'secondary'),
        takesNote: opt.note === true || opt.takesNote === true,
        ruleMeta: parsePermissionRuleMeta(opt.ruleMeta),
        labelMessage: parseHostMessage(opt.nameTemplate),
        descriptionMessage: parseHostMessage(opt.descriptionTemplate),
      });
    }
    permission = {
      requestId,
      sessionId: workSessionId,
      actionKind: toolKind === 'execute' ? 'execute' : (toolKind === 'edit' ? 'edit' : 'review'),
      toolKind,
      title: toolTitle,
      titleMessage: toolTitleMessage,
      command: permissionCommandOf(toolKind, toolTitle, str(raw.rawInput), mcpTool ?? displayMcpTool),
      filePath: locations.length > 0 ? locations[0].path : undefined,
      locationPaths: locations.length > 0 ? locations.map((loc: BotWorkRequestLocation): string => loc.path) : undefined,
      mcpTool,
      displayMcpTool,
      rawInput: optStr(raw.rawInput),
      commandPreview: optStr(rawPerm.commandPreview),
      commandInput: raw.commandInput == null ? undefined : typeof raw.commandInput === 'string' ? raw.commandInput : '',
      summary: str(raw.reason) || toolTitle,
      mustAsk: rawPerm.mustAsk === true || undefined,
      clippedDetails: parseClippedDetails(raw.clippedDetails ?? rawPerm.clippedDetails),
      risk: parsePermissionRisk(rawPerm.risk),
      risky: typeof rawPerm.risky === 'boolean' ? rawPerm.risky : undefined,
      reason: reason.trim().length > 0 ? reason : optStr(raw.reason),
      texts: permissionResult === undefined ? parseRequestTexts(raw.content) : undefined,
      hasOtherContent: hasOtherRequestContent(raw.content) || undefined,
      options,
      ownAnswers: rawPerm.questions != null || rawPerm.plan != null || rawPerm.elicitation != null ? true : undefined,
      resolvedOptionId: permissionResult !== undefined
        ? (permissionResult.optionId ?? permissionResult.kind)
        : undefined,
      resultKind: permissionResult?.kind,
      resultLabel: permissionResult?.name,
      answeredNote: permissionResult?.note,
      answeredDevice: permissionResult?.device,
    };
  }
  const askedBy = asObj(raw.askedBy);
  const askingBotId = str(askedBy?.botId);
  return {
    id,
    workSessionId,
    workSessionTitle: str(raw.workSessionTitle),
    workAgentId: str(raw.workAgentId, 'claude-code'),
    workHostId: raw.workHostId === null ? null : optStr(raw.workHostId),
    workHostName: optStr(raw.workHostName),
    toolTitle,
    toolTitleMessage,
    toolKind,
    locations,
    rawInput: optStr(raw.rawInput),
    permission,
    permissionResult,
    reason: optStr(raw.reason),
    askedBy: askingBotId.length > 0 ? { botId: askingBotId, botName: str(askedBy?.botName) } : undefined,
    after: optStr(raw.after),
  };
}

function parseSchedule(trigger: unknown): BotRoutineSchedule | undefined {
  const trig = asObj(trigger);
  const sched = asObj(trig?.schedule);
  if (sched === undefined) return undefined;
  const every = str(sched.every);
  if (every.length === 0) return undefined;
  return {
    every,
    hours: every === 'hours' ? Math.round(num(sched.hours, 1)) : undefined,
    hour: Math.round(num(sched.hour, 0)),
    minute: Math.round(num(sched.minute, 0)),
  };
}

function formatScheduleSummary(trigger: unknown): string {
  const sched = parseSchedule(trigger);
  if (sched === undefined) return '';
  const every = sched.every;
  const hour = sched.hour ?? 0;
  const minute = sched.minute ?? 0;
  const hh = hour < 10 ? `0${hour}` : `${hour}`;
  const mm = minute < 10 ? `0${minute}` : `${minute}`;
  if (every === 'hours') {
    const hours = sched.hours ?? 1;
    return `Every ${hours}h`;
  }
  if (every === 'day') return `Daily ${hh}:${mm}`;
  if (every === 'weekdays') return `Weekdays ${hh}:${mm}`;
  if (every === 'week') return `Weekly ${hh}:${mm}`;
  if (every === 'month') return `Monthly ${hh}:${mm}`;
  return every;
}

export function parseBotRoutines(value: unknown, hostId: string): BotRoutineSummary[] {
  const raw = asObj(value);
  if (raw === undefined) return [];
  const out: BotRoutineSummary[] = [];
  for (const item of asArr(raw.routines)) {
    const obj = asObj(item);
    if (obj === undefined) continue;
    const id = str(obj.id);
    if (id.length === 0) continue;
    out.push({
      id,
      hostId,
      name: str(obj.name),
      prompt: str(obj.prompt),
      enabled: bool(obj.enabled, false),
      botId: optStr(obj.botId),
      projectPath: optStr(obj.projectPath),
      scheduleSummary: formatScheduleSummary(obj.trigger),
      schedule: parseSchedule(obj.trigger),
    });
  }
  return out;
}

function parseSingleConfigOption(value: unknown): SessionConfig | undefined {
  const option = asObj(value);
  if (option === undefined) return undefined;
  const id = str(option.id);
  if (id.length === 0) return undefined;
  const choices: ConfigChoice[] = [];
  for (const c of asArr(option.choices)) {
    const item = asObj(c);
    if (item === undefined) continue;
    choices.push({
      value: str(item.value),
      name: str(item.name),
      group: optStr(item.group),
      description: optStr(item.description),
      nameMessage: parseHostMessage(item.nameTemplate),
      descriptionMessage: parseHostMessage(item.descriptionTemplate),
      modelId: optStr(item.modelId),
    });
  }
  const pending = parsePendingConfig(option.pending);
  const parsed: SessionConfig = {
    id,
    category: str(option.category),
    name: str(option.name),
    description: optStr(option.description),
    type: optStr(option.type),
    idleOnly: option.idleOnly === true,
    defaultValue: typeof option.defaultValue === 'boolean' ? option.defaultValue : option.defaultValue === null ? null : undefined,
    value: typeof option.value === 'boolean' ? option.value : str(option.value),
    choices,
  };
  if (pending !== undefined) parsed.pending = pending;
  return parsed;
}

export function parseAgentStartOptions(value: unknown): AgentStartOptions[] {
  const out: AgentStartOptions[] = [];
  for (const item of asArr(value)) {
    const obj = asObj(item);
    if (obj === undefined) continue;
    const agentId = str(obj.agentId);
    if (agentId.length === 0) continue;
    const config: SessionConfig[] = [];
    for (const c of asArr(obj.config)) {
      const parsed = parseSingleConfigOption(c);
      if (parsed !== undefined) config.push(parsed);
    }
    let levels: Record<string, SessionConfig> | undefined;
    const rawLevels = asObj(obj.levels);
    if (rawLevels !== undefined) {
      levels = {};
      for (const key of Object.keys(rawLevels)) {
        const parsed = parseSingleConfigOption(rawLevels[key]);
        if (parsed !== undefined) levels[key] = parsed;
      }
    }
    const rawNoLevels = asArr(obj.noLevels)
      .filter((entry: unknown): boolean => typeof entry === 'string' && entry.length > 0)
      .map((entry: unknown): string => entry as string);
    const noLevels: string[] | undefined = rawNoLevels.length > 0 ? rawNoLevels : undefined;
    let remembered: Record<string, string | boolean> | undefined;
    const rawRemembered = asObj(obj.remembered);
    if (rawRemembered !== undefined) {
      remembered = {};
      for (const key of Object.keys(rawRemembered)) {
        const val = rawRemembered[key];
        if (typeof val === 'string' || typeof val === 'boolean') {
          remembered[key] = val;
        }
      }
    }
    const startMode = optStr(obj.startMode);
    out.push({ agentId, config, levels, noLevels, remembered, startMode });
  }
  return out;
}

// MARK: - Encoders matching HostClient+Bots.swift

export function encodeBotAvatarCrop(crop: BotAvatarCrop): WireObj {
  return { x: crop.x, y: crop.y, scale: crop.scale };
}

function encodeAvatar(avatar: BotAvatar): WireObj {
  if (avatar.kind === 'monogram') {
    return {
      kind: 'monogram',
      text: avatar.text ?? 'B',
      palette: avatar.palette ?? 'fox',
    };
  }
  if (avatar.kind === 'image') {
    const obj: WireObj = { kind: 'image', file: avatar.file ?? '' };
    if (avatar.crop !== undefined) {
      obj.crop = encodeBotAvatarCrop(avatar.crop);
    }
    return obj;
  }
  if (avatar.kind === 'pack' && avatar.pack !== undefined) {
    const obj: WireObj = {
      kind: 'pack',
      packId: avatar.pack.packId,
      avatarId: avatar.pack.avatarId,
      mode: avatar.pack.mode,
      file: avatar.file ?? '',
    };
    if (avatar.palette !== undefined) obj.palette = avatar.palette;
    const files = avatar.pack.stateFiles;
    if (files !== undefined) {
      const states: WireObj = {};
      if (files.idle !== undefined) states.idle = files.idle;
      if (files.working !== undefined) states.working = files.working;
      if (files.needs !== undefined) states.needs = files.needs;
      if (files.paused !== undefined) states.paused = files.paused;
      if (files.done !== undefined) states.done = files.done;
      obj.stateFiles = states;
    }
    if (avatar.pack.rigFile !== undefined) obj.rigFile = avatar.pack.rigFile;
    if (avatar.pack.rigAssets !== undefined) obj.rigAssets = avatar.pack.rigAssets;
    return obj;
  }
  const obj: WireObj = {
    kind: 'preset',
    preset: avatar.preset ?? 'architect',
    palette: avatar.palette ?? 'fox',
  };
  if (avatar.set !== undefined) obj.set = avatar.set;
  if (avatar.outfit !== undefined) obj.outfit = avatar.outfit;
  return obj;
}

export function encodeBotGrant(grant: BotGrant): WireObj {
  if (grant.kind === 'project') {
    const obj: WireObj = { kind: 'project', hostId: grant.hostId, path: grant.path, level: grant.level };
    if (grant.hostName !== undefined) obj.hostName = grant.hostName;
    if (grant.name !== undefined) obj.name = grant.name;
    return obj;
  }
  if (grant.kind === 'folder') {
    const obj: WireObj = { kind: 'folder', hostId: grant.hostId, path: grant.path, level: grant.level };
    if (grant.hostName !== undefined) obj.hostName = grant.hostName;
    if (grant.name !== undefined) obj.name = grant.name;
    return obj;
  }
  if (grant.kind === 'computer') {
    const obj: WireObj = { kind: 'computer', hostId: grant.hostId, level: grant.level };
    if (grant.hostName !== undefined) obj.hostName = grant.hostName;
    return obj;
  }
  if (grant.kind === 'mcp_tool') {
    const obj: WireObj = { kind: 'mcp_tool', server: grant.server, tool: grant.tool };
    if (grant.grantedAt !== undefined) obj.grantedAt = grant.grantedAt;
    return obj;
  }
  const obj: WireObj = { kind: 'ssh', serverId: grant.serverId, level: grant.level };
  if (grant.name !== undefined) obj.name = grant.name;
  return obj;
}

export function encodeBotGrants(grants: BotGrant[]): WireObj[] {
  return grants.map(encodeBotGrant);
}

export function encodeBotChatStart(start: BotChatStart): WireObj {
  const obj: WireObj = {};
  if (start.agentId !== undefined) obj.agentId = start.agentId;
  if (start.model !== undefined) obj.model = start.model;
  if (start.effort !== undefined) obj.effort = start.effort;
  if (start.mode !== undefined) obj.mode = start.mode;
  return obj;
}

export function encodeBotChannelProject(project: BotChannelProject): WireObj {
  return {
    hostId: project.hostId,
    path: project.path,
    name: project.name,
  };
}

export function encodeBotCreatedBy(createdBy: BotCreatedBy): WireObj {
  const obj: WireObj = { kind: createdBy.kind, at: createdBy.at };
  if (createdBy.botId !== undefined) obj.botId = createdBy.botId;
  if (createdBy.botName !== undefined) obj.botName = createdBy.botName;
  if (createdBy.sessionId !== undefined) obj.sessionId = createdBy.sessionId;
  if (createdBy.sessionTitle !== undefined) obj.sessionTitle = createdBy.sessionTitle;
  if (createdBy.request !== undefined) obj.request = createdBy.request;
  return obj;
}

export function encodeBotNotify(notify: BotNotify): WireObj {
  return {
    waiting: notify.waiting,
    done: notify.done,
    failed: notify.failed,
  };
}

export function encodeBotCollab(collab: BotCollab): WireObj {
  return {
    acceptHandoffs: collab.acceptHandoffs,
    private: collab.isPrivate,
    exceptions: collab.exceptions,
  };
}

export function encodeBotRoutingProfile(routing: BotRoutingProfile): WireObj {
  const obj: WireObj = {
    acceptAutoRoute: routing.acceptAutoRoute,
    specialties: routing.specialties.slice(0, BOT_ROUTING_MAX_SPECIALTIES),
    examples: routing.examples.slice(0, BOT_ROUTING_MAX_EXAMPLES),
    defaultTarget: routing.defaultTarget !== null
      ? { hostId: routing.defaultTarget.hostId, projectPath: routing.defaultTarget.projectPath }
      : null,
  };
  return obj;
}

export function encodeBotSetPersonalParams(botId: string | null, routingMode?: BotRoutingMode): WireObj {
  const obj: WireObj = { botId };
  if (routingMode !== undefined) obj.routingMode = routingMode;
  return obj;
}

export function encodeBotReassignParams(params: BotReassignParams): WireObj {
  const targetObj: WireObj = params.target.kind === 'bot'
    ? { kind: 'bot', botId: params.target.botId }
    : { kind: 'self' };
  if (params.target.kind === 'self') {
    if (params.target.hostId !== undefined) targetObj.hostId = params.target.hostId;
    if (params.target.projectPath !== undefined) targetObj.projectPath = params.target.projectPath;
  }
  const obj: WireObj = { target: targetObj };
  if (params.requestId !== undefined && params.requestId.length > 0) {
    obj.requestId = params.requestId;
  } else if (params.handoffId !== undefined && params.handoffId.length > 0) {
    obj.handoffId = params.handoffId;
  }
  if (params.prompt !== undefined) {
    const trimmedPrompt = params.prompt.trim().slice(0, BOT_REASSIGN_PROMPT_CHARS);
    if (trimmedPrompt.length > 0) obj.prompt = trimmedPrompt;
  }
  if (params.rememberRule !== undefined) obj.rememberRule = params.rememberRule;
  if (params.ruleNote !== undefined) {
    const trimmed = params.ruleNote.trim().slice(0, BOT_REASSIGN_RULE_NOTE_CHARS);
    if (trimmed.length > 0) obj.ruleNote = trimmed;
  }
  return obj;
}

function encodeAuthorizedHosts(hosts: BotAuthorizedHost[]): WireObj[] {
  return hosts.map((h: BotAuthorizedHost): WireObj => {
    const obj: WireObj = {
      hostId: h.hostId,
      projectMode: h.projectMode,
      projects: h.projects.map((p: BotAuthorizedProject): WireObj => {
        const po: WireObj = { path: p.path };
        if (p.name !== undefined) po.name = p.name;
        return po;
      }),
    };
    if (h.hostName !== undefined) obj.hostName = h.hostName;
    if (h.extraFolders !== undefined) {
      obj.extraFolders = h.extraFolders.map((f: BotAuthorizedFolder): WireObj => {
        const fo: WireObj = { path: f.path, access: f.access };
        if (f.name !== undefined) fo.name = f.name;
        return fo;
      });
    }
    return obj;
  });
}

function encodeTargets(targets: BotTargetRef[]): WireObj[] {
  return targets.map((t: BotTargetRef): WireObj => {
    const obj: WireObj = { projectPath: t.projectPath };
    if (t.hostId !== undefined) obj.hostId = t.hostId;
    if (t.projectName !== undefined) obj.projectName = t.projectName;
    return obj;
  });
}

function encodeBotLimits(limits: Partial<BotLimits>): WireObj {
  const out: WireObj = {};
  if (limits.maxConcurrent !== undefined) out.maxConcurrent = limits.maxConcurrent;
  if (limits.maxDaily !== undefined) out.maxDaily = limits.maxDaily;
  if (limits.timeLimitMinutes !== undefined) out.timeLimitMinutes = limits.timeLimitMinutes;
  if (limits.maxUnattendedRounds !== undefined) out.maxUnattendedRounds = limits.maxUnattendedRounds;
  if (limits.inactivityLimitMinutes !== undefined) {
    out.inactivityLimitMinutes = limits.inactivityLimitMinutes;
  }
  return out;
}

function encodeBotWorkModel(work: BotWorkModel): WireObj {
  return {
    agentId: work.agentId,
    model: work.model,
    effort: work.effort,
  };
}

export function encodeBotDraft(draft: BotDraft): WireObj {
  const obj: WireObj = {
    name: draft.name,
    agentId: draft.agentId,
  };
  if (draft.handle !== undefined) obj.handle = draft.handle;
  if (draft.description !== undefined) obj.description = draft.description;
  if (draft.avatar !== undefined) obj.avatar = encodeAvatar(draft.avatar);
  if (draft.work !== undefined) obj.work = encodeBotWorkModel(draft.work);
  if (draft.model !== undefined) obj.model = draft.model;
  if (draft.effort !== undefined) obj.effort = draft.effort;
  if (draft.grants !== undefined) obj.grants = encodeBotGrants(draft.grants);
  if (draft.authorizedHosts !== undefined) obj.authorizedHosts = encodeAuthorizedHosts(draft.authorizedHosts);
  if (draft.unassignedTargetPolicy !== undefined) obj.unassignedTargetPolicy = draft.unassignedTargetPolicy;
  if (draft.targetMode !== undefined) obj.targetMode = draft.targetMode;
  if (draft.targets !== undefined) obj.targets = encodeTargets(draft.targets);
  if (draft.scope !== undefined) obj.scope = { level: draft.scope.level, web: draft.scope.web };
  if (draft.ownerPermissionMode !== undefined) obj.ownerPermissionMode = draft.ownerPermissionMode;
  if (draft.limits !== undefined) {
    obj.limits = encodeBotLimits(draft.limits);
  }
  if (draft.channels !== undefined) obj.channels = draft.channels;
  if (draft.roleMarkdown !== undefined) obj.roleMarkdown = draft.roleMarkdown;
  if (draft.createdBy !== undefined) obj.createdBy = encodeBotCreatedBy(draft.createdBy);
  if (draft.chatLevel !== undefined) obj.chatLevel = draft.chatLevel;
  if (draft.routing !== undefined) obj.routing = encodeBotRoutingProfile(draft.routing);
  return obj;
}

export function encodeBotChanges(changes: BotChanges): WireObj {
  const obj: WireObj = {};
  if (changes.name !== undefined) obj.name = changes.name;
  if (changes.handle !== undefined) obj.handle = changes.handle;
  if (changes.description !== undefined) obj.description = changes.description;
  if (changes.avatar !== undefined) obj.avatar = encodeAvatar(changes.avatar);
  if (changes.work === null) {
    obj.work = null;
  } else if (changes.work !== undefined) {
    obj.work = encodeBotWorkModel(changes.work);
  }
  if (changes.agentId !== undefined) obj.agentId = changes.agentId;
  if (changes.clearModel === true) {
    obj.model = null;
  } else if (changes.model !== undefined) {
    obj.model = changes.model;
  }
  if (changes.clearEffort === true) {
    obj.effort = null;
  } else if (changes.effort !== undefined) {
    obj.effort = changes.effort;
  }
  if (changes.grants !== undefined) obj.grants = encodeBotGrants(changes.grants);
  if (changes.authorizedHosts !== undefined) obj.authorizedHosts = encodeAuthorizedHosts(changes.authorizedHosts);
  if (changes.unassignedTargetPolicy !== undefined) obj.unassignedTargetPolicy = changes.unassignedTargetPolicy;
  if (changes.targetMode !== undefined) obj.targetMode = changes.targetMode;
  if (changes.targets !== undefined) obj.targets = encodeTargets(changes.targets);
  if (changes.scope !== undefined) obj.scope = { level: changes.scope.level, web: changes.scope.web };
  if (changes.ownerPermissionMode !== undefined) obj.ownerPermissionMode = changes.ownerPermissionMode;
  if (changes.limits !== undefined) {
    obj.limits = encodeBotLimits(changes.limits);
  }
  if (changes.channels !== undefined) obj.channels = changes.channels;
  if (changes.roleMarkdown !== undefined) obj.roleMarkdown = changes.roleMarkdown;
  if (changes.paused !== undefined) obj.paused = changes.paused;
  if (changes.chatLevel !== undefined) obj.chatLevel = changes.chatLevel;
  if (changes.notify !== undefined) obj.notify = encodeBotNotify(changes.notify);
  if (changes.collab !== undefined) obj.collab = encodeBotCollab(changes.collab);
  if (changes.clearRouting === true || changes.routing === null) {
    obj.routing = null;
  } else if (changes.routing !== undefined) {
    obj.routing = encodeBotRoutingProfile(changes.routing);
  }
  return obj;
}

export function encodeBotDispatchParams(params: BotDispatchParams): WireObj {
  const obj: WireObj = {
    botId: params.botId,
    targetHostId: params.targetHostId,
    projectPath: params.projectPath,
    title: params.title,
    prompt: params.prompt,
  };
  if (params.agentId !== undefined) obj.agentId = params.agentId;
  if (params.hasModel === true) {
    obj.model = params.model ?? null;
  } else if (params.model !== undefined) {
    obj.model = params.model;
  }
  if (params.worktree !== undefined) obj.worktree = params.worktree;
  if (params.sourceSessionId !== undefined) obj.sourceSessionId = params.sourceSessionId;
  if (params.hasSourceHostId === true) {
    obj.sourceHostId = params.sourceHostId ?? null;
  }
  return obj;
}

export function encodeBotChannelConfigPatch(patch: BotChannelConfigPatch): WireObj {
  const obj: WireObj = {};
  if (patch.enabled !== undefined) obj.enabled = patch.enabled;
  if (patch.hasDefaultBotId === true) {
    obj.defaultBotId = patch.defaultBotId ?? null;
  }
  if (patch.ownerIds !== undefined) obj.ownerIds = patch.ownerIds;
  if (patch.allowGroupMention !== undefined) obj.allowGroupMention = patch.allowGroupMention;
  if (patch.allowedChatIds !== undefined) obj.allowedChatIds = patch.allowedChatIds;
  return obj;
}

export function encodeBotChannelBindingPatch(patch: BotChannelBindingPatch): WireObj {
  const obj: WireObj = {};
  if (patch.enabled !== undefined) obj.enabled = patch.enabled;
  if (patch.replyMode !== undefined) obj.replyMode = patch.replyMode;
  if (patch.replyLength !== undefined) obj.replyLength = patch.replyLength;
  if (patch.scope !== undefined) obj.scope = patch.scope;
  if (patch.maxLevel !== undefined) {
    obj.maxLevel = patch.maxLevel;
  }
  if (patch.hasStart === true) {
    obj.start = patch.start !== undefined && patch.start !== null ? encodeBotChatStart(patch.start) : null;
  } else if (patch.start !== undefined && patch.start !== null) {
    obj.start = encodeBotChatStart(patch.start);
  }
  if (patch.hasProject === true) {
    obj.project = patch.project !== undefined && patch.project !== null ? encodeBotChannelProject(patch.project) : null;
  } else if (patch.project !== undefined && patch.project !== null) {
    obj.project = encodeBotChannelProject(patch.project);
  }
  return obj;
}

export function encodeBotWebhookInput(input: BotWebhookInput): WireObj {
  const obj: WireObj = {};
  if (input.name !== undefined) obj.name = input.name;
  if (input.instruction !== undefined) obj.instruction = input.instruction;
  if (input.maxLevel !== undefined) {
    obj.maxLevel = input.maxLevel;
  }
  if (input.hasCallbackUrl === true) {
    obj.callbackUrl = input.callbackUrl ?? null;
  } else if (input.callbackUrl !== undefined) {
    obj.callbackUrl = input.callbackUrl;
  }
  if (input.enabled !== undefined) obj.enabled = input.enabled;
  if (input.authMode !== undefined) obj.authMode = input.authMode;
  if (input.hasAuthHeader === true) {
    obj.authHeader = input.authHeader !== undefined && input.authHeader !== null
      ? (cleanBotWebhookAuthHeader(input.authHeader) ?? null)
      : null;
  } else if (input.authHeader === null) {
    obj.authHeader = null;
  } else if (input.authHeader !== undefined) {
    const cleaned = cleanBotWebhookAuthHeader(input.authHeader);
    if (cleaned !== undefined) obj.authHeader = cleaned;
  }
  if (input.hasProject === true) {
    obj.project = input.project !== undefined && input.project !== null ? encodeBotChannelProject(input.project) : null;
  } else if (input.project !== undefined && input.project !== null) {
    obj.project = encodeBotChannelProject(input.project);
  }
  return obj;
}
