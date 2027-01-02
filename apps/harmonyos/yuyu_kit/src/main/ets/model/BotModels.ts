// Domain models and pure helpers for Kettu Bots, ported 1:1 from Kettu for iOS
// (YuyuKit/BotTypes.swift and YuyuKit/BotDispatchHelpers.swift).
// Field names match the host JSON contract; timestamps are milliseconds since 1970.

import type { BotChatPage } from './BotChatPages';
import type { BotLimits } from './BotLimits';
import type { ConfigChoice, SessionSummary } from './DomainModels';
import { hostMessageText } from '../yuyu/HostMessage';
import type { HostMessage } from '../yuyu/HostMessage';
import {
  botPermissionHarness,
  defaultBotPermissionMode,
  hasRankedPermissionHarness,
  isBotChatDefaultCandidate,
  isBotChatOutsideGroup,
  isExactBotFullAccessMode,
  isBotPermissionModeAllowed,
  minBotGrantLevel,
  normalizeBotPermissionModeAlias,
  widestAllowedRankedPermissionMode,
} from './BotModelsV2';
import type {
  BotDeliverable,
  BotReassignRef,
  BotRoutingMode,
  BotRoutingProfile,
} from './PersonalAgentModels';
import type {
  BotAuthorizedFolder,
  BotChannelConnectionSpec,
  BotChannelConnectionView,
  BotChannelMode,
  BotChannelProject,
  BotChannelReplyWait,
  BotChat,
  BotChatStart,
  BotCollab,
  BotCreatedBy,
  BotDelivery,
  BotFolderAccess,
  BotGrant,
  BotGrantAsk,
  BotGrantComputer,
  BotGrantFolder,
  BotGrantLevel,
  BotGrantProject,
  BotHandoffDispatchRef,
  BotHandoffView,
  BotNotify,
  BotPausedCall,
  BotProposerInfo,
  BotWebhook,
  BotWebhookDelivery,
} from './BotModelsV2';

export type BotAvatarPreset =
  'whale' | 'fox' | 'elephant' | 'penguin' | 'rabbit' | 'bear' |
  'owl' | 'lion' | 'turtle' | 'snail' | 'bat' | 'lamb';

/** The twelve flat origami animals a preset avatar draws, in desktop picker order. */
export const BOT_AVATAR_PRESETS: BotAvatarPreset[] = [
  'whale',
  'fox',
  'elephant',
  'penguin',
  'rabbit',
  'bear',
  'owl',
  'lion',
  'turtle',
  'snail',
  'bat',
  'lamb',
];

/** The eight animals that have a 1:1 legacy preset id for pre-v0.1.47 hosts. */
export const LEGACY_COMPATIBLE_BOT_AVATAR_PRESETS: BotAvatarPreset[] = [
  'whale',
  'fox',
  'elephant',
  'penguin',
  'rabbit',
  'bear',
  'owl',
  'lion',
];

export type BotAvatarPalette = 'fox' | 'slate' | 'sage' | 'indigo' | 'amber' | 'rose' | 'cyan' | 'plum';

export const BOT_AVATAR_PALETTES: BotAvatarPalette[] = [
  'fox', 'slate', 'sage', 'indigo', 'amber', 'rose', 'cyan', 'plum',
];

export function isBotAvatarPalette(value: string): value is BotAvatarPalette {
  return value === 'fox' || value === 'slate' || value === 'sage' || value === 'indigo' ||
    value === 'amber' || value === 'rose' || value === 'cyan' || value === 'plum';
}

export function isBotAvatarPreset(value: string): value is BotAvatarPreset {
  return value === 'whale' || value === 'fox' || value === 'elephant' || value === 'penguin' ||
    value === 'rabbit' || value === 'bear' || value === 'owl' || value === 'lion' ||
    value === 'turtle' || value === 'snail' || value === 'bat' || value === 'lamb';
}

export function isLegacyOnlyBotAvatarPreset(value: string): boolean {
  return value === 'architect' || value === 'sentinel' || value === 'scribe' ||
    value === 'courier' || value === 'compass' || value === 'anvil' || value === 'spark';
}

/** A preset id, or an old host id read as its closest animal; null when it is neither. */
export function botAvatarPreset(value: string | undefined): BotAvatarPreset | null {
  if (value === undefined) return null;
  if (isBotAvatarPreset(value)) return value;
  switch (value) {
    case 'architect': return 'fox';
    case 'sentinel': return 'penguin';
    case 'scribe': return 'bear';
    case 'courier': return 'rabbit';
    case 'compass': return 'lion';
    case 'anvil': return 'elephant';
    case 'spark': return 'whale';
    default: return null;
  }
}

/** Resolves any new or legacy preset id to one of the twelve origami animals, defaulting to fox. */
export function resolveBotAvatarPreset(value: string | undefined): BotAvatarPreset {
  return botAvatarPreset(value) ?? 'fox';
}

export function botAvatarAnimalName(preset: string): BotAvatarPreset {
  return resolveBotAvatarPreset(preset);
}

/** Maps a canonical animal preset (or legacy id) to the legacy preset id accepted by pre-v0.1.47 hosts. */
export function toLegacyBotAvatarPreset(preset: string | undefined): string {
  switch (resolveBotAvatarPreset(preset)) {
    case 'fox': return 'architect';
    case 'owl': return 'owl';
    case 'penguin': return 'sentinel';
    case 'bear': return 'scribe';
    case 'rabbit': return 'courier';
    case 'lion': return 'compass';
    case 'elephant': return 'anvil';
    case 'whale': return 'spark';
    default: return 'architect';
  }
}

/** Returns true when any bot in the list already uses a non-ambiguous canonical origami preset id. */
export function hostBotsShowOrigamiSupport(hostBots: BotView[]): boolean {
  for (let i = 0; i < hostBots.length; i++) {
    const av = hostBots[i].avatar;
    if (av.kind !== 'preset' || av.preset === undefined) continue;
    if (av.preset !== 'owl' && isBotAvatarPreset(av.preset)) return true;
  }
  return false;
}

/** Returns true when a host supports the twelve new origami preset ids (Kettu desktop v0.1.47+). */
export function hostSupportsOrigamiBotAvatars(
  hostVersion: string | undefined,
  hostBots: BotView[] = [],
): boolean {
  let sawLegacyOnly = false;
  for (let i = 0; i < hostBots.length; i++) {
    const av = hostBots[i].avatar;
    if (av.kind !== 'preset' || av.preset === undefined) continue;
    if (av.preset !== 'owl' && isBotAvatarPreset(av.preset)) return true;
    if (isLegacyOnlyBotAvatarPreset(av.preset)) sawLegacyOnly = true;
  }
  const trimmed = (hostVersion ?? '').trim().replace(/^[vV]/, '');
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(trimmed);
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major === 0 && minor === 0 && patch === 0) return !sawLegacyOnly;
  if (major > 0) return true;
  if (minor > 1) return true;
  return minor === 1 && patch >= 47;
}

/** Detects host rejection of new origami avatar preset ids on older hosts. */
export function isInvalidBotAvatarError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes('avatar is invalid') || lower.includes('invalid bot avatar');
}

/**
 * Converts a BotAvatar to a wire avatar compatible with the target host. The set and outfit go
 * along as they are, ids only a newer app draws included, so a save keeps them.
 */
export function wireBotAvatarForHost(avatar: BotAvatar, supportsOrigamiPresets: boolean): BotAvatar {
  if (avatar.kind !== 'preset') return avatar;
  const canonical = resolveBotAvatarPreset(avatar.preset);
  const preset = supportsOrigamiPresets ? canonical : toLegacyBotAvatarPreset(canonical);
  const wire: BotAvatar = {
    kind: 'preset',
    preset,
    palette: avatar.palette ?? defaultBotPalette(canonical),
  };
  if (avatar.set !== undefined) wire.set = avatar.set;
  if (avatar.outfit !== undefined) wire.outfit = avatar.outfit;
  return wire;
}

/** The sets this app draws a preset in; each fills the twelve preset ids with its own cast. */
export type BotAvatarSet = 'geo' | 'blob';

export const BOT_AVATAR_SETS: BotAvatarSet[] = ['geo', 'blob'];

/** What a geometric monster can wear. */
export type BotAvatarOutfit = 'none' | 'glasses' | 'phones' | 'party' | 'crown' | 'bowtie';

export const BOT_AVATAR_OUTFITS: BotAvatarOutfit[] = ['none', 'glasses', 'phones', 'party', 'crown', 'bowtie'];

/** Whether `value` can be a set or outfit id, as the host checks it. */
export function isBotAvatarLookId(value: string): boolean {
  return /^[a-z][a-z0-9-]{0,31}$/.test(value);
}

/** The set a preset is drawn in here: `geo` when it names none, or one this app does not draw. */
export function botAvatarDrawnSet(avatar: BotAvatar): BotAvatarSet {
  if (avatar.kind !== 'preset') return 'geo';
  return avatar.set === 'blob' ? 'blob' : 'geo';
}

/** What a preset wears here: only the `geo` set has outfits. */
export function botAvatarDrawnOutfit(avatar: BotAvatar): BotAvatarOutfit {
  if (avatar.kind !== 'preset' || botAvatarDrawnSet(avatar) !== 'geo') return 'none';
  for (let i = 0; i < BOT_AVATAR_OUTFITS.length; i++) {
    if (BOT_AVATAR_OUTFITS[i] === avatar.outfit) return BOT_AVATAR_OUTFITS[i];
  }
  return 'none';
}

export function defaultBotPalette(preset: string): BotAvatarPalette {
  switch (resolveBotAvatarPreset(preset)) {
    case 'fox': return 'fox';
    case 'owl': return 'indigo';
    case 'penguin': return 'amber';
    case 'bear': return 'sage';
    case 'rabbit': return 'rose';
    case 'lion': return 'cyan';
    case 'elephant': return 'slate';
    case 'whale': return 'plum';
    case 'turtle': return 'sage';
    case 'snail': return 'amber';
    case 'bat': return 'indigo';
    case 'lamb': return 'rose';
    default: return 'fox';
  }
}

export interface BotAvatarCrop {
  x: number;
  y: number;
  scale: number;
}

export type BotAvatarKind = 'preset' | 'monogram' | 'image' | 'pack';

/** Whether a pack picture stands on a colored tile or fills it. */
export type BotAvatarPackMode = 'tinted' | 'fullBleed';

/** The picture a pack drew for each state, where it drew one. */
export interface BotAvatarStateFiles {
  idle?: string;
  working?: string;
  needs?: string;
  paused?: string;
  done?: string;
}

/** What a Bot keeps of a character from an avatar pack. Its main picture is the avatar's `file`. */
export interface BotAvatarPack {
  packId: string;
  avatarId: string;
  mode: BotAvatarPackMode;
  stateFiles?: BotAvatarStateFiles;
  /** The desktop app's moving version, kept so that it goes back as it came. */
  rigFile?: string;
  rigAssets?: string[];
}

export interface BotAvatar {
  kind: BotAvatarKind;
  preset?: string;
  palette?: BotAvatarPalette;
  /**
   * A preset's set and outfit as the host stores them, ids only a newer app draws included;
   * undefined when the avatar names none, which the host reads as keeping the stored one.
   */
  set?: string;
  outfit?: string;
  text?: string;
  /** Picture in the Bot's folder on its computer: the upload, or the still one of a pack avatar. */
  file?: string;
  crop?: BotAvatarCrop;
  pack?: BotAvatarPack;
}

/** Whether the avatar is a picture kept on the Bot's computer. */
export function isPictureAvatar(avatar: BotAvatar): boolean {
  return avatar.kind === 'image' || avatar.kind === 'pack';
}

/** The picture a pack avatar shows for a status, as on the desktop: its own, or else the main one. */
export function botPackPicture(avatar: BotAvatar, status: BotStatus | ''): string {
  const files = avatar.pack?.stateFiles;
  let own = files?.idle;
  if (status === 'running') own = files?.working;
  if (status === 'needs_you') own = files?.needs;
  if (status === 'paused') own = files?.paused;
  return own ?? avatar.file ?? '';
}

/**
 * What a row shows of a Bot besides its state. It belongs in the key of every list of Bots: a row
 * whose key stays the same keeps the name and avatar it was first drawn with.
 */
export function botFaceKey(bot: BotView): string {
  return `${JSON.stringify(bot.avatar)}:${bot.name}`;
}

export function defaultBotAvatar(): BotAvatar {
  return { kind: 'preset', preset: 'fox', palette: 'fox' };
}

export type BotStatus = 'needs_you' | 'running' | 'paused' | 'idle';

export type BotChannelConnectionState = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface BotPairingCode {
  code: string;
  expiresAt: number;
}

export interface BotChannelBinding {
  enabled: boolean;
  replyMode?: string;
  replyLength?: string;
  scope?: string[];
  maxLevel?: BotGrantLevel;
  start?: BotChatStart;
  project?: BotChannelProject;
  choosesWhoAsks?: boolean;
  access?: Record<string, string>;
}

export type BotChannelsConfig = Record<string, BotChannelBinding>;

export interface BotChannelConfig {
  enabled: boolean;
  defaultBotId?: string | null;
  ownerIds: string[];
  allowGroupMention: boolean;
  allowedChatIds: string[];
}

export function standardBotChannelConfig(): BotChannelConfig {
  return {
    enabled: false,
    defaultBotId: null,
    ownerIds: [],
    allowGroupMention: false,
    allowedChatIds: [],
  };
}

export interface BotChannelCapabilities {
  direct?: boolean;
  group?: boolean;
  pairing?: boolean;
  replyModes?: string[];
  scopes?: boolean;
  sharedApp?: boolean;
}

export interface BotChannelView {
  hostId: string;
  channelKey: string;
  pluginId: string;
  pluginName: string;
  pluginTitle: string;
  pluginIcon?: string;
  channelId: string;
  title: Record<string, string>;
  description?: Record<string, string>;
  shortLabel: string;
  capabilities: BotChannelCapabilities;
  howToAsk: string;
  missingRequiredSettings: string[];
  config: BotChannelConfig;
  state: BotChannelConnectionState;
  detail?: string;
  connectedAt?: number;
  pairingCode?: BotPairingCode;
  mode?: BotChannelMode;
  connection?: BotChannelConnectionSpec;
  connections?: BotChannelConnectionView[];
  replyReview?: boolean;
}

export function botChannelDefaultReplyMode(ch?: BotChannelView): string {
  return ch?.replyReview === false ? 'auto' : 'review_first';
}

export function botChannelEffectiveMode(ch: BotChannelView): BotChannelMode {
  if (ch.mode !== undefined) return ch.mode;
  if (ch.connection !== undefined) return 'connections';
  return 'shared';
}

export function botChannelConnectionFor(
  ch: BotChannelView,
  botId: string,
): BotChannelConnectionView | undefined {
  if (ch.connections === undefined) return undefined;
  for (let i = 0; i < ch.connections.length; i++) {
    if (ch.connections[i].botId === botId) return ch.connections[i];
  }
  return undefined;
}

export function botChannelTakesPrivateChats(ch: BotChannelView, botId: string): boolean {
  return botChannelEffectiveMode(ch) === 'connections' &&
    ch.capabilities.direct === true &&
    botChannelConnectionFor(ch, botId) !== undefined;
}

export interface BotChannelTestResult {
  ok: boolean;
  label?: string;
  error?: string;
  errorMessage?: HostMessage;
  conflict?: boolean;
}

export interface BotChannelConfigPatch {
  enabled?: boolean;
  hasDefaultBotId?: boolean;
  defaultBotId?: string | null;
  ownerIds?: string[];
  allowGroupMention?: boolean;
  allowedChatIds?: string[];
}

export interface BotChannelBindingPatch {
  enabled?: boolean;
  replyMode?: string;
  replyLength?: string;
  scope?: string[];
  maxLevel?: BotGrantLevel;
  hasStart?: boolean;
  start?: BotChatStart | null;
  hasProject?: boolean;
  project?: BotChannelProject | null;
}

export type PermissionScopeLevel = 'read' | 'edit' | 'commands';

export const PERMISSION_SCOPE_LEVELS: PermissionScopeLevel[] = ['read', 'edit', 'commands'];

export interface PermissionScope {
  level: PermissionScopeLevel;
  web: boolean;
}

export function standardPermissionScope(): PermissionScope {
  return { level: 'read', web: false };
}

export type BotTargetMode = 'local' | 'selected' | 'all' | string;
export type BotHostProjectMode = 'all_projects' | 'selected_projects';
export type BotUnassignedTargetPolicy = 'ask' | 'deny' | string;

export interface BotAuthorizedProject {
  path: string;
  name?: string;
}

export interface BotAuthorizedHost {
  hostId: string | null;
  hostName?: string;
  projectMode: BotHostProjectMode;
  projects: BotAuthorizedProject[];
  extraFolders?: BotAuthorizedFolder[];
}

export interface BotTargetRef {
  hostId?: string | null;
  projectPath: string;
  projectName?: string;
}

export type { BotLimits } from './BotLimits';
export { standardBotLimits } from './BotLimits';

export const BOT_IDLE_THRESHOLD_MS: number = 30 * 24 * 60 * 60 * 1000;
export const BOT_DEFAULT_CHAT_LEVEL: BotGrantLevel = 'commands';

export interface BotChannelHold {
  kind: 'channel';
  channelKey: string;
}

export interface BotWorkModel {
  agentId: string;
  model: string | null;
  effort: string | null;
}

export interface BotSpendCost {
  currency: string;
  amount: number;
}

export interface BotSessionSpend {
  costs: BotSpendCost[];
  tokens: number;
  unpricedTokens: number;
}

export interface BotSpend {
  chat: BotSessionSpend;
  work: BotSessionSpend;
  missingHosts: string[];
}

export interface BotView {
  showWorkInProjects?: boolean;
  id: string;
  hostId: string;
  name: string;
  handle: string;
  description: string;
  avatar: BotAvatar;
  /** Absent to follow the conversation dispatching the work. */
  work?: BotWorkModel;
  agentId: string;
  model?: string;
  effort?: string;
  grants?: BotGrant[];
  authorizedHosts?: BotAuthorizedHost[];
  unassignedTargetPolicy?: BotUnassignedTargetPolicy;
  targetMode?: BotTargetMode;
  targets: BotTargetRef[];
  scope: PermissionScope;
  ownerPermissionMode?: string;
  limits: BotLimits;
  channels?: BotChannelsConfig;
  grantHolds?: BotChannelHold[];
  webhooks?: BotWebhook[];
  paused: boolean;
  mainSessionId?: string;
  defaultChatId?: string;
  chats?: BotChat[];
  chatPage?: BotChatPage;
  chatLevel?: BotGrantLevel;
  notify?: BotNotify;
  collab?: BotCollab;
  routing?: BotRoutingProfile;
  roleChangedAt?: number;
  createdBy?: BotCreatedBy;
  lastWorkAt?: number;
  lastFinishedAt?: number;
  idleDismissedAt?: number;
  createdAt: number;
  updatedAt: number;
  roleMarkdown: string;
  status: BotStatus;
  activeCount: number;
  needsYouCount: number;
  pendingHostCount: number;
  todayCount: number;
  memoryCount: number;
  lastActivityAt?: number;
  unread?: boolean;
  webhookBaseUrl?: string;
  webhookDeliveries?: BotWebhookDelivery[];
  channelReplies?: BotChannelReplyWait[];
  handoffs?: BotHandoffView[];
  grantAsks?: BotGrantAsk[];
  pausedCalls?: BotPausedCall[];
}

export interface BotDraft {
  name: string;
  handle?: string;
  description?: string;
  avatar?: BotAvatar;
  work?: BotWorkModel;
  agentId: string;
  model?: string;
  effort?: string;
  grants?: BotGrant[];
  authorizedHosts?: BotAuthorizedHost[];
  unassignedTargetPolicy?: BotUnassignedTargetPolicy;
  targetMode?: BotTargetMode;
  targets?: BotTargetRef[];
  scope?: PermissionScope;
  ownerPermissionMode?: string;
  limits?: BotLimits;
  channels?: BotChannelsConfig;
  roleMarkdown?: string;
  createdBy?: BotCreatedBy;
  chatLevel?: BotGrantLevel;
  routing?: BotRoutingProfile;
}

export interface BotChanges {
  name?: string;
  handle?: string;
  description?: string;
  avatar?: BotAvatar;
  /** Null returns to following the dispatching conversation. */
  work?: BotWorkModel | null;
  agentId?: string;
  model?: string;
  effort?: string;
  clearModel?: boolean;
  clearEffort?: boolean;
  grants?: BotGrant[];
  baseGrants?: BotGrant[];
  authorizedHosts?: BotAuthorizedHost[];
  unassignedTargetPolicy?: BotUnassignedTargetPolicy;
  targetMode?: BotTargetMode;
  targets?: BotTargetRef[];
  scope?: PermissionScope;
  ownerPermissionMode?: string;
  limits?: Partial<BotLimits>;
  channels?: BotChannelsConfig;
  roleMarkdown?: string;
  paused?: boolean;
  chatLevel?: BotGrantLevel | null;
  notify?: BotNotify;
  collab?: BotCollab;
  routing?: BotRoutingProfile | null;
  clearRouting?: boolean;
}

export interface BotHostProject {
  path: string;
  name: string;
}

export interface BotHostAgent {
  id: string;
  name: string;
  ready: boolean;
  mcp: boolean;
}

export interface BotHostLoad {
  cpuPct?: number;
  memPct?: number;
  workingSessions: number;
}

export interface BotHostTarget {
  hostId: string | null;
  name: string;
  platform: string;
  online: boolean;
  isSelf: boolean;
  projects: BotHostProject[];
  projectsUnavailable?: boolean;
  extraFolders?: BotAuthorizedFolder[];
  agents: BotHostAgent[];
  load?: BotHostLoad;
}

export type BotWorkspaceEntryKind = 'file' | 'folder';

export interface BotWorkspaceEntry {
  name: string;
  path: string;
  kind: BotWorkspaceEntryKind;
  size: number;
  itemCount?: number;
  updatedAt: number;
}

export interface BotWorkspaceList {
  botId: string;
  displayPath: string;
  currentPath: string;
  totalBytes: number;
  entries: BotWorkspaceEntry[];
}

export interface BotWorkspaceMediaFile {
  name: string;
  kind: 'image' | 'video' | 'audio' | 'document' | 'other';
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  mtimeMs?: number;
  version?: string;
}

export interface BotWorkspaceFileContent {
  path: string;
  content: string;
  truncated: boolean;
  size: number;
  binary: boolean;
  workspacePath?: string;
  mediaFile?: BotWorkspaceMediaFile;
}

export type BotRequestStatus =
  'received' | 'queued' | 'waiting_host' | 'running' | 'waiting_user' |
  'approval_timeout' | 'delivered' | 'failed' | 'cancelled' | 'expired' | string;

export function botRequestHoldsSlot(status: BotRequestStatus): boolean {
  return status === 'running' || status === 'waiting_user';
}

export function isBotRequestWorking(status: BotRequestStatus): boolean {
  return status === 'received' || status === 'queued' || status === 'running' || status === 'waiting_user';
}

export function isBotRequestTerminal(status: BotRequestStatus): boolean {
  return status === 'delivered' || status === 'failed' || status === 'cancelled' || status === 'expired';
}

export type BotRequestSourceKind = 'main' | 'mention' | 'handoff' | 'channel' | 'routine' | 'webhook' | string;

export function isExternalBotSource(kind: BotRequestSourceKind): boolean {
  return kind !== 'main' && kind !== 'mention' && kind !== 'handoff' && kind.length > 0;
}

export interface BotRequestSource {
  kind: BotRequestSourceKind;
  sessionId?: string;
  hostId?: string;
  channelKey?: string;
  channelTitle?: string;
  channelShortLabel?: string;
  deliveryId?: string;
  chatId?: string;
  threadId?: string;
  messageId?: string;
  senderLabel?: string;
  webhookId?: string;
  webhookKey?: string;
  handoffId?: string;
  routineId?: string;
  runId?: string;
  asked?: string;
  externalUrl?: string;
  repliedAt?: number;
}

export interface BotRequest {
  id: string;
  hostId: string;
  botId: string;
  title: string;
  prompt: string;
  source: BotRequestSource;
  targetHostId?: string | null;
  targetHostName: string;
  targetPlatform: string;
  projectPath: string;
  projectName: string;
  extraFolder?: boolean;
  folderAccess?: BotFolderAccess;
  workspace?: boolean;
  parentRequestId?: string;
  handedOff?: boolean;
  handoffChain?: string[];
  handoffOrigin?: string;
  agentId: string;
  model?: string;
  effort?: string;
  scope: PermissionScope;
  permissionMode?: string;
  level?: BotGrantLevel;
  worktree: boolean;
  branch?: string;
  sessionId?: string;
  status: BotRequestStatus;
  summary?: string;
  error?: string;
  errorMessage?: HostMessage;
  failureSeen?: boolean;
  dedupKey?: string;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  endedAt?: number;
  archivedAt?: number;
  workedMs?: number;
  waitingSince?: number;
  waitingUserSince?: number;
  askedAt?: number;
  releasedAt?: number;
  cutAt?: number;
  reconnectedAt?: number;
  interruptions?: number;
  taskId?: string;
  attempt?: number;
  supersededBy?: string;
  waitsFor?: string;
  waitsForWriter?: boolean;
  queuedSince?: number;
  queueAt?: number;
  inPlace?: boolean;
  waitingTitle?: string;
  /** Beside a title only. */
  waitingTitleMessage?: HostMessage;
  escalatedEntryId?: string;
  escalatedSessionId?: string;
  delivery?: BotDelivery;
  reassignedTo?: BotReassignRef;
  reassignedFrom?: BotReassignRef;
  deliverables?: BotDeliverable[];
  routingReason?: string;
}

export function botRequestQueueOrderKey(req: BotRequest): number {
  return req.queueAt ?? req.createdAt;
}

/** What a job says of itself. That it waits for its computer comes without a message, so it is worded here. */
export function botRequestSummary(req: BotRequest, shown: string): string | undefined {
  if (req.status !== 'waiting_host' || req.targetHostName.length === 0) return req.summary;
  return hostMessageText({ key: 'bot.work.waitsForHost', params: { host: req.targetHostName } }, shown) ?? req.summary;
}

export function botRequestGroupTaskId(req: BotRequest): string {
  return req.taskId ?? req.id;
}

export type BotSessionRole = 'main' | 'work';

export interface BotSessionRef {
  visibility?: 'project' | 'bot_private';
  botId: string;
  role: BotSessionRole;
  requestId?: string;
  homeHostId?: string;
  botName?: string;
  botHandle?: string;
  sourceKind?: BotRequestSourceKind;
}

export interface BotList {
  bots: BotView[];
  requests: BotRequest[];
  channels: BotChannelView[];
  personalBotId?: string | null;
  routingMode?: BotRoutingMode;
  /** The Bots by ID in the order the host keeps, empty until one is set. A host that keeps none sends none. */
  order?: string[];
}

export interface BotSendMainResult {
  sessionId: string;
  bot: BotView;
}

export interface BotDispatchParams {
  botId: string;
  targetHostId: string | null;
  projectPath: string;
  title: string;
  prompt: string;
  agentId?: string;
  hasModel?: boolean;
  model?: string | null;
  worktree?: boolean;
  sourceSessionId?: string;
  hasSourceHostId?: boolean;
  sourceHostId?: string | null;
}

export interface BotDispatchEntry {
  id: string;
  requestId: string;
  botId: string;
  title: string;
  targetHostId?: string | null;
  targetHostName: string;
  targetPlatform: string;
  projectPath: string;
  projectName: string;
  agentId: string;
  model?: string;
  branch?: string;
  scope: PermissionScope;
  sessionId?: string;
  status: BotRequestStatus;
  sourceKind?: BotRequestSourceKind;
  sourceLabel?: string;
  repliedAt?: number;
  summary?: string;
  error?: string;
  after?: string;
}

export type BotHandoffStatus = 'sent' | 'completed' | 'failed';

export interface BotHandoffEntry {
  id: string;
  botId: string;
  botName: string;
  botHandle: string;
  botSessionId?: string;
  prompt: string;
  status: BotHandoffStatus;
  summary?: string;
  dispatches?: BotHandoffDispatchRef[];
  fromBot?: boolean;
  title?: string;
  endedAt?: number;
  after?: string;
  handoffId?: string;
  reassignedTo?: BotReassignRef;
  reassignedFrom?: BotReassignRef;
  deliverables?: BotDeliverable[];
  routingReason?: string;
  targetHostId?: string | null;
  targetHostName?: string;
  projectPath?: string;
  projectName?: string;
  workspace?: boolean;
}

export type BotToolKind = 'skill' | 'mcp';

export interface BotToolItem {
  kind: BotToolKind;
  id: string;
  name: string;
  title?: string;
  source: string;
  via?: 'computer' | 'self';
}

export type BotChangeAction = 'create' | 'update' | 'delete' | 'role_edit';
export type BotChangeDecision = 'confirm' | 'decline';

export interface BotChangeCardFields {
  name: string;
  handle: string;
  description: string;
  avatar: BotAvatar;
  agentId: string;
  model?: string;
  effort?: string;
  grants?: BotGrant[];
  authorizedHosts?: BotAuthorizedHost[];
  targets: BotTargetRef[];
  scope: PermissionScope;
  limits: BotLimits;
  roleMarkdown?: string;
  keepSessions?: boolean;
  ownTools?: BotToolItem[];
  installedTools?: boolean;
  showWorkInProjects?: boolean;
  unassignedTargetPolicy?: string;
  targetMode?: string;
}

export type BotChangeOutcomeKind = 'done' | 'declined' | 'expired' | 'ended' | 'failed';

export interface BotChangeOutcome {
  kind: BotChangeOutcomeKind;
  botId?: string;
  message?: string;
}

export interface BotChangeEntry {
  id: string;
  action: BotChangeAction;
  botId?: string;
  bot: BotChangeCardFields;
  before?: BotChangeCardFields;
  sessions?: number;
  proposer?: BotProposerInfo;
  expiresAt: number;
  outcome?: BotChangeOutcome;
  deviceName?: string;
  after?: string;
  hasUnlistedChanges?: boolean;
}

export interface BotDispatchTargetOption {
  id: string;
  hostId: string | null;
  hostName: string;
  platform: string;
  online: boolean;
  isSelf: boolean;
  projectPath: string;
  projectName: string;
  agents: BotHostAgent[];
}

export interface BotDispatchBlocker {
  kind: 'paused';
}

export interface BotPermissionCapInfo {
  level: PermissionScopeLevel;
  webAllowed: boolean;
  maxConcurrent: number | null;
  maxDaily: number | null;
  todayCount: number;
  activeCount: number;
  timeLimitMinutes: number | null;
  isPaused: boolean;
  canEditFiles: boolean;
  canRunCommands: boolean;
  requiresApprovalOutsideCap: boolean;
  remainingDailyDispatches: number | null;
  isDailyLimitReached: boolean;
  dispatchBlocker: BotDispatchBlocker | null;
  canDispatch: boolean;
}

export interface BotContactSubtitle {
  prefix: string | null;
  text: string;
  attention: boolean;
}

export interface BotManagedProjectsSummary {
  hostName: string;
  projectsText: string;
  isAny: boolean;
}

export interface BotRoutineSchedule {
  every: string;
  hours?: number;
  hour?: number;
  minute?: number;
}

export interface BotRoutineSummary {
  id: string;
  hostId: string;
  name: string;
  prompt: string;
  enabled: boolean;
  botId?: string;
  projectPath?: string;
  scheduleSummary: string;
  schedule?: BotRoutineSchedule;
}

export interface BotRef {
  hostId: string;
  botId: string;
}

// MARK: - Ordering & Channel Helpers

export function botSortTimestamp(bot: BotView): number {
  return bot.lastActivityAt ?? bot.updatedAt;
}

export function botHomePriority(bot: BotView): number {
  if (bot.needsYouCount > 0 || bot.status === 'needs_you') return 0;
  if (bot.activeCount > 0 || bot.status === 'running') return 1;
  if (!bot.paused) return 2;
  return 3;
}

export function sortBotsHomeOrder(bots: BotView[]): BotView[] {
  return bots.slice().sort((a: BotView, b: BotView): number => {
    const pa = botHomePriority(a);
    const pb = botHomePriority(b);
    if (pa !== pb) return pa - pb;
    if (a.needsYouCount !== b.needsYouCount) return b.needsYouCount - a.needsYouCount;
    const ta = botSortTimestamp(a);
    const tb = botSortTimestamp(b);
    if (ta !== tb) return tb - ta;
    return a.name.localeCompare(b.name);
  });
}

export function botBindingFor(bot: BotView, channelKey: string): BotChannelBinding | undefined {
  return bot.channels !== undefined ? bot.channels[channelKey] : undefined;
}

export function isBotPrivate(bot: BotView): boolean {
  return bot.collab?.isPrivate === true;
}

/** Effective unified resource grants (derives from legacy authorizedHosts + scope when grants is absent). */
export function effectiveBotGrants(bot: BotView): BotGrant[] {
  if (bot.grants !== undefined) return bot.grants;
  const fallbackLevel: BotGrantLevel =
    bot.scope.level === 'read' ? 'read' : (bot.scope.level === 'edit' ? 'write' : 'commands');
  const derived: BotGrant[] = [];
  const hosts = bot.authorizedHosts ?? [];
  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i];
    if (host.projectMode === 'all_projects') {
      const comp: BotGrantComputer = {
        kind: 'computer',
        hostId: host.hostId,
        hostName: host.hostName,
        level: fallbackLevel,
      };
      derived.push(comp);
    } else {
      for (let j = 0; j < host.projects.length; j++) {
        const proj = host.projects[j];
        const grantProj: BotGrantProject = {
          kind: 'project',
          hostId: host.hostId,
          hostName: host.hostName,
          path: proj.path,
          name: proj.name,
          level: fallbackLevel,
        };
        derived.push(grantProj);
      }
    }
    const folders = host.extraFolders ?? [];
    for (let k = 0; k < folders.length; k++) {
      const folder = folders[k];
      const grantFolder: BotGrantFolder = {
        kind: 'folder',
        hostId: host.hostId,
        hostName: host.hostName,
        path: folder.path,
        name: folder.name,
        level: folder.access === 'write' ? 'write' : 'read',
      };
      derived.push(grantFolder);
    }
  }
  return derived;
}

function unusedMainChatId(chats: BotChat[]): string {
  const ids = new Set<string>();
  for (let i = 0; i < chats.length; i++) ids.add(chats[i].id);
  if (!ids.has('main')) return 'main';
  let index = ids.size;
  while (ids.has(`main-${index}`)) index += 1;
  return `main-${index}`;
}

/** Resolves the Bot's current default personal chat (external channel chats never become default). */
export function defaultBotChat(bot: BotView): BotChat | undefined {
  const raw = bot.chats ?? [];
  const candidates: BotChat[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (isBotChatDefaultCandidate(raw[i])) candidates.push(raw[i]);
  }
  if (bot.defaultChatId !== undefined) {
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].id === bot.defaultChatId) return candidates[i];
    }
  }
  if (bot.mainSessionId !== undefined && bot.mainSessionId.length > 0) {
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].sessionId === bot.mainSessionId) return candidates[i];
    }
  }
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i].kind === 'main') return candidates[i];
  }
  if (candidates.length > 0) {
    let latest = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      if (candidates[i].updatedAt > latest.updatedAt) latest = candidates[i];
    }
    return latest;
  }
  let hasUnarchived = false;
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i].archived) {
      hasUnarchived = true;
      break;
    }
  }
  if (!hasUnarchived) {
    return {
      id: unusedMainChatId(raw),
      kind: 'main',
      sessionId: bot.mainSessionId,
      title: '',
      archived: false,
      createdAt: bot.createdAt,
      updatedAt: bot.lastActivityAt ?? bot.updatedAt,
    };
  }
  return undefined;
}

export function isBotDefaultChat(bot: BotView, chatOrId: BotChat | string | undefined): boolean {
  if (chatOrId === undefined) return false;
  const current = defaultBotChat(bot);
  if (current === undefined) return false;
  const targetId = typeof chatOrId === 'string' ? chatOrId : chatOrId.id;
  return current.id === targetId;
}

/** Returns all Bot chats with the dynamic default chat placed first; adds a blank slot when all are archived. */
export function allBotChats(bot: BotView): BotChat[] {
  const raw = bot.chats ?? [];
  if (raw.length === 0) {
    return [{
      id: 'main',
      kind: 'main',
      sessionId: bot.mainSessionId,
      title: '',
      archived: false,
      createdAt: bot.createdAt,
      updatedAt: bot.lastActivityAt ?? bot.updatedAt,
    }];
  }
  const list: BotChat[] = [];
  let hasUnarchived = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (!c.archived) hasUnarchived = true;
    list.push({
      id: c.id,
      kind: c.kind,
      sessionId: c.sessionId,
      title: c.title,
      titleManuallySet: c.titleManuallySet,
      archived: c.archived,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      level: c.level,
      channel: c.channel,
    });
  }
  if (!hasUnarchived) {
    const blank: BotChat = {
      id: unusedMainChatId(list),
      kind: 'main',
      sessionId: bot.mainSessionId,
      title: '',
      archived: false,
      createdAt: bot.createdAt,
      updatedAt: bot.lastActivityAt ?? bot.updatedAt,
    };
    return [blank].concat(list);
  }
  if (bot.mainSessionId !== undefined && bot.mainSessionId.length > 0) {
    let hasMainSession = false;
    for (let i = 0; i < list.length; i++) {
      if (!list[i].archived && list[i].sessionId === bot.mainSessionId) {
        hasMainSession = true;
        break;
      }
    }
    if (!hasMainSession) {
      let mainIdx = -1;
      for (let i = 0; i < list.length; i++) {
        if (!list[i].archived && list[i].kind === 'main') {
          mainIdx = i;
          break;
        }
      }
      if (mainIdx >= 0) {
        list[mainIdx].sessionId = bot.mainSessionId;
      } else {
        list.unshift({
          id: unusedMainChatId(list),
          kind: 'main',
          sessionId: bot.mainSessionId,
          title: '',
          archived: false,
          createdAt: bot.createdAt,
          updatedAt: bot.lastActivityAt ?? bot.updatedAt,
        });
      }
    }
  }
  const def = defaultBotChat(bot);
  if (def !== undefined) {
    let idx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === def.id) {
        idx = i;
        break;
      }
    }
    if (idx > 0) {
      const head = list.splice(idx, 1)[0];
      list.unshift(head);
    }
  }
  return list;
}

export function botChatById(bot: BotView, chatId: string): BotChat | undefined {
  const chats = allBotChats(bot);
  for (let i = 0; i < chats.length; i++) {
    if (chats[i].id === chatId) return chats[i];
  }
  return undefined;
}

export function botChatForSessionId(bot: BotView, sessionId: string | undefined): BotChat | undefined {
  if (sessionId === undefined || sessionId.length === 0) return undefined;
  const chats = allBotChats(bot);
  for (let i = 0; i < chats.length; i++) {
    if (chats[i].sessionId === sessionId) return chats[i];
  }
  return undefined;
}

export function botChatCeiling(bot: BotView, chat: BotChat | undefined): BotGrantLevel {
  if (chat === undefined || !isBotChatOutsideGroup(chat) || chat.channel === undefined) return 'full';
  const key = chat.channel.channelKey;
  const binding = botBindingFor(bot, key);
  const owner = binding?.access?.['owner'];
  if (owner === 'ask' || owner === 'ignore' ||
    bot.grantHolds?.some((hold: BotChannelHold): boolean => hold.kind === 'channel' && hold.channelKey === key)) return 'read';
  return binding?.maxLevel ?? 'read';
}

export function effectiveBotChatLevel(bot: BotView, chat: BotChat | undefined): BotGrantLevel {
  const ceiling = botChatCeiling(bot, chat);
  const raw: BotGrantLevel = chat?.level ??
    ((chat !== undefined && isBotChatOutsideGroup(chat)) ? ceiling : bot.chatLevel) ??
    BOT_DEFAULT_CHAT_LEVEL;
  return minBotGrantLevel(raw, ceiling);
}

/**
 * Whether a Bot chat inherits the selected agent's configured default `startMode`.
 * Applies only to personal chats (not channel DMs or outside groups) when neither the chat nor
 * the Bot pins an explicit permission level.
 */
export function shouldBotChatInheritAgentStartMode(
  bot: BotView,
  chat: BotChat | undefined,
): boolean {
  if (chat !== undefined && (chat.kind === 'channel' || isBotChatOutsideGroup(chat))) {
    return false;
  }
  return chat?.level === undefined && bot.chatLevel === undefined;
}

/**
 * Resolves the displayed permission mode value before a Bot chat's first message:
 * 1. Explicit pick in the composer (capped by entry ceiling on outside groups);
 * 2. Selected agent's `startMode` for personal chats with no pinned Bot/chat level, when offered
 *    in `choices` (mapping cross-agent full-access aliases to an offered full-access choice so
 *    Full access is never under-displayed);
 * 3. Kimi preserves the host-reported value until the user picks one;
 * 4. Mapped default mode for `chat.level ?? bot.chatLevel ?? 'commands'` capped by entry ceiling,
 *    falling back to `fallbackValue`.
 */
export function resolveBotEmptyPermissionMode(
  agentId: string,
  bot: BotView | undefined,
  chat: BotChat | undefined,
  choices: ConfigChoice[],
  explicitMode: string | undefined,
  agentStartMode: string | undefined,
  fallbackValue: string,
  hostVersion?: string,
): string {
  const harnessId = botPermissionHarness(agentId);
  const ranked = hasRankedPermissionHarness(harnessId, hostVersion);
  const outside = chat !== undefined && isBotChatOutsideGroup(chat);
  if (bot === undefined || choices.length === 0 || agentId.trim().length === 0) return '';
  const ceiling = botChatCeiling(bot, chat);
  const choiceSet: Set<string> = new Set();
  let offersFullAccess = false;
  for (let i = 0; i < choices.length; i++) {
    const val = choices[i].value;
    choiceSet.add(val);
    if (isExactBotFullAccessMode(val, agentId)) offersFullAccess = true;
  }

  // 1. Explicit composer pick (outside groups remain capped at entry ceiling).
  const trimmedExplicit = (explicitMode ?? '').trim();
  if (trimmedExplicit.length > 0) {
    const normalized = ranked ? normalizeBotPermissionModeAlias(harnessId, trimmedExplicit) : trimmedExplicit;
    if (choiceSet.has(normalized) && (!outside || isBotPermissionModeAllowed(agentId, normalized, ceiling, hostVersion))) {
      return normalized;
    }
  }

  // 2. Personal chat with no pinned Bot/chat level inherits the selected agent's startMode.
  if (shouldBotChatInheritAgentStartMode(bot, chat)) {
    const trimmedStart = (agentStartMode ?? '').trim();
    if (trimmedStart.length > 0) {
      const normalized = ranked ? normalizeBotPermissionModeAlias(harnessId, trimmedStart) : trimmedStart;
      if (choiceSet.has(normalized)) {
        return normalized;
      }
      if (ranked && isExactBotFullAccessMode(normalized, agentId) && !offersFullAccess) {
        const clamped = widestAllowedRankedPermissionMode(harnessId, 4, false, choiceSet);
        if (clamped !== undefined && choiceSet.has(clamped)) {
          return clamped;
        }
      }
    }
  }

  // 3. Kimi keeps the host-reported value until the user explicitly chooses another mode.
  if (harnessId === 'kimi') {
    return fallbackValue;
  }

  // 4. Fall back to chat level -> Bot level -> commands, capped at entry ceiling.
  const level = effectiveBotChatLevel(bot, chat);
  const mapped = defaultBotPermissionMode(choices, level, agentId, hostVersion);
  if (mapped !== undefined) return mapped;
  // An unknown full-access mode must not be labelled as asking for permission.
  if (level === 'full' && choices.length > 1 && /^(default|ask|read[-_]?only|plan)$/i.test(fallbackValue)) return '';
  return choiceSet.has(fallbackValue) ? fallbackValue : '';
}

export function botLastWorkTimestamp(bot: BotView): number | undefined {
  const persisted = (bot.lastWorkAt !== undefined && bot.lastWorkAt > 0) ? bot.lastWorkAt : undefined;
  const live = (bot.lastActivityAt !== undefined && bot.lastActivityAt > 0) ? bot.lastActivityAt : undefined;
  if (persisted !== undefined && live !== undefined) return Math.max(persisted, live);
  return persisted ?? live;
}

/** True when a Bot qualifies for the 30-day idle cleanup nudge (matches Desktop & iOS). */
export function isBotIdleEligible(
  bot: BotView,
  now: number,
  hasRoutine: boolean = false,
  isChannelDefault: boolean = false,
): boolean {
  if (bot.activeCount > 0 || bot.pendingHostCount > 0) return false;
  if (bot.status === 'running' || bot.status === 'needs_you') return false;
  if (hasRoutine || isChannelDefault) return false;
  if (bot.webhooks !== undefined && bot.webhooks.length > 0) return false;
  if (bot.channels !== undefined) {
    const keys = Object.keys(bot.channels);
    for (let i = 0; i < keys.length; i++) {
      if (bot.channels[keys[i]]?.enabled === true) return false;
    }
  }
  const lastWork = botLastWorkTimestamp(bot);
  if (bot.idleDismissedAt !== undefined && bot.idleDismissedAt > 0) {
    if (lastWork === undefined || lastWork <= bot.idleDismissedAt) return false;
  }
  const ref = lastWork ?? (bot.createdAt > 0 ? bot.createdAt : undefined);
  if (ref === undefined) return false;
  return now - ref >= BOT_IDLE_THRESHOLD_MS;
}

export function botTotalWaitingCount(bot: BotView): number {
  return bot.needsYouCount + (bot.channelReplies?.length ?? 0) + (bot.grantAsks?.length ?? 0);
}

/** A shallow copy of `bot`, field by field since ArkTS has no object spread. */
export function copyOfBot(bot: BotView): BotView {
  return {
    showWorkInProjects: bot.showWorkInProjects,
    id: bot.id,
    hostId: bot.hostId,
    name: bot.name,
    handle: bot.handle,
    description: bot.description,
    avatar: bot.avatar,
    agentId: bot.agentId,
    model: bot.model,
    effort: bot.effort,
    grants: bot.grants,
    authorizedHosts: bot.authorizedHosts,
    unassignedTargetPolicy: bot.unassignedTargetPolicy,
    targetMode: bot.targetMode,
    targets: bot.targets,
    scope: bot.scope,
    ownerPermissionMode: bot.ownerPermissionMode,
    limits: bot.limits,
    channels: bot.channels,
    grantHolds: bot.grantHolds,
    webhooks: bot.webhooks,
    paused: bot.paused,
    mainSessionId: bot.mainSessionId,
    defaultChatId: bot.defaultChatId,
    chats: bot.chats,
    chatPage: bot.chatPage,
    chatLevel: bot.chatLevel,
    notify: bot.notify,
    collab: bot.collab,
    routing: bot.routing,
    roleChangedAt: bot.roleChangedAt,
    createdBy: bot.createdBy,
    lastWorkAt: bot.lastWorkAt,
    lastFinishedAt: bot.lastFinishedAt,
    idleDismissedAt: bot.idleDismissedAt,
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
    roleMarkdown: bot.roleMarkdown,
    status: bot.status,
    activeCount: bot.activeCount,
    needsYouCount: bot.needsYouCount,
    pendingHostCount: bot.pendingHostCount,
    todayCount: bot.todayCount,
    memoryCount: bot.memoryCount,
    lastActivityAt: bot.lastActivityAt,
    unread: bot.unread,
    webhookBaseUrl: bot.webhookBaseUrl,
    webhookDeliveries: bot.webhookDeliveries,
    channelReplies: bot.channelReplies,
    handoffs: bot.handoffs,
    grantAsks: bot.grantAsks,
    pausedCalls: bot.pausedCalls,
  };
}

/** Returns a shallow copy of `bot` with `unread` updated. */
export function withBotUnread(bot: BotView, unread: boolean): BotView {
  const copy = copyOfBot(bot);
  copy.unread = unread;
  return copy;
}

/** Returns a shallow copy of `bot` with the chats of `source`, another state of the same Bot. */
export function withBotChatsOf(bot: BotView, source: BotView): BotView {
  const copy = copyOfBot(bot);
  copy.chats = source.chats;
  copy.chatPage = source.chatPage;
  copy.mainSessionId = source.mainSessionId;
  copy.defaultChatId = source.defaultChatId;
  return copy;
}

export function botActiveChannels(bot: BotView, allChannels: BotChannelView[]): BotChannelView[] {
  return allChannels.filter((ch: BotChannelView): boolean => {
    if (ch.hostId !== bot.hostId) return false;
    const binding = botBindingFor(bot, ch.channelKey);
    return binding !== undefined && binding.enabled === true;
  });
}

export function pickLocalizedMapText(
  map: Record<string, string> | undefined,
  fallback: string,
  locale: string,
): string {
  if (map === undefined) return fallback;
  const direct = map[locale];
  if (direct !== undefined && direct.length > 0) return direct;
  const lower = locale.toLowerCase();
  if (lower.startsWith('zh')) {
    const zhCandidates = ['zh-CN', 'zh-Hans', 'zh'];
    for (const key of zhCandidates) {
      const value = map[key];
      if (value !== undefined && value.length > 0) return value;
    }
  }
  const en = map['en'] ?? map['en-US'];
  if (en !== undefined && en.length > 0) return en;
  const keys = Object.keys(map);
  for (const key of keys) {
    const value = map[key];
    if (value !== undefined && value.length > 0) return value;
  }
  return fallback;
}

export function botChannelTitle(ch: BotChannelView, locale: string): string {
  const fallback = ch.pluginTitle.length > 0 ? ch.pluginTitle : (ch.channelId.length > 0 ? ch.channelId : ch.channelKey);
  return pickLocalizedMapText(ch.title, fallback, locale);
}

export function botChannelDescription(ch: BotChannelView, locale: string): string | null {
  if (ch.description === undefined || Object.keys(ch.description).length === 0) return null;
  const picked = pickLocalizedMapText(ch.description, '', locale);
  return picked.length > 0 ? picked : null;
}

export function botChannelBadgeLabel(ch: BotChannelView, locale: string): string {
  const trimmed = ch.shortLabel.trim();
  return trimmed.length > 0 ? trimmed : botChannelTitle(ch, locale);
}

export function formatBotHowToAsk(howToAsk: string, handle: string): string {
  const safe = handle.length > 0 ? handle : 'bot';
  return howToAsk.replace(/\{\{\s*handle\s*\}\}/g, safe);
}

export function botSourceBadgeLabel(source: BotRequestSource): string | undefined {
  const short = source.channelShortLabel?.trim() ?? '';
  if (short.length > 0) return short;
  const title = source.channelTitle?.trim() ?? '';
  if (title.length > 0) return title;
  return undefined;
}

// MARK: - Target Authorization Helpers (BotDispatchHelpers.swift 1:1 port)

function isWindowsPlatform(platform: string): boolean {
  const lower = platform.trim().toLowerCase();
  return lower === 'win32' || lower === 'windows' || lower.startsWith('win');
}

function stripWindowsExtendedPrefix(value: string): string {
  if (value.startsWith('\\\\?\\UNC\\')) return '\\\\' + value.slice(8);
  if (value.startsWith('\\\\?\\')) return value.slice(4);
  return value;
}

function normalizePathSegments(rawSegments: string[], allowLeadingParent: boolean): string[] {
  const out: string[] = [];
  for (const part of rawSegments) {
    if (part.length === 0 || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') {
        out.pop();
      } else if (allowLeadingParent) {
        out.push('..');
      }
      continue;
    }
    out.push(part);
  }
  return out;
}

export function normalizeBotHostId(hostId: string | null | undefined, homeHostId?: string): string | null {
  if (hostId === null || hostId === undefined) return null;
  const trimmed = hostId.trim();
  if (trimmed.length === 0) return null;
  if (homeHostId !== undefined && trimmed === homeHostId) return null;
  return trimmed;
}

export function normalizeBotProjectPath(projectPath: string, platform: string): string {
  const trimmed = projectPath.trim();
  if (trimmed.length === 0) return '';
  if (isWindowsPlatform(platform)) {
    const cleaned = stripWindowsExtendedPrefix(trimmed).replace(/\//g, '\\');
    if (cleaned.startsWith('\\\\')) {
      const rest = cleaned.slice(2);
      const parts = rest.split('\\');
      if (parts.length >= 2 && parts[0].length > 0 && parts[1].length > 0) {
        const tail = normalizePathSegments(parts.slice(2), false);
        const joined = tail.length === 0
          ? `\\\\${parts[0]}\\${parts[1]}`
          : `\\\\${parts[0]}\\${parts[1]}\\${tail.join('\\')}`;
        return joined.toLowerCase();
      }
    }
    if (cleaned.length >= 2 && /^[A-Za-z]:/.test(cleaned)) {
      const drive = cleaned.slice(0, 2);
      const rest = cleaned.slice(2);
      const segments = normalizePathSegments(rest.split('\\'), false);
      const joined = segments.length === 0 ? `${drive}\\` : `${drive}\\${segments.join('\\')}`;
      return joined.toLowerCase();
    }
    const isRooted = cleaned.startsWith('\\');
    const segments = normalizePathSegments(cleaned.split('\\'), !isRooted);
    const joined = isRooted ? `\\${segments.join('\\')}` : segments.join('\\');
    return joined.toLowerCase();
  }
  const isAbsolute = trimmed.startsWith('/');
  const segments = normalizePathSegments(trimmed.split('/'), !isAbsolute);
  return isAbsolute ? `/${segments.join('/')}` : segments.join('/');
}

export function botProjectBasename(projectPath: string, platform: string): string {
  const trimmed = projectPath.trim();
  if (trimmed.length === 0) return projectPath;
  const win = isWindowsPlatform(platform);
  let cleaned = win ? stripWindowsExtendedPrefix(trimmed).replace(/\//g, '\\') : trimmed;
  const sep = win ? '\\' : '/';
  while (cleaned.length > 1 && cleaned.endsWith(sep)) {
    cleaned = cleaned.slice(0, -1);
  }
  if (cleaned.length === 0) return projectPath;
  const idx = cleaned.lastIndexOf(sep);
  if (idx >= 0) {
    const tail = cleaned.slice(idx + 1);
    return tail.length > 0 ? tail : cleaned;
  }
  return cleaned;
}

function normalizeAuthorizedHosts(hosts: BotAuthorizedHost[], homeHostId?: string): BotAuthorizedHost[] {
  const order: string[] = [];
  const byKey: Map<string, BotAuthorizedHost> = new Map();
  for (const raw of hosts) {
    const hostId = normalizeBotHostId(raw.hostId, homeHostId);
    const key = hostId ?? '__self__';
    const rawName = raw.hostName?.trim() ?? '';
    const cleanHostName = rawName.length > 0 ? rawName : undefined;
    const cleanProjects: BotAuthorizedProject[] = [];
    if (raw.projectMode === 'selected_projects') {
      const seen = new Set<string>();
      for (const proj of raw.projects) {
        const cleanPath = proj.path.trim();
        if (cleanPath.length === 0 || seen.has(cleanPath)) continue;
        seen.add(cleanPath);
        const cleanName = proj.name?.trim() ?? '';
        cleanProjects.push({ path: cleanPath, name: cleanName.length > 0 ? cleanName : undefined });
      }
    }
    const existing = byKey.get(key);
    if (existing !== undefined) {
      if (existing.projectMode === 'all_projects' || raw.projectMode === 'all_projects') {
        byKey.set(key, {
          hostId,
          hostName: cleanHostName ?? existing.hostName,
          projectMode: 'all_projects',
          projects: [],
        });
      } else {
        const merged = existing.projects.slice();
        const seen = new Set<string>(merged.map((p: BotAuthorizedProject): string => p.path));
        for (const proj of cleanProjects) {
          if (!seen.has(proj.path)) {
            seen.add(proj.path);
            merged.push(proj);
          }
        }
        byKey.set(key, {
          hostId,
          hostName: cleanHostName ?? existing.hostName,
          projectMode: 'selected_projects',
          projects: merged,
        });
      }
    } else {
      order.push(key);
      byKey.set(key, {
        hostId,
        hostName: cleanHostName,
        projectMode: raw.projectMode,
        projects: raw.projectMode === 'all_projects' ? [] : cleanProjects,
      });
    }
  }
  const result: BotAuthorizedHost[] = [];
  for (const key of order) {
    const item = byKey.get(key);
    if (item !== undefined) result.push(item);
  }
  return result;
}

function groupLegacyTargets(targets: BotTargetRef[], homeHostId?: string): BotAuthorizedHost[] {
  const order: string[] = [];
  const grouped: Map<string, BotAuthorizedProject[]> = new Map();
  const hostIds: Map<string, string | null> = new Map();
  for (const ref of targets) {
    const cleanPath = ref.projectPath.trim();
    if (cleanPath.length === 0) continue;
    const hostId = normalizeBotHostId(ref.hostId, homeHostId);
    const key = hostId ?? '__self__';
    let list = grouped.get(key);
    if (list === undefined) {
      list = [];
      grouped.set(key, list);
      hostIds.set(key, hostId);
      order.push(key);
    }
    list.push({ path: cleanPath, name: ref.projectName });
  }
  const raw: BotAuthorizedHost[] = order.map((key: string): BotAuthorizedHost => ({
    hostId: hostIds.get(key) ?? null,
    projectMode: 'selected_projects',
    projects: grouped.get(key) ?? [],
  }));
  return normalizeAuthorizedHosts(raw, homeHostId);
}

function deduplicatedTargets(targets: BotHostTarget[], homeHostId?: string): BotHostTarget[] {
  const seen = new Set<string>();
  const out: BotHostTarget[] = [];
  for (const target of targets) {
    const normalizedId = target.isSelf ? null : normalizeBotHostId(target.hostId, homeHostId);
    const key = normalizedId ?? '__self__';
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      hostId: normalizedId,
      name: target.name,
      platform: target.platform,
      online: target.online,
      isSelf: normalizedId === null,
      projects: target.projects,
      agents: target.agents,
      load: target.load,
    });
  }
  return out;
}

function offlineAllowedProjects(projects: BotAuthorizedProject[], platform: string): BotHostProject[] {
  const seen = new Set<string>();
  const out: BotHostProject[] = [];
  for (const proj of projects) {
    const key = normalizeBotProjectPath(proj.path, platform);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    const cleanName = proj.name?.trim() ?? '';
    const name = cleanName.length > 0 ? cleanName : botProjectBasename(proj.path, platform);
    out.push({ path: proj.path, name });
  }
  return out;
}

function sortTargets(targets: BotHostTarget[]): BotHostTarget[] {
  return targets.slice().sort((lhs: BotHostTarget, rhs: BotHostTarget): number => {
    if (lhs.isSelf !== rhs.isSelf) return lhs.isSelf ? -1 : 1;
    return lhs.name.localeCompare(rhs.name);
  });
}

export function effectiveAuthorizedHosts(bot: BotView, homeHostId?: string): BotAuthorizedHost[] | null {
  if (bot.authorizedHosts !== undefined) {
    return normalizeAuthorizedHosts(bot.authorizedHosts, homeHostId);
  }
  if (bot.targetMode === 'local') {
    return [{ hostId: null, projectMode: 'all_projects', projects: [] }];
  }
  if (bot.targetMode === 'all') {
    return null;
  }
  if (bot.targetMode === 'selected') {
    return groupLegacyTargets(bot.targets, homeHostId);
  }
  if (bot.targets.length === 0) return null;
  return groupLegacyTargets(bot.targets, homeHostId);
}

export function authorizedBotTargets(
  bot: BotView,
  allTargets: BotHostTarget[],
  homeHostId?: string,
): BotHostTarget[] {
  const normalizedAll = deduplicatedTargets(allTargets, homeHostId);
  const rules = effectiveAuthorizedHosts(bot, homeHostId);
  if (rules === null) {
    return sortTargets(normalizedAll);
  }
  if (rules.length === 0) return [];

  const rulesByKey: Map<string, BotAuthorizedHost> = new Map();
  for (const rule of rules) {
    rulesByKey.set(rule.hostId ?? '__self__', rule);
  }
  const authorized: BotHostTarget[] = [];
  const matchedHostIds = new Set<string>();

  for (const host of normalizedAll) {
    const key = host.isSelf ? '__self__' : (normalizeBotHostId(host.hostId, homeHostId) ?? '__self__');
    const rule = rulesByKey.get(key);
    if (rule === undefined) continue;
    matchedHostIds.add(key);

    if (rule.projectMode === 'all_projects') {
      authorized.push(host);
      continue;
    }
    if (rule.projects.length === 0) continue;

    const allowedKeys = new Set<string>();
    for (const proj of rule.projects) {
      const k = normalizeBotProjectPath(proj.path, host.platform);
      if (k.length > 0) allowedKeys.add(k);
    }
    if (host.isSelf || host.online || host.projects.length > 0) {
      const projects = host.projects.filter((p: BotHostProject): boolean =>
        allowedKeys.has(normalizeBotProjectPath(p.path, host.platform)));
      if (projects.length === 0) continue;
      authorized.push({
        hostId: host.hostId,
        name: host.name,
        platform: host.platform,
        online: host.online,
        isSelf: host.isSelf,
        projects,
        agents: host.agents,
        load: host.load,
      });
    } else {
      const projects = offlineAllowedProjects(rule.projects, host.platform);
      if (projects.length === 0) continue;
      authorized.push({
        hostId: host.hostId,
        name: host.name,
        platform: host.platform,
        online: host.online,
        isSelf: host.isSelf,
        projects,
        agents: host.agents,
        load: host.load,
      });
    }
  }

  for (const rule of rules) {
    const idKey = rule.hostId ?? '__self__';
    if (matchedHostIds.has(idKey) || rule.hostId === null) continue;
    if (rule.projectMode !== 'selected_projects') continue;
    const projects = offlineAllowedProjects(rule.projects, 'linux');
    if (projects.length === 0) continue;
    const fallbackName = rule.hostName?.trim() ?? '';
    authorized.push({
      hostId: rule.hostId,
      name: fallbackName.length > 0 ? fallbackName : rule.hostId,
      platform: 'linux',
      online: false,
      isSelf: false,
      projects,
      agents: [],
    });
  }

  return sortTargets(authorized);
}

export function unassignedRemoteBotHosts(
  bot: BotView,
  allTargets: BotHostTarget[],
  homeHostId?: string,
): BotHostTarget[] {
  const normalizedAll = deduplicatedTargets(allTargets, homeHostId);
  const authorizedIds = new Set<string>(
    authorizedBotTargets(bot, normalizedAll, homeHostId).map((t: BotHostTarget): string =>
      t.isSelf ? '__self__' : (t.hostId ?? '__self__')),
  );
  return sortTargets(
    normalizedAll.filter((host: BotHostTarget): boolean => {
      if (host.isSelf || host.hostId === null) return false;
      return !authorizedIds.has(host.hostId);
    }),
  );
}

export function botDispatchOptions(
  bot: BotView,
  allTargets: BotHostTarget[],
  homeHostId?: string,
): BotDispatchTargetOption[] {
  const options: BotDispatchTargetOption[] = [];
  for (const host of authorizedBotTargets(bot, allTargets, homeHostId)) {
    const hostId = host.isSelf ? null : host.hostId;
    for (const project of host.projects) {
      options.push({
        id: `${hostId ?? '__self__'}::${project.path}`,
        hostId,
        hostName: host.name,
        platform: host.platform,
        online: host.online,
        isSelf: host.isSelf,
        projectPath: project.path,
        projectName: project.name.length > 0 ? project.name : botProjectBasename(project.path, host.platform),
        agents: host.agents,
      });
    }
  }
  return options;
}

export function derivedBotTaskTitle(title: string, prompt: string, maxDerivedChars: number = 72): string {
  const cleanTitle = title.trim();
  if (cleanTitle.length > 0) {
    return cleanTitle.slice(0, 160);
  }
  const lines = prompt.split(/\r?\n/);
  let firstLine = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      firstLine = trimmed;
      break;
    }
  }
  const collapsed = firstLine.split(/\s+/).filter((s: string): boolean => s.length > 0).join(' ');
  if (collapsed.length === 0) return '';
  const limit = Math.max(16, Math.min(160, maxDerivedChars));
  if (collapsed.length <= limit) return collapsed;
  return collapsed.slice(0, limit - 3).trimEnd() + '...';
}

export function botPermissionCapInfo(bot: BotView): BotPermissionCapInfo {
  const level = bot.scope.level;
  const maxDaily: number | null = bot.limits.maxDaily;
  const todayCount = Math.max(0, bot.todayCount);
  const isDailyLimitReached = maxDaily !== null && todayCount >= maxDaily;
  const dispatchBlocker: BotDispatchBlocker | null = bot.paused ? { kind: 'paused' } : null;
  return {
    level,
    webAllowed: bot.scope.web,
    maxConcurrent: bot.limits.maxConcurrent,
    maxDaily,
    todayCount,
    activeCount: Math.max(0, bot.activeCount),
    timeLimitMinutes: bot.limits.timeLimitMinutes,
    isPaused: bot.paused,
    canEditFiles: level !== 'read',
    canRunCommands: level === 'commands',
    requiresApprovalOutsideCap: true,
    remainingDailyDispatches: maxDaily !== null ? Math.max(0, maxDaily - todayCount) : null,
    isDailyLimitReached,
    dispatchBlocker,
    canDispatch: dispatchBlocker === null,
  };
}

export function isBotOnHomeHost(targetHostId: string | null | undefined, homeHostId: string): boolean {
  if (targetHostId === null || targetHostId === undefined) return true;
  const trimmed = targetHostId.trim();
  if (trimmed.length === 0) return true;
  return trimmed === homeHostId;
}

export function isBotSessionDetachEligible(
  sessionId: string | undefined,
  targetHostId: string | null | undefined,
  homeHostId: string,
  sessionSummary?: SessionSummary,
  requestArchivedAt?: number,
): boolean {
  if (sessionId === undefined || sessionId.trim().length === 0) return false;
  if (!isBotOnHomeHost(targetHostId, homeHostId)) return false;
  if (sessionSummary !== undefined) {
    return sessionSummary.origin === 'bot_work' || sessionSummary.bot?.role === 'work';
  }
  return requestArchivedAt === undefined;
}

// MARK: - Handle & Display Helpers

export function slugifyBotHandle(input: string): string {
  const lower = input.trim().toLowerCase();
  let result = '';
  let previousDash = false;
  for (let i = 0; i < lower.length; i++) {
    const code = lower.charCodeAt(i);
    const isLower = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    const isUnder = code === 95;
    if (isLower || isDigit || isUnder) {
      result += lower[i];
      previousDash = false;
    } else if (!previousDash && result.length > 0) {
      result += '-';
      previousDash = true;
    }
    if (result.length >= 32) break;
  }
  while (result.endsWith('-')) result = result.slice(0, -1);
  while (result.startsWith('-') || result.startsWith('_')) result = result.slice(1);
  return result.length === 0 ? 'bot' : result;
}

const BOT_HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isValidBotHandle(handle: string): boolean {
  return BOT_HANDLE_RE.test(handle);
}

export function uniqueBotHandle(wanted: string, existing: ReadonlyArray<string>): string {
  const normalizedWanted = wanted.trim().toLowerCase();
  const base = isValidBotHandle(normalizedWanted) ? normalizedWanted : slugifyBotHandle(wanted);
  const taken = new Set<string>();
  for (let i = 0; i < existing.length; i++) {
    const h = existing[i].trim().toLowerCase();
    if (h.length > 0) taken.add(h);
  }
  if (!taken.has(base)) return base;
  for (let n = 2; n <= 99; n++) {
    const suffix = `-${n}`;
    let stem = base.length + suffix.length <= 32 ? base : base.slice(0, 32 - suffix.length);
    while (stem.endsWith('-')) stem = stem.slice(0, -1);
    const candidate = `${stem.length > 0 ? stem : 'bot'}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

export function sanitizeBotHandleInput(input: string): string {
  const stripped = input.startsWith('@') ? input.slice(1) : input;
  const lower = stripped.toLowerCase();
  let out = '';
  for (let i = 0; i < lower.length; i++) {
    const code = lower.charCodeAt(i);
    const ok = (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 45 || code === 95;
    if (ok) out += lower[i];
    if (out.length >= 32) break;
  }
  return out;
}

export function compactBotPath(path: string): string {
  if (path.startsWith('/Users/')) {
    const parts = path.slice(1).split('/');
    if (parts.length >= 3) {
      return `~/${parts.slice(2).join('/')}`;
    }
  }
  return path;
}

export function botTargetDisplayName(target: BotTargetRef): string {
  const clean = target.projectName?.trim() ?? '';
  if (clean.length > 0) return clean;
  const trimmed = target.projectPath.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? '';
  return last.length > 0 ? last : target.projectPath;
}

export function botManagedProjectsSummary(
  bot: BotView,
  hostName: string,
  anyProjectLabel: string,
): BotManagedProjectsSummary {
  if (bot.targets.length === 0) {
    return { hostName, projectsText: anyProjectLabel, isAny: true };
  }
  const seen = new Set<string>();
  const names: string[] = [];
  for (const target of bot.targets) {
    const name = botTargetDisplayName(target);
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  if (names.length === 0) {
    return { hostName, projectsText: anyProjectLabel, isAny: true };
  }
  const limit = 3;
  if (names.length > limit) {
    return {
      hostName,
      projectsText: `${names.slice(0, limit).join(', ')} +${names.length - limit}`,
      isAny: false,
    };
  }
  return { hostName, projectsText: names.join(', '), isAny: false };
}

export function botTargetId(target: BotHostTarget): string {
  return target.hostId ?? '__self__';
}
