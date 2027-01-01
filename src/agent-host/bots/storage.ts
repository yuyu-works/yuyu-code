// Local persistence for Bots: each Bot gets its own folder (bot.json, ROLE.md, avatar and
// empty isolated workspace); its chats, requests and webhook calls live in the Bots' database.

import { BotSettingsFiles } from './settings-files'
import { parseDeliveryRechecks, type StoredDeliveryRecheckEntry } from './delivery-recheck'
import messages from '@shared/message-templates.json'
import { createHash } from 'node:crypto'
import { constants as fsConstants, type Dirent, type Stats } from 'node:fs'
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { isValidBaseRef, normalizeWorktreeBaseBranch } from '@shared/branch-name'
import { sniffBotAvatarMime } from '@shared/bot-avatar-image'
import {
  AVATAR_PACK_MAX_IMAGE_BYTES,
  AVATAR_PACK_STATES,
  type AvatarPackImageMime,
  type AvatarPackState,
} from '@shared/avatar-packs'
import { AVATAR_RIG_MAX_BYTES, rewriteAvatarRigAssets, type AvatarRig } from '@shared/avatar-rig'
import {
  BOT_AVATAR_MAX_BYTES,
  BOT_AVATAR_MIME_TYPES,
  BOT_DESCRIPTION_CHARS,
  BOT_HANDOFF_TITLE_CHARS,
  BOT_ID_RE,
  BOT_MAX_AUTHORIZED_ROOTS,
  BOT_MAX_JOINED_DEDUP_KEYS,
  BOT_NAME_CHARS,
  BOT_ROLE_CHARS,
  BOT_SPACE_ADD_MAX_BYTES,
  BOT_SPACE_FOLDERS,
  BOT_WORKSPACE_READ_MAX_BYTES,
  DEFAULT_BOT_LIMITS,
  authorizedHostsFromLegacy,
  botHandoffTitle,
  checkBotExtraFolderSafety,
  cleanBotRoutingReason,
  inferBotFolderPlatform,
  isBotAuthorizedHost,
  normalizeBotAvatar,
  isBotFolderAccess,
  isBotGrantLevel,
  isBotHandle,
  isBotId,
  isBotLimits,
  isBotSyncMode,
  isBotTargetRef,
  isBotWorkVisibility,
  isDefaultBotCollab,
  isDefaultBotRoutingProfile,
  migrateLegacyBotTargetMode,
  normalizeAuthorizedHosts,
  normalizeBotChannels,
  normalizeBotGrantHolds,
  settleBotGrantHolds,
  normalizeBotCollab,
  normalizeBotCreatedBy,
  normalizeBotDeliverables,
  normalizeBotLimits,
  normalizeBotNotify,
  normalizeBotReassignRef,
  normalizeBotRelocation,
  normalizeBotRoutingProfile,
  normalizeBotWebhookDeliveries,
  normalizeBotWebhooks,
  normalizeIgnoredRemoteSessionIds,
  BOT_PAUSED_CALLS_KEPT,
  BOT_TERMINAL_STATUSES,
  type BotDeliverable,
  type BotPausedCall,
  type BotReassignRef,
  type BotSshGrantLevel,
  type BotWebhookDelivery,
  botChats,
  botDefaultChat,
  normalizeBotChats,
  parseBotChat,
  type Bot,
  type BotChat,
  type BotAuthorizedHost,
  type BotAvatarMimeType,
  type BotGrant,
  type BotGrantHold,
  type BotGrantLevel,
  type BotWorkOrigin,
  type BotRequest,
  type BotSpaceList,
  type BotTemporaryGrant,
  type BotWorkspaceEntry,
  type BotWorkspaceFileContent,
  type BotWorkspaceList,
  type DeviceBotWorkspaceFileContent,
} from '@shared/bots'
import { storedProposalFields, type StoredProposal } from './memory-proposals'
import { storedBotTools } from '@shared/bot-tools'
import { isRequestCause } from '@shared/bot-webhook-answers'
import { botChatCursor, botPageOf } from '@shared/bot-paging'
import { mediaKindOfName, type MediaFile, type MediaGrant } from '@shared/media'
import {
  grantLevelOfScope,
  grantsFromAuthorizedHosts,
  normalizeBotGrants,
} from '@shared/bot-grants'
import { isAgentId } from '@shared/agents'
import { parseBotDelivery } from '@shared/bot-delivery'
import { isBotChannelReplyLength, type BotChannelReplyLength } from '@shared/plugin-bot-channels'
import { isWorkflowPermissionMode } from '@shared/permission-modes'
import type { Platform } from '@shared/platform'
import { isPermissionScope, isRoutineReportPolicy } from '@shared/routines'
import { isTurnOrigin } from '@shared/turn-origin'
import { cutText } from '@shared/whole-text'
import { avatarFileName } from './avatar-files'
import { parseBotHandoffRemoteSource, type BotHandoffRemoteSource } from './remote-handoffs'
import { restoreSetAsideDir } from './move-files'
import { invalidParams, notFound } from '../errors'
import { isAbsolutePath, isInside, samePath } from '../paths'
import { writeFileAtomic, type CommitWrite, type LogFn } from '../storage'
import { UnreadableEntries } from '../unreadable'
import type { UnreadSource } from '../host/idle-archive-pause'
import { UnreadableRows } from '../unreadable-rows'
import { BotRecords, localBotRecords, type BotListEntry } from './bot-records'
import type { BotRecordStore } from './records/calls'
import { BOT_RECORDS_FILE } from './records/db'
import { readHandoffLedger, type HandoffHistoryEntry, type HandoffLedger } from './handoff-ledger'
import { RequestStore } from './request-store'
import { parseRequestTimes } from './request-times'
import { sweepTempFolder, type TempSweep, type TempSweepOptions } from './temp-sweep'
import { parseRemoteRetry, parseResume } from './remote-resume'
import { parseHeldReplyFiles, type HeldReplyFile } from './reply-files'
import { parseChannelWaiting, type ChannelWaitingMessage } from './channel-waiting'
import { parseWebhookSessionsState, type WebhookSessionsState } from './webhook-sessions'
import { parseSignedWebhookSeen } from './webhook-dedup'
import {
  BINARY_EXTENSIONS,
  SPACE_EXT_BY_MIME,
  sniffSpaceFileExtension,
  DELIVERABLE_MIME_BY_EXT,
} from './space-file-types'
export { sniffSpaceFileExtension } from './space-file-types'

/** Bot ID validation pattern preventing path traversal. */
export { BOT_ID_RE }

const AVATAR_EXT: Record<BotAvatarMimeType, string> = {
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpg',
}

const PACK_AVATAR_EXT: Record<AvatarPackImageMime, string> = {
  'image/webp': 'webp',
  'image/png': 'png',
  'image/svg+xml': 'svg',
}

const MIME_BY_EXT: Record<string, BotAvatarMimeType | 'image/svg+xml' | 'application/json'> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
}

/** Bot limits schema 版本：v2 起四项防跑飞限额默认全为 null（无限制），按需开启。 */
const BOT_LIMITS_VERSION = 2

/**
 * Marks a bot.json that may say which authorizations wait for the user (`grantHolds`). Kettu marks
 * its own so, and one brought from there keeps its holds; ours never raise a level, so they add none.
 */
const BOT_GRANTS_VERSION = 1

function hasGrantsVersion(raw: unknown): boolean {
  const version = (raw as { grantsVersion?: unknown }).grantsVersion
  return typeof version === 'number' && version >= BOT_GRANTS_VERSION
}

/** 计算 ROLE.md 文本的 SHA-256 十六进制摘要，用于精确识别外部编辑与写前冲突。 */
export function hashRoleMarkdown(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** ROLE.md 磁盘文件元数据指纹（仅依赖单次 stat，用于低开销新鲜度探测）。 */
export interface BotRoleStat {
  exists: boolean
  mtimeMs: number | null
  mtimeNs: bigint | null
  ctimeNs: bigint | null
  size: bigint | null
  ino: bigint | null
}

/** ROLE.md 内存缓存快照，结合文件 stat 指纹与内容 SHA-256 哈希防止静默覆盖外部编辑。 */
export interface BotRoleSnapshot extends BotRoleStat {
  markdown: string
  /** 磁盘原始文本内容的 SHA-256 十六进制摘要（文件不存在时为空串的 SHA-256）。 */
  hash: string
  /** 上次从磁盘校验/读取该快照的墙钟时间戳（ms），用于规避粗粒度时钟同时间片写入。 */
  checkedAt: number
}

const MISSING_ROLE_STAT: BotRoleStat = {
  exists: false,
  mtimeMs: null,
  mtimeNs: null,
  ctimeNs: null,
  size: null,
  ino: null,
}

/** 写入 ROLE.md 前检出磁盘内容已被外部修改时抛出的冲突异常，附带最新磁盘快照。 */
export class BotRoleConflictError extends Error {
  constructor(
    readonly botId: string,
    readonly expectedHash: string,
    readonly disk: BotRoleSnapshot,
  ) {
    super(
      'ROLE.md was modified externally since it was last loaded. Reload the latest ROLE.md before saving.',
    )
    this.name = 'BotRoleConflictError'
  }
}

/** Single Bot record persisted on disk. */
export interface StoredBot {
  bot: Bot
  roleMarkdown: string
  roleSnapshot: BotRoleSnapshot
  /** Saved before chats existed: its earlier topics are still to become chats. */
  legacyTopics?: true
  /** 旧版强制设限时期写入的 bot.json，加载后需迁移为默认无限制并回写标记。 */
  legacyLimits?: true
  /** Saved before levels were marked as confirmed: written back with what waits for the user. */
  legacyGrants?: true
}

/** Settled outcome of a nested child hand-off, kept until its parent finishes. */
export interface BotChildHandoffOutcome {
  id: string
  botId: string
  title: string
  status: 'completed' | 'failed'
  summary: string | null
}

/** Lifecycle phase of an active @Bot handoff tracked across main turns and dispatched work. */
export type BotHandoffPhase = 'awaiting_main' | 'waiting_requests' | 'awaiting_summary'

/** Persisted tracking record for an in-flight @Bot handoff awaiting its final outcome. */
export interface BotHandoffRecord {
  id: string
  botId: string
  sourceSessionId: string
  /** Origin host metadata when this handoff arrived from a paired remote host. */
  remoteSource?: BotHandoffRemoteSource
  /** Bot work request whose session handed this job off, when handed from a work session. */
  sourceRequestId?: string
  /** Parent main-chat hand-off whose turn handed this job off, when handed from main chat. */
  parentHandoffId?: string
  entryId: string
  prompt: string
  phase: BotHandoffPhase
  /** Ordered BotRequest IDs dispatched by the Bot on behalf of this handoff. */
  requestIds: string[]
  /** Deleted links still count as gaps when deciding whose work this was. */
  deletedRequestIds?: string[]
  /** Settled nested child hand-offs spawned during this hand-off's main turns. */
  childHandoffs?: BotChildHandoffOutcome[]
  /** Highest level work for this hand-off may run at: no wider than the session that handed it. */
  callerLevel?: BotGrantLevel
  /** The Bot that handed it; null when one of the user's own sessions did. */
  fromBotId: string | null
  title: string
  /** Every Bot the work passed through, `botId` last; none may be handed it again. */
  chain: string[]
  /** Who the work began with: the user in person, the user's own Routine, or someone outside. */
  origin: BotWorkOrigin
  /**
   * The work request the hand-off runs as, in a session of its own, when an agent handed it over
   * through the tools; absent when the Bot's main chat answers it, as for the user's `@handle`.
   */
  requestId?: string
  /** Structured deliverables produced while fulfilling this handoff. */
  deliverables?: BotDeliverable[]
  /** One-line routing reason explaining why this Bot was selected. */
  routingReason?: string
  /** Target computer ID where the handed-off work runs (null = Home Host). */
  targetHostId?: string | null
  /** Display name of the target computer. */
  targetHostName?: string
  /** Target project path when known; empty when running in the Bot workspace. */
  projectPath?: string
  /** Target project or workspace display name. */
  projectName?: string
  /** True when the handed-off work runs in the Bot's own workspace rather than a project. */
  workspace?: true
  /** Set when this handoff was replaced by reassigning the job elsewhere. */
  reassignedTo?: BotReassignRef
  /** Set when this handoff was created by reassigning an earlier job. */
  reassignedFrom?: BotReassignRef
  createdAt: number
  updatedAt: number
}

/** Which turn of a Bot's main conversation answers which hand-off, in the order they run. */
export type BotMainTurnSlot =
  | { kind: 'handoff_initial'; handoffId: string }
  | { kind: 'handoff_summary'; handoffId: string }
  | { kind: 'other' }

/** A group chat's reply kept for the owner to send, with where it goes once sent. */
export interface BotStoredChannelReply {
  id: string
  /** The card this edit replaced, in case the thread had not saved the new copy yet. */
  previousId?: string
  /** The Bot chat it waits in, its session and its card there. */
  chatId: string
  sessionId: string
  entryId: string
  channelKey: string
  chatTitle: string
  /** Where on the platform it goes: the chat, its forum topic, and the message it quotes. */
  platformChatId: string
  topicId: string | null
  messageId: string | null
  deliveryId: string | null
  length: BotChannelReplyLength
  body: string
  createdAt: number
  /** The work whose result it is, for a shared app's thread that has no chat of its own. */
  requestId?: string
  /** The files that go with it once the owner sends it. */
  files?: HeldReplyFile[]
}

/** A server allowed just once in one session, until that session's work ends. */
export interface BotTemporarySshGrant {
  serverId: string
  level: BotSshGrantLevel
  /** Asked for in a turn that someone else's text set off; without it such turns cannot use it. */
  outside?: true
}

/** Pre-seeded handoff brief carried into a sibling chat created with `open_bot_chat`. */
export interface BotSiblingBrief {
  sourceTitle?: string
  brief: string
}

/** What the coordinator holds between turns, kept so a restart loses none of it. */
export interface BotRuntimeState {
  /** Finished request IDs not yet reported to each Bot's main conversation. */
  pendingReports: Record<string, string[]>
  unattendedRounds: Record<string, number>
  unattendedLimitNoticed: string[]
  /** Group replies kept for the owner, by Bot. */
  channelReplies: Record<string, BotStoredChannelReply[]>
  /** Chat sessions other than the main one with a turn started and not yet ended. */
  chatTurnArmed: string[]
  /** Chat sessions whose channel was told this turn that it waits for the owner. */
  chatWaitNoticed: string[]
  /** One-time grants keyed by `${botId}::${sessionId}`. */
  temporaryGrants: Record<string, BotTemporaryGrant[]>
  mainTurnQueues: Record<string, BotMainTurnSlot[]>
  mainTurnArmed: string[]
  /** Bot memories outside sessions proposed, per Bot, until the user answers them. */
  memoryProposals: Record<string, StoredProposal[]>
  /** The latest calls of each Bot's webhook entries, the newest first. */
  webhookDeliveries: Record<string, BotWebhookDelivery[]>
  /** The sessions each Bot's webhook calls go on in by their key, and the calls waiting for them. */
  webhookSessions: Record<string, WebhookSessionsState>
  /** Unexpired signed-webhook replay markers keyed by signature digest. */
  webhookSignedSeen: Record<string, number>
  /** Messages of shared apps whose work is busy with an earlier one, by Bot, in order. */
  channelWaiting: Record<string, ChannelWaitingMessage[]>
  /** What came from a channel or a webhook while each Bot was paused, the newest first. */
  pausedCalls: Record<string, BotPausedCall[]>
  /** SSH servers allowed just once, keyed by `${botId}::${sessionId}`. */
  temporarySshGrants: Record<string, BotTemporarySshGrant[]>
  /** Pre-seeded handoff briefs for sibling chats created with `start_turn: false`, keyed by sessionId. */
  siblingBriefs: Record<string, BotSiblingBrief>
  /** Sibling chat session IDs currently running their auto-started opening turn (`start_turn: true`). */
  siblingOpeningTurns: string[]
  /** Requests whose worktree is cleaned up once nothing holds it any more. */
  heldCleanups: string[]
  deliveryRechecks?: Record<string, StoredDeliveryRecheckEntry>
}

export function emptyBotRuntimeState(): BotRuntimeState {
  return {
    pendingReports: {},
    unattendedRounds: {},
    unattendedLimitNoticed: [],
    channelReplies: {},
    chatTurnArmed: [],
    chatWaitNoticed: [],
    temporaryGrants: {},
    mainTurnQueues: {},
    mainTurnArmed: [],
    memoryProposals: {},
    webhookDeliveries: {},
    webhookSessions: {},
    webhookSignedSeen: {},
    channelWaiting: {},
    pausedCalls: {},
    temporarySshGrants: {},
    siblingBriefs: {},
    siblingOpeningTurns: [],
    heldCleanups: [],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function botKeyed<T>(value: unknown, parse: (item: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {}
  if (!isRecord(value)) return out
  for (const [key, item] of Object.entries(value)) {
    if (!BOT_ID_RE.test(key.split('::')[0] ?? '')) continue
    const parsed = parse(item)
    if (parsed !== null) out[key] = parsed
  }
  return out
}

function parseSlot(raw: unknown): BotMainTurnSlot | null {
  if (!isRecord(raw)) return null
  if (raw.kind === 'other') return { kind: 'other' }
  return (raw.kind === 'handoff_initial' || raw.kind === 'handoff_summary') &&
    typeof raw.handoffId === 'string'
    ? { kind: raw.kind, handoffId: raw.handoffId }
    : null
}

function parseChannelReply(raw: unknown): BotStoredChannelReply | null {
  if (!isRecord(raw)) return null
  const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)
  const id = text(raw.id)
  const chatId = text(raw.chatId)
  const sessionId = text(raw.sessionId)
  const entryId = text(raw.entryId)
  const channelKey = text(raw.channelKey)
  const platformChatId = text(raw.platformChatId)
  if (!id || !chatId || !sessionId || !entryId || !channelKey || !platformChatId) return null
  if (typeof raw.body !== 'string') return null
  const files = parseHeldReplyFiles(raw.files)
  return {
    id,
    ...(text(raw.previousId) ? { previousId: text(raw.previousId)! } : {}),
    chatId,
    sessionId,
    entryId,
    channelKey,
    chatTitle: typeof raw.chatTitle === 'string' ? raw.chatTitle : '',
    platformChatId,
    topicId: text(raw.topicId),
    messageId: text(raw.messageId),
    deliveryId: text(raw.deliveryId),
    length: isBotChannelReplyLength(raw.length) ? raw.length : 'summary',
    body: raw.body,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    ...(text(raw.requestId) ? { requestId: text(raw.requestId)! } : {}),
    ...(files.length > 0 ? { files } : {}),
  }
}

function parsePausedCall(raw: unknown): BotPausedCall | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.at !== 'number') return null
  if (raw.source !== 'channel' && raw.source !== 'webhook') return null
  return {
    id: raw.id,
    at: raw.at,
    source: raw.source,
    ...(typeof raw.channelKey === 'string' && raw.channelKey ? { channelKey: raw.channelKey } : {}),
    title: typeof raw.title === 'string' ? cutText(raw.title, 200) : '',
    chatTitle: typeof raw.chatTitle === 'string' ? cutText(raw.chatTitle, 200) : null,
    text: typeof raw.text === 'string' ? cutText(raw.text, 500) : '',
  }
}

function parseTemporarySshGrant(raw: unknown): BotTemporarySshGrant | null {
  if (!isRecord(raw) || typeof raw.serverId !== 'string' || !raw.serverId) return null
  if (raw.level !== 'read' && raw.level !== 'exec') return null
  return {
    serverId: raw.serverId,
    level: raw.level,
    ...(raw.outside === true ? { outside: true as const } : {}),
  }
}

function parseTemporaryGrant(raw: unknown): BotTemporaryGrant | null {
  if (!isRecord(raw)) return null
  if (raw.projectMode !== 'all_projects' && raw.projectMode !== 'selected_projects') return null
  return {
    hostId: typeof raw.hostId === 'string' ? raw.hostId : null,
    projectMode: raw.projectMode,
    projectPaths: stringList(raw.projectPaths),
    ...(Array.isArray(raw.folderPaths) && raw.folderPaths.length > 0
      ? { folderPaths: stringList(raw.folderPaths) }
      : {}),
    ...(isBotGrantLevel(raw.level) ? { level: raw.level } : {}),
  }
}

function parseRuntime(raw: unknown): BotRuntimeState {
  const state = emptyBotRuntimeState()
  if (!isRecord(raw)) return state
  const list =
    <T>(parse: (item: unknown) => T | null) =>
    (value: unknown): T[] | null =>
      Array.isArray(value) ? value.map(parse).filter((item): item is T => item !== null) : null
  state.pendingReports = botKeyed(raw.pendingReports, (v) =>
    Array.isArray(v) ? stringList(v) : null,
  )
  state.unattendedRounds = botKeyed(raw.unattendedRounds, (v) =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null,
  )
  state.unattendedLimitNoticed = stringList(raw.unattendedLimitNoticed)
  state.channelReplies = botKeyed(raw.channelReplies, list(parseChannelReply))
  state.chatTurnArmed = stringList(raw.chatTurnArmed)
  state.chatWaitNoticed = stringList(raw.chatWaitNoticed)
  state.temporaryGrants = botKeyed(raw.temporaryGrants, list(parseTemporaryGrant))
  state.mainTurnQueues = botKeyed(raw.mainTurnQueues, list(parseSlot))
  state.mainTurnArmed = stringList(raw.mainTurnArmed)
  state.memoryProposals = botKeyed(raw.memoryProposals, list(parseMemoryProposal))
  state.webhookDeliveries = botKeyed(raw.webhookDeliveries, (v) => {
    const kept = normalizeBotWebhookDeliveries(v)
    return kept.length > 0 ? kept : null
  })
  state.webhookSessions = botKeyed(raw.webhookSessions, parseWebhookSessionsState)
  state.webhookSignedSeen = parseSignedWebhookSeen(raw.webhookSignedSeen)
  state.channelWaiting = botKeyed(raw.channelWaiting, list(parseChannelWaiting))
  state.pausedCalls = botKeyed(raw.pausedCalls, (v) => {
    const kept = list(parsePausedCall)(v)?.slice(0, BOT_PAUSED_CALLS_KEPT) ?? []
    return kept.length > 0 ? kept : null
  })
  state.temporarySshGrants = botKeyed(raw.temporarySshGrants, list(parseTemporarySshGrant))
  if (isRecord(raw.siblingBriefs)) {
    for (const [sessionId, item] of Object.entries(raw.siblingBriefs)) {
      if (!sessionId || !isRecord(item) || typeof item.brief !== 'string' || !item.brief.trim()) {
        continue
      }
      state.siblingBriefs[sessionId] = {
        brief: item.brief.slice(0, 12_000),
        ...(typeof item.sourceTitle === 'string' && item.sourceTitle.trim()
          ? { sourceTitle: cutText(item.sourceTitle.trim(), 120) }
          : {}),
      }
    }
  }
  state.siblingOpeningTurns = stringList(raw.siblingOpeningTurns)
  state.heldCleanups = stringList(raw.heldCleanups)
  const rechecks = parseDeliveryRechecks(raw.deliveryRechecks)
  if (rechecks) state.deliveryRechecks = rechecks
  return state
}

function parseMemoryProposal(raw: unknown): StoredProposal | null {
  if (!isRecord(raw)) return null
  if (typeof raw.sessionId !== 'string' || typeof raw.entryId !== 'string') return null
  if (typeof raw.title !== 'string') return null
  return {
    sessionId: raw.sessionId,
    entryId: raw.entryId,
    title: raw.title,
    description: typeof raw.description === 'string' ? raw.description : '',
    ...storedProposalFields(raw),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
  }
}

/** On-disk active handoffs envelope, with the latest hand-offs that ended. */
interface HandoffsEnvelope {
  version: 1
  handoffs: BotHandoffRecord[]
  /** Absent from files written before hand-offs were kept once they ended. */
  history?: HandoffHistoryEntry[]
  /** Settled nested child hand-offs keyed by parent work request ID until that request finishes. */
  requestChildHandoffs?: Record<string, BotChildHandoffOutcome[]>
}

/** How many ended hand-offs are kept, the newest. */
export const MAX_HANDOFF_HISTORY = 300

/** Maximum length of a hand-off result summary carried in reports and nested outcomes. */
export const BOT_HANDOFF_RESULT_CHARS = 20_000

/** The most chats bot.json has when it is left for an older version, which is what those keep. */
const OLDER_CHATS = 500
/** Chats in bot.json while the host runs, the default one besides. */
const RECENT_CHATS = 10
/** Preview caps applied only when persisting settled/non-retryable terminal records to disk. */
export const STORED_TERMINAL_PROMPT_CHARS = 1024
export const STORED_TERMINAL_SUMMARY_CHARS = 1024
export const STORED_TERMINAL_ERROR_CHARS = 1024
export const STORED_TERMINAL_ASKED_CHARS = 512

function clipStoredText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${cutText(text, maxChars - 1)}…`
}

/**
 * Compacts terminal records for the `bots-requests.json` left for older versions, without mutating
 * in-memory objects. Active, queued, waiting, pinned, and retryable records (`failed`, `expired`, and
 * unarchived `cancelled` without `supersededBy`) preserve their full `prompt` so retry/resume
 * never loses user prompt content.
 */
function compactRequestForStorage(request: BotRequest, pinned: boolean): BotRequest {
  if (pinned || !BOT_TERMINAL_STATUSES.has(request.status)) return request
  const nonRetryable =
    request.status === 'delivered' ||
    Boolean(request.supersededBy) ||
    (request.status === 'cancelled' && request.archivedAt !== null)
  const prompt = nonRetryable
    ? clipStoredText(request.prompt, STORED_TERMINAL_PROMPT_CHARS)
    : request.prompt
  const summary =
    request.summary !== null ? clipStoredText(request.summary, STORED_TERMINAL_SUMMARY_CHARS) : null
  const error =
    request.error !== null ? clipStoredText(request.error, STORED_TERMINAL_ERROR_CHARS) : null
  const asked =
    nonRetryable && typeof request.source.asked === 'string'
      ? clipStoredText(request.source.asked, STORED_TERMINAL_ASKED_CHARS)
      : request.source.asked
  if (
    prompt === request.prompt &&
    summary === request.summary &&
    error === request.error &&
    asked === request.source.asked
  ) {
    return request
  }
  return {
    ...request,
    prompt,
    summary,
    error,
    source: asked === request.source.asked ? request.source : { ...request.source, asked },
  }
}
/** How deep the workspace size walk goes, against runaway nesting or link loops. */
const MAX_WORKSPACE_WALK_DEPTH = 32
/** 工作区体积单次扫描允许检查的最大文件系统条目数（目录 + 文件），避免巨型目录拖垮 agent-host。 */
export const MAX_WORKSPACE_WALK_ENTRIES = 10_000
/** 工作区体积单次扫描的时间预算（毫秒），超时后提前收口返回已统计体积。 */
export const MAX_WORKSPACE_WALK_MS = 200
/** 单目录内并发执行 lstat 的批次上限，控制 libuv 线程池压力。 */
const WORKSPACE_WALK_CONCURRENCY = 6
/** 每处理固定数量条目后让出一次事件循环，避免长目录遍历饿死其他主机 RPC。 */
const WORKSPACE_WALK_YIELD_EVERY = 128
/** 工作区总字节内存缓存有效期（毫秒），过期前复用缓存避免切页反复全盘扫描。 */
export const WORKSPACE_BYTES_CACHE_TTL_MS = 30_000

/** 工作区体积扫描的可选安全限流与预算参数。 */
export interface WorkspaceBytesScanOptions {
  maxDepth?: number
  maxEntries?: number
  maxDurationMs?: number
  concurrency?: number
  yieldEvery?: number
  /** 可注入时间源（毫秒），便于确定性单元测试。 */
  now?: () => number
}

/** 工作区体积扫描结果。 */
export interface WorkspaceBytesScanResult {
  totalBytes: number
  visitedEntries: number
  truncated: boolean
}

/** Optional media grant/description hooks used by `readWorkspaceFile`. */
export interface ReadWorkspaceFileOptions {
  /** True when the caller is a paired remote device (describes media without granting on main). */
  forDevice?: boolean
  media?: (real: string, info: Stats) => Promise<MediaGrant | null>
  describeMedia?: (real: string, info: Stats) => Promise<Omit<MediaFile, 'path'> | null>
}

/** BotStorage 可选运行时调优参数。 */
export interface BotStorageOptions {
  workspaceBytesCacheTtlMs?: number
  workspaceScanOptions?: WorkspaceBytesScanOptions
  now?: () => number
  /** Optional directory reader override for deterministic concurrency tests. */
  readWorkspaceDir?: (dir: string) => Promise<Dirent[]>
  /** The Bots' database; one in this process when absent. */
  records?: BotRecordStore
  /** Overrides directory reads in tests to reproduce concurrent cleanup races. */
  readDir?: typeof readdir
}
/** Leading bytes checked for a NUL to tell a binary file, as git does. */
const WORKSPACE_BINARY_PROBE_BYTES = 8_000

/** Splits a workspace-relative path, rejecting absolute paths, NUL and any `..` segment. */
function splitWorkspaceRelPath(relPath: string | undefined, platform: Platform): string[] {
  if (relPath === undefined || relPath === '') return []
  if (relPath.includes('\0')) throw invalidParams('path contains a NUL character')
  if (isAbsolutePath(relPath, platform) || relPath.startsWith('/') || relPath.startsWith('\\')) {
    throw invalidParams('path must be relative to Bot workspace')
  }
  const rawSegments = relPath.split(/[\\/]+/)
  const segments: string[] = []
  for (const seg of rawSegments) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') throw invalidParams('path must not contain ".."')
    segments.push(seg)
  }
  return segments
}

function withinWorkspaceRoot(candidate: string, rootReal: string, platform: Platform): boolean {
  return samePath(candidate, rootReal, platform) || isInside(candidate, rootReal, platform)
}

/** Segments as a forward-slash path; "" for the root. */
function toPosixRelPath(segments: readonly string[]): string {
  return segments.join('/')
}

const defaultReadWorkspaceDir = (dir: string): Promise<Dirent[]> =>
  readdir(dir, { withFileTypes: true })

/** A directory's entries inside a workspace, links out of it left out, folders first. */
async function listWorkspaceDir(
  targetReal: string,
  relPosix: string,
  rootReal: string,
  platform: Platform,
  readDir: (dir: string) => Promise<Dirent[]> = defaultReadWorkspaceDir,
): Promise<BotWorkspaceEntry[]> {
  const dirents = await readDir(targetReal)
  const entries: BotWorkspaceEntry[] = []
  for (const dirent of dirents) {
    const fullPath = path.join(targetReal, dirent.name)
    const entryRelPath = relPosix ? `${relPosix}/${dirent.name}` : dirent.name
    let resolvedPath = fullPath
    if (dirent.isSymbolicLink()) {
      try {
        resolvedPath = await realpath(fullPath)
      } catch {
        continue
      }
      // Links out of the workspace would show what lies outside it.
      if (!withinWorkspaceRoot(resolvedPath, rootReal, platform)) continue
    }
    let info
    try {
      info = await stat(resolvedPath)
    } catch {
      continue
    }
    if (info.isDirectory()) {
      const itemCount = await countDirectWorkspaceItems(resolvedPath, rootReal, platform)
      entries.push({
        name: dirent.name,
        path: entryRelPath,
        kind: 'folder',
        size: 0,
        itemCount,
        updatedAt: Math.round(info.mtimeMs),
      })
    } else if (info.isFile()) {
      entries.push({
        name: dirent.name,
        path: entryRelPath,
        kind: 'file',
        size: info.size,
        updatedAt: Math.round(info.mtimeMs),
      })
    }
  }
  return entries.sort(compareWorkspaceEntries)
}

/** Bot inbox 文件名最大长度。 */
const SPACE_FILE_NAME_MAX_CHARS = 200
/** 视为已包含有效文件扩展名的格式（至少含 1 个 ASCII 字母，避免将版本号 `.2` 或尾随 `.` 误判为后缀）。 */
const VALID_FILE_EXTENSION_RE = /^\.[a-z0-9]*[a-z][a-z0-9]{0,15}$/i

/** 规范化 MIME 类型（去除 `; charset=...` 等参数并转小写），通用二进制占位类型视为未知。 */
function normalizeSpaceMimeType(mimeType: string | null | undefined): string | null {
  if (typeof mimeType !== 'string') return null
  const base = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (!base || base === 'application/octet-stream') return null
  return base
}

/** 优先按显式 MIME 类型、其次按内容魔数推断应补齐的小写文件扩展名。 */
function inferSpaceFileExtension(
  mimeType: string | null | undefined,
  bytes: Uint8Array,
): string | null {
  const normalizedMime = normalizeSpaceMimeType(mimeType)
  if (normalizedMime) {
    const mapped = SPACE_EXT_BY_MIME[normalizedMime]
    if (mapped) return mapped
  }
  return sniffSpaceFileExtension(bytes)
}

/** A dropped file's name as the inbox keeps it: its base name, without separators or controls. */
function spaceFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const clean = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f:*?"<>|]/g, '_')
    .trim()
    .slice(0, SPACE_FILE_NAME_MAX_CHARS)
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('.')) {
    throw invalidParams('Invalid file name')
  }
  return clean
}

/**
 * 归一化存入 Bot inbox 的文件名：
 * - 先执行原有路径剥离、控制字符清洗与非法名拦截；
 * - 若文件名已有有效扩展名，保持原样不重复追加；
 * - 若缺少扩展名，依据 `mimeType` 或文件头魔数补齐小写扩展名，并保证总长度不超上限。
 */
export function resolveSpaceFileName(
  name: string,
  bytes: Uint8Array,
  mimeType?: string | null,
): string {
  const clean = spaceFileName(name)
  if (VALID_FILE_EXTENSION_RE.test(path.extname(clean))) return clean
  const inferred = inferSpaceFileExtension(mimeType, bytes)
  if (!inferred) return clean
  const trimmedStem = clean.replace(/\.+$/, '').trim()
  const maxStemChars = Math.max(1, SPACE_FILE_NAME_MAX_CHARS - inferred.length)
  const stem = trimmedStem.slice(0, maxStemChars).trim()
  if (!stem || stem === '.' || stem === '..' || stem.startsWith('.')) {
    throw invalidParams('Invalid file name')
  }
  return `${stem}${inferred}`
}

function spaceEntry(name: string, size: number, mtimeMs: number): BotWorkspaceEntry {
  return {
    name,
    path: `${BOT_SPACE_FOLDERS.inbox}/${name}`,
    kind: 'file',
    size,
    updatedAt: Math.round(mtimeMs),
  }
}

const SPACE_COMPARE_CHUNK_BYTES = 64 * 1024

/** Streams `filePath` in fixed chunks to compare exact bytes against `bytes` without copying it whole. */
async function fileEqualsBytes(filePath: string, bytes: Uint8Array): Promise<boolean> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: FileHandle | undefined
  try {
    handle = await open(filePath, flags)
    const info = await handle.stat()
    if (!info.isFile() || info.size !== bytes.byteLength) return false
    const chunk = Buffer.allocUnsafe(
      Math.min(SPACE_COMPARE_CHUNK_BYTES, Math.max(1, bytes.byteLength)),
    )
    let offset = 0
    while (offset < bytes.byteLength) {
      const toRead = Math.min(chunk.byteLength, bytes.byteLength - offset)
      const { bytesRead } = await handle.read(chunk, 0, toRead, offset)
      if (bytesRead === 0) return false
      const expected = Buffer.from(bytes.buffer, bytes.byteOffset + offset, bytesRead)
      if (!chunk.subarray(0, bytesRead).equals(expected)) return false
      offset += bytesRead
    }
    const { bytesRead: trailing } = await handle.read(chunk, 0, 1, offset)
    return trailing === 0
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

function compareWorkspaceEntries(a: BotWorkspaceEntry, b: BotWorkspaceEntry): number {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
  return (
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  )
}

/**
 * 统计工作区普通文件总字节数（BFS + 受限并发 lstat + 事件循环让出 + 条目/时间预算保护）；
 * 绝不跟随任何符号链接。
 */
export async function scanWorkspaceBytes(
  dir: string,
  options?: WorkspaceBytesScanOptions,
): Promise<WorkspaceBytesScanResult> {
  const maxDepth = Math.max(0, options?.maxDepth ?? MAX_WORKSPACE_WALK_DEPTH)
  const maxEntries = Math.max(0, options?.maxEntries ?? MAX_WORKSPACE_WALK_ENTRIES)
  const maxDurationMs = Math.max(0, options?.maxDurationMs ?? MAX_WORKSPACE_WALK_MS)
  const concurrency = Math.max(1, options?.concurrency ?? WORKSPACE_WALK_CONCURRENCY)
  const yieldEvery = Math.max(1, options?.yieldEvery ?? WORKSPACE_WALK_YIELD_EVERY)
  const now = options?.now ?? (() => Date.now())
  const startedAt = now()
  const isTimedOut = () => now() - startedAt >= maxDurationMs
  const yieldEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve))

  let totalBytes = 0
  let visitedEntries = 0
  let truncated = false
  let opsSinceYield = 0
  const queue: { dir: string; depth: number }[] = [{ dir, depth: 0 }]
  let head = 0

  while (head < queue.length) {
    if (visitedEntries >= maxEntries || isTimedOut()) {
      truncated = true
      break
    }
    const current = queue[head++]!
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }

    const files: string[] = []
    let nonFileOps = 0
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (visitedEntries >= maxEntries || isTimedOut()) {
        truncated = true
        break
      }
      visitedEntries++
      const full = path.join(current.dir, entry.name)
      if (entry.isDirectory()) {
        nonFileOps++
        if (current.depth < maxDepth) {
          queue.push({ dir: full, depth: current.depth + 1 })
        }
      } else if (entry.isFile()) {
        files.push(full)
      }
    }

    for (let i = 0; i < files.length; i += concurrency) {
      if (isTimedOut()) {
        truncated = true
        break
      }
      const batch = files.slice(i, i + concurrency)
      const sizes = await Promise.all(
        batch.map(async (filePath) => {
          try {
            const info = await lstat(filePath)
            return info.isFile() ? info.size : 0
          } catch {
            // 扫描期间文件可能被并发删除或不可读，安全忽略。
            return 0
          }
        }),
      )
      for (const size of sizes) totalBytes += size
      opsSinceYield += batch.length
      if (opsSinceYield >= yieldEvery) {
        opsSinceYield = 0
        await yieldEventLoop()
      }
    }

    if (truncated) break
    opsSinceYield += nonFileOps
    if (opsSinceYield >= yieldEvery) {
      opsSinceYield = 0
      await yieldEventLoop()
    }
  }

  return { totalBytes, visitedEntries, truncated }
}

/** 采集工作区根目录及三块顶层空间目录的轻量 stat 指纹，用于低开销探测外部增删变更。 */
async function workspaceTopLevelFingerprint(rootReal: string): Promise<string> {
  const targets = [
    rootReal,
    path.join(rootReal, BOT_SPACE_FOLDERS.notes),
    path.join(rootReal, BOT_SPACE_FOLDERS.inbox),
    path.join(rootReal, BOT_SPACE_FOLDERS.temp),
  ]
  const stats = await Promise.all(
    targets.map(async (target) => {
      try {
        const info = await stat(target, { bigint: true })
        return `${info.ino}:${info.mtimeNs}:${info.ctimeNs}:${info.size}`
      } catch {
        return 'missing'
      }
    }),
  )
  return stats.join('|')
}

/** A folder's direct children, links that leave the workspace not counted. */
async function countDirectWorkspaceItems(
  dir: string,
  rootReal: string,
  platform: Platform,
): Promise<number> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let count = 0
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) {
      count++
      continue
    }
    try {
      const targetReal = await realpath(path.join(dir, entry.name))
      if (withinWorkspaceRoot(targetReal, rootReal, platform)) count++
    } catch {
      // Dangling link.
    }
  }
  return count
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** The records of a saved list that read; what does not goes to `damaged`. */
function readRecords<T>(list: unknown, parse: (raw: unknown) => T | null, damaged: unknown[]): T[] {
  if (!Array.isArray(list)) {
    damaged.push(list)
    return []
  }
  return list.flatMap((raw: unknown) => {
    const record = parse(raw)
    if (record !== null) return [record]
    damaged.push(raw)
    return []
  })
}

/**
 * Grants for a Bot saved before grants existed: each selected project, every project of a whole
 * computer and each extra folder at the old scope (read-only extra folders stay read-only).
 */
function isSafeFolder(path: string): boolean {
  return checkBotExtraFolderSafety(path, inferBotFolderPlatform(path)).ok
}

/** Drops folder grants a hand-edited file points at a dangerous path. */
function safeGrants(grants: BotGrant[]): BotGrant[] {
  return grants.filter((grant) => grant.kind !== 'folder' || isSafeFolder(grant.path))
}

function legacyGrants(o: Record<string, unknown>): BotGrant[] {
  const scope = isPermissionScope(o.scope) ? o.scope : { level: 'edit' as const, web: true }
  let hosts: BotAuthorizedHost[]
  if (Array.isArray(o.authorizedHosts)) {
    hosts = normalizeAuthorizedHosts(o.authorizedHosts.filter(isBotAuthorizedHost)).map((host) => {
      if (!host.extraFolders || host.extraFolders.length === 0) return host
      return { ...host, extraFolders: host.extraFolders.filter((f) => isSafeFolder(f.path)) }
    })
  } else {
    const targets = Array.isArray(o.targets) ? o.targets.filter(isBotTargetRef) : []
    const mode = migrateLegacyBotTargetMode(o.targetMode, targets)
    hosts = authorizedHostsFromLegacy(mode, targets).authorizedHosts
  }
  return grantsFromAuthorizedHosts(hosts, grantLevelOfScope(scope.level))
}

/**
 * What waits for the user in a stored Bot: only what its file says. Every level is read as it was
 * stored, never raised, so a file without the mark holds nothing the user did not choose.
 */
function grantHoldsOf(o: Record<string, unknown>): BotGrantHold[] {
  return hasGrantsVersion(o) ? normalizeBotGrantHolds(o.grantHolds) : []
}

function parseBotJson(raw: unknown): Bot | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (
    typeof o.id !== 'string' ||
    !BOT_ID_RE.test(o.id) ||
    typeof o.name !== 'string' ||
    o.name.length === 0 ||
    o.name.length > BOT_NAME_CHARS ||
    !isBotHandle(o.handle) ||
    !isAgentId(o.agentId)
  ) {
    return null
  }
  const description =
    typeof o.description === 'string' ? cutText(o.description, BOT_DESCRIPTION_CHARS) : ''
  const avatar = normalizeBotAvatar(o.avatar) ?? {
    kind: 'preset' as const,
    preset: 'fox' as const,
    palette: 'fox' as const,
  }
  const grants = safeGrants(
    normalizeBotGrants(Array.isArray(o.grants) ? o.grants : legacyGrants(o)),
  )
  // 旧版未标记 limitsVersion: 2 的 bot.json 采用当时强制默认上限，升级后统一迁移为无限制。
  const limits =
    o.limitsVersion === BOT_LIMITS_VERSION
      ? isBotLimits(o.limits)
        ? o.limits
        : normalizeBotLimits(
            typeof o.limits === 'object' && o.limits !== null && !Array.isArray(o.limits)
              ? (o.limits as Partial<Bot['limits']>)
              : undefined,
          )
      : normalizeBotLimits(DEFAULT_BOT_LIMITS)
  const channels = normalizeBotChannels(o.channels)
  const webhooks = normalizeBotWebhooks(o.webhooks)
  const grantHolds = grantHoldsOf(o)
  const createdAt =
    typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : 0
  const updatedAt =
    typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) ? o.updatedAt : createdAt
  const createdBy = normalizeBotCreatedBy(o.createdBy, createdAt)
  const lastWorkAt = isTime(o.lastWorkAt) ? o.lastWorkAt : undefined
  const idleDismissedAt = isTime(o.idleDismissedAt) ? o.idleDismissedAt : undefined
  const roleChangedAt = isTime(o.roleChangedAt) ? o.roleChangedAt : undefined
  const homeClaimedAt = isTime(o.homeClaimedAt) ? o.homeClaimedAt : undefined
  const syncMode = isBotSyncMode(o.syncMode) ? o.syncMode : undefined
  const rawRelocatedTo = normalizeBotRelocation(o.relocatedTo)
  const relocatedTo =
    syncMode === 'replica' && !rawRelocatedTo?.leaving ? undefined : rawRelocatedTo
  const notify = normalizeBotNotify(o.notify)
  const collab = normalizeBotCollab(o.collab)
  const routing = normalizeBotRoutingProfile(o.routing, { private: collab.private })
  const mainSessionId =
    typeof o.mainSessionId === 'string' && o.mainSessionId.length > 0 ? o.mainSessionId : null
  const defaultChatId =
    typeof o.defaultChatId === 'string' && o.defaultChatId.length > 0 ? o.defaultChatId : undefined
  if (o.agentId.startsWith('external~') || o.external != null) return null
  const chats = normalizeBotChats(o.chats, { mainSessionId, defaultChatId, createdAt })
  const resolvedDefault = botDefaultChat({ chats, mainSessionId, defaultChatId, createdAt })
  return settleBotGrantHolds({
    id: o.id,
    name: o.name,
    handle: o.handle,
    description,
    ...(o.descriptionCleared === true ? { descriptionCleared: true } : {}),
    avatar,
    agentId: o.agentId,
    model: typeof o.model === 'string' && o.model.length > 0 ? o.model : null,
    effort: typeof o.effort === 'string' && o.effort.length > 0 ? o.effort : null,
    grants,
    ...(grantHolds.length > 0 ? { grantHolds } : {}),
    limits,
    ...(Object.keys(channels).length > 0 ? { channels } : {}),
    ...(webhooks.length > 0 ? { webhooks } : {}),
    paused: rawRelocatedTo && !relocatedTo ? false : o.paused === true,
    mainSessionId: resolvedDefault?.sessionId ?? mainSessionId,
    ...(defaultChatId ? { defaultChatId } : {}),
    chats,
    ...(isBotGrantLevel(o.chatLevel) ? { chatLevel: o.chatLevel } : {}),
    // Kept only once a switch is off, so a Bot with every one on stores none.
    ...(Object.values(notify).includes(false) ? { notify } : {}),
    // Kept only once it differs from a new Bot's, so a Bot saved before it loads unchanged.
    ...(isDefaultBotCollab(collab) ? {} : { collab }),
    // Kept only once it differs from defaults, so older bot.json files load unchanged.
    ...(isDefaultBotRoutingProfile(routing, { private: collab.private }) ? {} : { routing }),
    // Kept only when explicitly turned on so new and legacy Bots default to `bot_private`.
    ...(o.showWorkInProjects === true ? { showWorkInProjects: true } : {}),
    ...storedBotTools(o),
    // Kept only when non-default (`replica`), so absent defaults to `single_host`.
    ...(syncMode === 'replica' ? { syncMode } : {}),
    ...(homeClaimedAt !== undefined ? { homeClaimedAt } : {}),
    ...(relocatedTo ? { relocatedTo } : {}),
    ...(roleChangedAt !== undefined ? { roleChangedAt } : {}),
    ...(o.unread === true ? { unread: true } : {}),
    ...(createdBy ? { createdBy } : {}),
    ...(lastWorkAt !== undefined ? { lastWorkAt } : {}),
    ...(idleDismissedAt !== undefined ? { idleDismissedAt } : {}),
    createdAt,
    updatedAt,
  })
}

const chatEntries = (bot: Bot): BotListEntry<BotChat>[] =>
  botChats(bot).map((chat) => ({ id: chat.id, at: chat.updatedAt, value: chat }))

/**
 * What bot.json holds with the chats of the database put to its own. A chat both have is the
 * file's unless that is older: a version from before the database changes it only there.
 */
function withSavedChats(raw: unknown, saved: readonly BotChat[]): unknown {
  if (!isRecord(raw) || saved.length === 0) return raw
  const inFile = new Map<string, BotChat>()
  for (const item of Array.isArray(raw.chats) ? raw.chats : []) {
    const chat = parseBotChat(item)
    if (chat && !inFile.has(chat.id)) inFile.set(chat.id, chat)
  }
  const chats = saved.map((chat) => {
    const other = inFile.get(chat.id)
    inFile.delete(chat.id)
    return other && other.updatedAt >= chat.updatedAt ? other : chat
  })
  return { ...raw, chats: [...chats, ...inFile.values()] }
}

const LEGACY_BOT_KEYS = [
  'authorizedHosts',
  'unassignedTargetPolicy',
  'legacyExpandAllPending',
  'targetMode',
  'targets',
  'scope',
  'ownerPermissionMode',
] as const

/**
 * A Bot as written to bot.json, without the fields grants replaced, its main chat in step. Of its
 * chats it has the default one, the `recent` newest and those `unsaved` in the database.
 */
function storedBot(
  bot: Bot,
  recent: number,
  unsaved: ReadonlySet<string>,
): Bot & { limitsVersion: number; grantsVersion: number } {
  const copy = movedBot(bot) as Bot & {
    limitsVersion: number
    grantsVersion: number
  } & Partial<Record<(typeof LEGACY_BOT_KEYS)[number], unknown>>
  for (const key of LEGACY_BOT_KEYS) delete copy[key]
  const chats = botChats(bot)
  const def = botDefaultChat({ ...bot, chats })
  const newest = new Set(botPageOf(chats, botChatCursor, null, recent).items)
  copy.chats = chats.filter(
    (chat) => chat.id === def?.id || newest.has(chat) || unsaved.has(chat.id),
  )
  copy.mainSessionId = def?.sessionId ?? null
  if (def && def.sessionId !== null) copy.defaultChatId = def.id
  else if (bot.defaultChatId) copy.defaultChatId = bot.defaultChatId
  else delete copy.defaultChatId
  return copy
}

function parseErrorCause(raw: unknown): Pick<BotRequest, 'errorCause'> {
  if (typeof raw !== 'object' || raw === null) return {}
  const { cause, error } = raw as Record<string, unknown>
  if (!isRequestCause(cause)) return {}
  return typeof error === 'string' ? { errorCause: { cause, error } } : {}
}

function parseRequest(raw: unknown): BotRequest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (
    typeof o.id !== 'string' ||
    typeof o.botId !== 'string' ||
    !BOT_ID_RE.test(o.botId) ||
    typeof o.title !== 'string' ||
    typeof o.prompt !== 'string' ||
    typeof o.projectPath !== 'string' ||
    typeof o.projectName !== 'string' ||
    !isAgentId(o.agentId) ||
    typeof o.status !== 'string'
  ) {
    return null
  }
  let source: BotRequest['source'] =
    typeof o.source === 'object' && o.source !== null && !Array.isArray(o.source)
      ? (o.source as BotRequest['source'])
      : { kind: 'main' as const }
  if (
    'reportPolicy' in source &&
    source.reportPolicy !== undefined &&
    !isRoutineReportPolicy(source.reportPolicy)
  ) {
    const rest = { ...source }
    delete rest.reportPolicy
    source = rest
  }
  const platform =
    o.targetPlatform === 'darwin' || o.targetPlatform === 'win32' || o.targetPlatform === 'linux'
      ? o.targetPlatform
      : 'darwin'
  const scope = isPermissionScope(o.scope) ? o.scope : { level: 'edit' as const, web: true }
  const delivery = parseBotDelivery(o.delivery)
  const ignoredRemoteSessionIds = normalizeIgnoredRemoteSessionIds(o.ignoredRemoteSessionIds)
  const joinedDedupKeys = Array.isArray(o.joinedDedupKeys)
    ? o.joinedDedupKeys
        .filter((key): key is string => typeof key === 'string')
        .slice(-BOT_MAX_JOINED_DEDUP_KEYS)
    : []
  const deliverables = normalizeBotDeliverables(o.deliverables)
  const routingReason = cleanBotRoutingReason(o.routingReason)
  const reassignedTo = normalizeBotReassignRef(o.reassignedTo)
  const reassignedFrom = normalizeBotReassignRef(o.reassignedFrom)
  return {
    id: o.id,
    botId: o.botId,
    title: o.title,
    prompt: o.prompt,
    source,
    targetHostId: typeof o.targetHostId === 'string' ? o.targetHostId : null,
    targetHostName: typeof o.targetHostName === 'string' ? o.targetHostName : 'This computer',
    targetPlatform: platform,
    projectPath: o.projectPath,
    projectName: o.projectName,
    ...(Array.isArray(o.missingTools) && o.missingTools.every((item) => typeof item === 'string')
      ? { missingTools: o.missingTools }
      : {}),
    ...(o.extraFolder === true ? { extraFolder: true } : {}),
    ...(isBotFolderAccess(o.folderAccess) ? { folderAccess: o.folderAccess } : {}),
    ...(Array.isArray(o.authorizedRoots) &&
    o.authorizedRoots.length > 0 &&
    o.authorizedRoots.length <= BOT_MAX_AUTHORIZED_ROOTS &&
    o.authorizedRoots.every((item) => typeof item === 'string' && item.trim() !== '')
      ? { authorizedRoots: o.authorizedRoots.map((item) => item.trim()) }
      : {}),
    ...(o.workspace === true ? { workspace: true as const } : {}),
    ...(typeof o.parentRequestId === 'string' && o.parentRequestId.length > 0
      ? { parentRequestId: o.parentRequestId }
      : {}),
    ...(isTurnOrigin(o.turnOrigin) ? { turnOrigin: o.turnOrigin } : {}),
    ...(o.handedOff === true ? { handedOff: true as const } : {}),
    ...(o.fromChannel === true ? { fromChannel: true as const } : {}),
    ...(o.askedByOthers === true ? { askedByOthers: true as const } : {}),
    ...(Array.isArray(o.handoffChain) && o.handoffChain.length > 0
      ? { handoffChain: parseChain(o.handoffChain, null, o.botId) }
      : {}),
    ...(o.handoffOrigin === 'routine' || o.handoffOrigin === 'outside'
      ? { handoffOrigin: o.handoffOrigin }
      : {}),
    agentId: o.agentId,
    model: typeof o.model === 'string' ? o.model : null,
    ...(typeof o.effort === 'string' && o.effort.length > 0 ? { effort: o.effort } : {}),
    scope,
    ...(isWorkflowPermissionMode(o.permissionMode) ? { permissionMode: o.permissionMode } : {}),
    ...(isBotGrantLevel(o.level) ? { level: o.level } : {}),
    // One that does not read is still a limit, so it counts as the lowest.
    ...(o.turnCeiling !== undefined
      ? { turnCeiling: isBotGrantLevel(o.turnCeiling) ? o.turnCeiling : ('read' as const) }
      : {}),
    ...(o.reportCeiling !== undefined
      ? { reportCeiling: isBotGrantLevel(o.reportCeiling) ? o.reportCeiling : ('read' as const) }
      : {}),
    ...(o.pendingRoutineStop === true ? { pendingRoutineStop: true as const } : {}),
    ...(o.remoteDispatchPending === true ? { remoteDispatchPending: true as const } : {}),
    ...(o.status === 'cancelled' &&
    typeof o.targetHostId === 'string' &&
    isRecord(o.pendingRemoteStop) &&
    (o.pendingRemoteStop.resumedAt === 0 || isTime(o.pendingRemoteStop.resumedAt)) &&
    (o.pendingRemoteStop.turnEndedAt === null || isTime(o.pendingRemoteStop.turnEndedAt))
      ? {
          pendingRemoteStop: {
            resumedAt: o.pendingRemoteStop.resumedAt,
            turnEndedAt: o.pendingRemoteStop.turnEndedAt,
          },
        }
      : {}),
    ...(o.once === true ? { once: true as const } : {}),
    ...(typeof o.requestedMode === 'string' && o.requestedMode.length > 0
      ? { requestedMode: o.requestedMode }
      : {}),
    ...(typeof o.serviceTier === 'string' && o.serviceTier.length > 0
      ? { serviceTier: o.serviceTier }
      : {}),
    ...(typeof o.role === 'string' && o.role.length > 0 ? { role: o.role } : {}),
    ...(isBotWorkVisibility(o.visibility) ? { visibility: o.visibility } : {}),
    worktree: o.worktree === true && o.inPlace !== true,
    ...(Array.isArray(o.repositories) &&
    o.repositories.length > 0 &&
    o.repositories.every((item) => typeof item === 'string' && item.trim() !== '')
      ? { repositories: o.repositories.map((item) => item.trim()) }
      : {}),
    ...(typeof o.baseBranch === 'string' && isValidBaseRef(o.baseBranch.trim())
      ? { baseBranch: o.baseBranch.trim() }
      : {}),
    ...(typeof o.worktreeBase === 'string' && normalizeWorktreeBaseBranch(o.worktreeBase) !== null
      ? { worktreeBase: normalizeWorktreeBaseBranch(o.worktreeBase) }
      : {}),
    ...(isTime(o.remoteResumedAt) ? { remoteResumedAt: o.remoteResumedAt } : {}),
    ...parseRequestTimes(o),
    branch: typeof o.branch === 'string' ? o.branch : null,
    sessionId: typeof o.sessionId === 'string' ? o.sessionId : null,
    ...(ignoredRemoteSessionIds ? { ignoredRemoteSessionIds } : {}),
    status: o.status as BotRequest['status'],
    summary: typeof o.summary === 'string' ? o.summary : null,
    error: typeof o.error === 'string' ? o.error : null,
    ...(typeof o.error === 'string' &&
    typeof o.errorCode === 'string' &&
    ((o.errorCode.startsWith('bot_') && Object.hasOwn(messages, o.errorCode)) ||
      o.errorCode === 'bot.work.queueExpiredError')
      ? {
          errorCode: o.errorCode as BotRequest['errorCode'],
          ...(o.errorParams && typeof o.errorParams === 'object' && !Array.isArray(o.errorParams)
            ? {
                errorParams: Object.fromEntries(
                  Object.entries(o.errorParams).filter(
                    ([, v]) => typeof v === 'string' || typeof v === 'number',
                  ),
                ),
              }
            : {}),
        }
      : {}),
    ...parseErrorCause(o.errorCause),
    ...(typeof o.failureSeen === 'boolean' ? { failureSeen: o.failureSeen } : {}),
    dedupKey: typeof o.dedupKey === 'string' ? o.dedupKey : null,
    ...(joinedDedupKeys.length > 0 ? { joinedDedupKeys } : {}),
    createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
    updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : 0,
    startedAt: typeof o.startedAt === 'number' ? o.startedAt : null,
    endedAt: typeof o.endedAt === 'number' ? o.endedAt : null,
    ...(typeof o.workedMs === 'number' && Number.isFinite(o.workedMs) && o.workedMs > 0
      ? { workedMs: o.workedMs }
      : {}),
    ...(isTime(o.waitingSince) ? { waitingSince: o.waitingSince } : {}),
    ...(isTime(o.waitingUserSince) ? { waitingUserSince: o.waitingUserSince } : {}),
    ...(isTime(o.askedAt) ? { askedAt: o.askedAt } : {}),
    ...(isTime(o.releasedAt) ? { releasedAt: o.releasedAt } : {}),
    ...(isTime(o.cutAt) ? { cutAt: o.cutAt } : {}),
    ...(isTime(o.continuesAt) ? { continuesAt: o.continuesAt } : {}),
    ...(isTime(o.reconnectedAt) ? { reconnectedAt: o.reconnectedAt } : {}),
    ...(typeof o.interruptions === 'number' &&
    Number.isInteger(o.interruptions) &&
    o.interruptions > 0
      ? { interruptions: o.interruptions }
      : {}),
    ...parseResume(o.resume),
    ...parseRemoteRetry(o),
    archivedAt: typeof o.archivedAt === 'number' ? o.archivedAt : null,
    ...(isTime(o.restoredAt) ? { restoredAt: o.restoredAt } : {}),
    ...(typeof o.taskId === 'string' && o.taskId.length > 0 ? { taskId: o.taskId } : {}),
    ...(typeof o.attempt === 'number' && Number.isInteger(o.attempt) && o.attempt > 1
      ? { attempt: o.attempt }
      : {}),
    ...(typeof o.supersededBy === 'string' && o.supersededBy.length > 0
      ? { supersededBy: o.supersededBy }
      : {}),
    ...(typeof o.waitsFor === 'string' && o.waitsFor.length > 0 ? { waitsFor: o.waitsFor } : {}),
    ...(o.waitsForWriter === true && typeof o.waitsFor === 'string' && o.waitsFor.length > 0
      ? { waitsForWriter: true as const }
      : {}),
    ...(isTime(o.queuedSince) ? { queuedSince: o.queuedSince } : {}),
    ...(typeof o.queueAt === 'number' && Number.isFinite(o.queueAt) ? { queueAt: o.queueAt } : {}),
    ...(o.inPlace === true ? { inPlace: true as const } : {}),
    ...(o.currentBranch === true ? { currentBranch: true as const } : {}),
    ...(typeof o.cardSessionId === 'string' ? { cardSessionId: o.cardSessionId } : {}),
    ...(delivery ? { delivery } : {}),
    ...(deliverables.length > 0 ? { deliverables } : {}),
    ...(routingReason ? { routingReason } : {}),
    ...(reassignedTo ? { reassignedTo } : {}),
    ...(reassignedFrom ? { reassignedFrom } : {}),
  }
}

/** A Bot as it goes to another computer, marked so that its limits and only its real holds stay. */
export function movedBot(bot: Bot): Bot & { limitsVersion: number; grantsVersion: number } {
  return { ...bot, limitsVersion: BOT_LIMITS_VERSION, grantsVersion: BOT_GRANTS_VERSION }
}

/** A stored Bot definition read from untrusted input, or null when it is not one. */
export function parseMovedBot(raw: unknown): Bot | null {
  return parseBotJson(raw)
}

/** A stored work request read from untrusted input, or null when it is not one. */
export function parseMovedRequest(raw: unknown): BotRequest | null {
  return parseRequest(raw)
}

export {
  canonicalMovePath,
  collectMoveFiles,
  expectedMoveChecks,
  extractMoveVerification,
  inspectMoveFiles,
  isSafeMovePath,
  validateMoveFiles,
  verifyMoveAvatars,
  verifyMoveEntries,
  writeMoveFiles,
} from './move-files'

async function isLink(target: string): Promise<boolean> {
  try {
    return (await lstat(target)).isSymbolicLink()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

const MOVING_OUT = '.moving-out'

/** A failed lookup is not permission to replace a folder or to clear a recovered copy. */
async function movePathTaken(target: string): Promise<boolean> {
  try {
    await lstat(target)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** A link left for the chats points at the user's folder. Never walk behind it. */
async function onlyChatMedia(dir: string, root = true): Promise<boolean> {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (root && item.name !== 'workspace') return false
    if (root && item.isSymbolicLink()) continue
    if (item.isDirectory()) {
      if (!(await onlyChatMedia(path.join(dir, item.name), false))) return false
    } else if (!item.isFile() || mediaKindOfName(item.name) === null) return false
  }
  return true
}

/** Removes every file under `dir` but media, and each folder that leaves empty. */
async function removeAllButMedia(dir: string): Promise<{ left: boolean }> {
  let left = false
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const keep = entry.isDirectory()
      ? (await removeAllButMedia(full)).left
      : entry.isFile() && mediaKindOfName(entry.name) !== null
    if (keep) left = true
    else await rm(full, { recursive: true, force: true })
  }
  return { left }
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function parseChildHandoffOutcome(raw: unknown): BotChildHandoffOutcome | null {
  if (!isRecord(raw)) return null
  if (
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    typeof raw.botId !== 'string' ||
    !BOT_ID_RE.test(raw.botId) ||
    typeof raw.title !== 'string' ||
    (raw.status !== 'completed' && raw.status !== 'failed')
  ) {
    return null
  }
  const summary =
    typeof raw.summary === 'string' && raw.summary.length > 0
      ? cutText(raw.summary, BOT_HANDOFF_RESULT_CHARS)
      : null
  return {
    id: raw.id,
    botId: raw.botId,
    title: cutText(raw.title, BOT_HANDOFF_TITLE_CHARS),
    status: raw.status,
    summary,
  }
}

function parseChildHandoffOutcomes(
  raw: unknown,
  damaged: unknown[] = [],
): BotChildHandoffOutcome[] {
  const seen = new Set<string>()
  return readRecords(raw, parseChildHandoffOutcome, damaged).filter(
    ({ id }) => !seen.has(id) && seen.add(id),
  )
}

function parseHandoff(raw: unknown): BotHandoffRecord | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (
    typeof o.id !== 'string' ||
    o.id.length === 0 ||
    typeof o.botId !== 'string' ||
    !BOT_ID_RE.test(o.botId) ||
    typeof o.sourceSessionId !== 'string' ||
    o.sourceSessionId.length === 0 ||
    typeof o.entryId !== 'string' ||
    o.entryId.length === 0 ||
    (o.phase !== 'awaiting_main' &&
      o.phase !== 'waiting_requests' &&
      o.phase !== 'awaiting_summary')
  ) {
    return null
  }
  const linked = new Set(stringList(o.requestIds).filter(Boolean))
  const requestIds = [...linked]
  if (typeof o.requestId === 'string' && o.requestId) linked.add(o.requestId)
  const deletedRequestIds = [...new Set(stringList(o.deletedRequestIds))].filter((id) =>
    linked.has(id),
  )
  const childHandoffs = parseChildHandoffOutcomes(o.childHandoffs)
  const createdAt =
    typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : 0
  const updatedAt =
    typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) ? o.updatedAt : createdAt
  const prompt = typeof o.prompt === 'string' ? o.prompt : ''
  const fromBotId =
    typeof o.fromBotId === 'string' && BOT_ID_RE.test(o.fromBotId) ? o.fromBotId : null
  const deliverables = normalizeBotDeliverables(o.deliverables)
  const routingReason = cleanBotRoutingReason(o.routingReason)
  const targetHostId =
    o.targetHostId === null || typeof o.targetHostId === 'string' ? o.targetHostId : undefined
  const targetHostName =
    typeof o.targetHostName === 'string' && o.targetHostName.trim().length > 0
      ? o.targetHostName.trim()
      : undefined
  const projectPath = typeof o.projectPath === 'string' ? o.projectPath : undefined
  const projectName =
    typeof o.projectName === 'string' && o.projectName.trim().length > 0
      ? o.projectName.trim()
      : undefined
  const workspace = o.workspace === true ? (true as const) : undefined
  const reassignedTo = normalizeBotReassignRef(o.reassignedTo)
  const reassignedFrom = normalizeBotReassignRef(o.reassignedFrom)
  const remoteSource = parseBotHandoffRemoteSource(o.remoteSource)
  return {
    id: o.id,
    botId: o.botId,
    sourceSessionId: o.sourceSessionId,
    ...(remoteSource ? { remoteSource } : {}),
    ...(typeof o.sourceRequestId === 'string' && o.sourceRequestId.length > 0
      ? { sourceRequestId: o.sourceRequestId }
      : {}),
    ...(typeof o.parentHandoffId === 'string' && o.parentHandoffId.length > 0
      ? { parentHandoffId: o.parentHandoffId }
      : {}),
    entryId: o.entryId,
    prompt,
    phase: o.phase,
    requestIds,
    ...(deletedRequestIds.length ? { deletedRequestIds } : {}),
    ...(childHandoffs.length > 0 ? { childHandoffs } : {}),
    // A hand-off saved before levels existed stays read-only rather than reaching the grant.
    callerLevel: isBotGrantLevel(o.callerLevel) ? o.callerLevel : 'read',
    fromBotId,
    title: botHandoffTitle(typeof o.title === 'string' ? o.title : null, prompt),
    chain: parseChain(o.chain, fromBotId, o.botId),
    origin: o.origin === 'routine' || o.origin === 'outside' ? o.origin : 'owner',
    ...(typeof o.requestId === 'string' && o.requestId.length > 0
      ? { requestId: o.requestId }
      : {}),
    ...(deliverables.length > 0 ? { deliverables } : {}),
    ...(routingReason ? { routingReason } : {}),
    ...(targetHostId !== undefined ? { targetHostId } : {}),
    ...(targetHostName !== undefined ? { targetHostName } : {}),
    ...(projectPath !== undefined ? { projectPath } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    ...(workspace ? { workspace } : {}),
    ...(reassignedTo ? { reassignedTo } : {}),
    ...(reassignedFrom ? { reassignedFrom } : {}),
    createdAt,
    updatedAt,
  }
}

/**
 * A hand-off's chain as stored, ending with the Bot it went to; one saved before chains were kept
 * holds the Bot that handed it, when known, and the Bot it went to.
 */
function parseChain(raw: unknown, fromBotId: string | null, botId: string): string[] {
  const chain: string[] = []
  if (Array.isArray(raw)) {
    for (const id of raw) {
      if (typeof id === 'string' && BOT_ID_RE.test(id) && !chain.includes(id)) chain.push(id)
    }
  }
  if (chain.length === 0 && fromBotId) chain.push(fromBotId)
  const at = chain.indexOf(botId)
  if (at >= 0) chain.splice(at, 1)
  chain.push(botId)
  return chain
}

function parseHandoffView(raw: unknown): HandoffHistoryEntry | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (
    typeof o.id !== 'string' ||
    o.id.length === 0 ||
    typeof o.toBotId !== 'string' ||
    !BOT_ID_RE.test(o.toBotId) ||
    typeof o.fromSessionId !== 'string' ||
    typeof o.title !== 'string' ||
    (o.status !== 'running' && o.status !== 'completed' && o.status !== 'failed') ||
    typeof o.createdAt !== 'number' ||
    !Number.isFinite(o.createdAt)
  ) {
    return null
  }
  const fromBotId =
    typeof o.fromBotId === 'string' && BOT_ID_RE.test(o.fromBotId) ? o.fromBotId : null
  const entryId = typeof o.entryId === 'string' && o.entryId.length > 0 ? o.entryId : undefined
  const deliverables = normalizeBotDeliverables(o.deliverables)
  const routingReason = cleanBotRoutingReason(o.routingReason)
  const targetHostId =
    o.targetHostId === null || typeof o.targetHostId === 'string' ? o.targetHostId : undefined
  const targetHostName =
    typeof o.targetHostName === 'string' && o.targetHostName.trim().length > 0
      ? o.targetHostName.trim()
      : undefined
  const projectPath = typeof o.projectPath === 'string' ? o.projectPath : undefined
  const projectName =
    typeof o.projectName === 'string' && o.projectName.trim().length > 0
      ? o.projectName.trim()
      : undefined
  const workspace = o.workspace === true ? (true as const) : undefined
  const reassignedTo = normalizeBotReassignRef(o.reassignedTo)
  const reassignedFrom = normalizeBotReassignRef(o.reassignedFrom)
  // A hand-off kept only once it ended never stays running.
  const status = o.status === 'running' ? 'failed' : o.status
  const dismissedAt =
    status === 'failed' &&
    typeof o.dismissedAt === 'number' &&
    Number.isFinite(o.dismissedAt) &&
    o.dismissedAt >= 0
      ? o.dismissedAt
      : undefined
  return {
    id: o.id,
    fromBotId,
    toBotId: o.toBotId,
    fromSessionId: o.fromSessionId,
    ...(entryId ? { entryId } : {}),
    title: cutText(o.title, BOT_HANDOFF_TITLE_CHARS),
    chain: parseChain(o.chain, fromBotId, o.toBotId),
    status,
    ...(deliverables.length > 0 ? { deliverables } : {}),
    ...(routingReason ? { routingReason } : {}),
    ...(targetHostId !== undefined ? { targetHostId } : {}),
    ...(targetHostName !== undefined ? { targetHostName } : {}),
    ...(projectPath !== undefined ? { projectPath } : {}),
    ...(projectName !== undefined ? { projectName } : {}),
    ...(workspace ? { workspace } : {}),
    createdAt: o.createdAt,
    endedAt: typeof o.endedAt === 'number' && Number.isFinite(o.endedAt) ? o.endedAt : null,
    ...(dismissedAt !== undefined ? { dismissedAt } : {}),
    ...(reassignedTo ? { reassignedTo } : {}),
    ...(reassignedFrom ? { reassignedFrom } : {}),
  }
}

/** 工作区总字节内存缓存项。 */
interface WorkspaceBytesCacheEntry {
  rootReal: string
  fingerprint: string
  totalBytes: number
  updatedAt: number
  truncated: boolean
}

/** 进行中的工作区体积扫描去重记录。 */
interface WorkspaceBytesInFlightEntry {
  rootReal: string
  fingerprint: string
  generation: number
  promise: Promise<number>
}

/** File-backed storage for Bot configs, ROLE.md files, avatars, and dispatch ledger. */
export class BotStorage {
  readonly settingsFiles: BotSettingsFiles
  readonly botsRoot: string
  readonly requestsFile: string
  readonly handoffsFile: string
  readonly runtimeFile: string
  readonly orderFile: string
  private readonly workspaceBytesCacheTtlMs: number
  private readonly workspaceScanOptions?: WorkspaceBytesScanOptions
  private readonly now: () => number
  private readonly readWorkspaceDir: (dir: string) => Promise<Dirent[]>
  private readonly workspaceBytesCache = new Map<string, WorkspaceBytesCacheEntry>()
  private readonly workspaceBytesInFlight = new Map<string, WorkspaceBytesInFlightEntry>()
  private readonly workspaceBytesGeneration = new Map<string, number>()
  readonly records: BotRecords
  readonly requests: RequestStore
  /** What did not read of the requests and of the hand-offs, and of the rows of the database. */
  readonly unreadable: readonly [UnreadableEntries, UnreadableEntries, UnreadableRows]
  private handoffsStuck = false

  constructor(
    userDataPath: string,
    private readonly log: LogFn,
    options?: BotStorageOptions,
  ) {
    this.settingsFiles = new BotSettingsFiles(userDataPath, log)
    this.botsRoot = path.join(userDataPath, 'bots')
    this.requestsFile = path.join(userDataPath, 'state', 'bots-requests.json')
    this.handoffsFile = path.join(userDataPath, 'state', 'bots-handoffs.json')
    this.runtimeFile = path.join(userDataPath, 'state', 'bots-runtime.json')
    this.orderFile = path.join(userDataPath, 'state', 'bots-order.json')
    this.workspaceBytesCacheTtlMs = Math.max(
      0,
      options?.workspaceBytesCacheTtlMs ?? WORKSPACE_BYTES_CACHE_TTL_MS,
    )
    this.workspaceScanOptions = options?.workspaceScanOptions
    this.now = options?.now ?? (() => Date.now())
    this.readWorkspaceDir =
      options?.readWorkspaceDir ??
      (options?.readDir
        ? (dir) => options.readDir!(dir, { withFileTypes: true })
        : defaultReadWorkspaceDir)
    const requests = new UnreadableEntries(this.requestsFile, 'botRequests', log, this.now)
    const handoffs = new UnreadableEntries(this.handoffsFile, 'botHandoffs', log, this.now)
    const rows = new UnreadableRows(
      path.join(userDataPath, 'state', BOT_RECORDS_FILE),
      'botRecords',
      log,
      (values) => requests.noteLive('requests', values),
      this.now,
      (keptRows) => requests.keepLive('requests', keptRows),
    )
    this.unreadable = [requests, handoffs, rows]
    this.records = new BotRecords(
      options?.records ?? localBotRecords(userDataPath, log),
      log,
      parseRequest,
      this.now,
      () => requests.noteDatabase(BOT_RECORDS_FILE, 'botRecords'),
      (entries) => rows.note(entries),
    )
    const { records, requestsFile } = this
    this.requests = new RequestStore(requestsFile, records, log, requests, parseRequest, rows)
  }

  /** 失效指定 Bot 的工作区体积缓存并单调递增代际，防止在途旧扫描结果回写污染缓存。 */
  invalidateWorkspaceBytesCache(botId: string): void {
    this.workspaceBytesCache.delete(botId)
    this.workspaceBytesInFlight.delete(botId)
    this.workspaceBytesGeneration.set(botId, (this.workspaceBytesGeneration.get(botId) ?? 0) + 1)
  }

  /** 读取工作区总字节数：命中未过期缓存直接返回，否则合并并发扫描并在安全预算内刷新缓存。 */
  private async readWorkspaceBytes(botId: string, rootReal: string): Promise<number> {
    const now = this.now()
    const fingerprint = await workspaceTopLevelFingerprint(rootReal)
    const cached = this.workspaceBytesCache.get(botId)
    if (
      cached &&
      cached.rootReal === rootReal &&
      cached.fingerprint === fingerprint &&
      now - cached.updatedAt < this.workspaceBytesCacheTtlMs
    ) {
      return cached.totalBytes
    }

    const existing = this.workspaceBytesInFlight.get(botId)
    if (existing && existing.rootReal === rootReal && existing.fingerprint === fingerprint) {
      return existing.promise
    }

    const generation = this.workspaceBytesGeneration.get(botId) ?? 0
    const promise = scanWorkspaceBytes(rootReal, {
      ...this.workspaceScanOptions,
      now: this.workspaceScanOptions?.now ?? this.now,
    })
      .then((result) => {
        if ((this.workspaceBytesGeneration.get(botId) ?? 0) === generation) {
          this.workspaceBytesCache.set(botId, {
            rootReal,
            fingerprint,
            totalBytes: result.totalBytes,
            updatedAt: this.now(),
            truncated: result.truncated,
          })
        }
        return result.totalBytes
      })
      .finally(() => {
        const active = this.workspaceBytesInFlight.get(botId)
        if (active?.promise === promise) {
          this.workspaceBytesInFlight.delete(botId)
        }
      })

    this.workspaceBytesInFlight.set(botId, { rootReal, fingerprint, generation, promise })
    return promise
  }

  /** Directory holding a single Bot's files. */
  botDir(botId: string): string {
    if (!BOT_ID_RE.test(botId)) throw new Error(`Invalid botId: ${botId}`)
    return path.join(this.botsRoot, botId)
  }

  /** Bot 角色文档 ROLE.md 的磁盘绝对路径。 */
  roleFilePath(botId: string): string {
    return path.join(this.botDir(botId), 'ROLE.md')
  }

  /** 读取 ROLE.md 的磁盘 stat 元数据指纹；文件不存在时返回 exists=false。 */
  async statRole(botId: string): Promise<BotRoleStat> {
    try {
      const info = await stat(this.roleFilePath(botId), { bigint: true })
      return {
        exists: true,
        mtimeMs: Number(info.mtimeNs) / 1_000_000,
        mtimeNs: info.mtimeNs,
        ctimeNs: info.ctimeNs,
        size: info.size,
        ino: info.ino,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...MISSING_ROLE_STAT }
      throw error
    }
  }

  /** 从磁盘读取 ROLE.md 最新内容、stat 指纹与 SHA-256 哈希快照。 */
  readRole(botId: string): Promise<BotRoleSnapshot> {
    return this.readRoleFile(botId)
  }

  protected async readRoleFile(botId: string): Promise<BotRoleSnapshot> {
    // 先 stat 再 readFile：即便期间发生并发修改，旧 stat 也只会触发下次重读，绝不会漏检新内容。
    const fileStat = await this.statRole(botId)
    const checkedAt = Date.now()
    if (!fileStat.exists) {
      return {
        ...MISSING_ROLE_STAT,
        markdown: '',
        hash: hashRoleMarkdown(''),
        checkedAt,
      }
    }
    const rawText = await readText(this.roleFilePath(botId))
    if (rawText === null) {
      return {
        ...MISSING_ROLE_STAT,
        markdown: '',
        hash: hashRoleMarkdown(''),
        checkedAt,
      }
    }
    return {
      ...fileStat,
      markdown: rawText.slice(0, BOT_ROLE_CHARS),
      hash: hashRoleMarkdown(rawText),
      checkedAt,
    }
  }

  /** Physically isolated empty workspace directory for the Bot's main conversation. */
  workspaceDir(botId: string): string {
    return path.join(this.botDir(botId), 'workspace')
  }

  /** Ensures the Bot's isolated workspace exists, with a folder for each part of its space. */
  async ensureWorkspace(botId: string, deleted?: AbortSignal): Promise<string> {
    const dir = this.workspaceDir(botId)
    deleted?.throwIfAborted()
    await mkdir(dir, { recursive: true })
    deleted?.throwIfAborted()
    await Promise.all(
      Object.values(BOT_SPACE_FOLDERS).map((folder) =>
        mkdir(path.join(dir, folder), { recursive: true }).catch(() => {}),
      ),
    )
    return dir
  }

  /** Where a Bot saves the files it hands back with a job: a folder of its notes for that job. */
  handoffFilesDir(botId: string, handoffId: string): string {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(handoffId)) throw new Error(`Invalid hand-off: ${handoffId}`)
    return path.join(this.workspaceDir(botId), BOT_SPACE_FOLDERS.notes, 'handoffs', handoffId)
  }

  /** Where a Bot work session saves deliverable files for a request: notes/deliveries/<requestId>/. */
  deliveryFilesDir(botId: string, requestId: string): string {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(requestId)) throw new Error(`Invalid request: ${requestId}`)
    return path.join(this.workspaceDir(botId), BOT_SPACE_FOLDERS.notes, 'deliveries', requestId)
  }

  /**
   * Plain non-symlink files saved in a Bot's `notes/deliveries/<requestId>/` directory, sorted by
   * name and strictly bounded inside the Bot's workspace root.
   */
  async listDeliveryFiles(
    botId: string,
    requestId: string,
    platform: Platform,
    max: number,
  ): Promise<
    { name: string; path: string; bytes: number; mimeType: string | null; absolute: string }[]
  > {
    const dir = this.deliveryFilesDir(botId, requestId)
    let rootReal: string
    let dirReal: string
    try {
      rootReal = await realpath(this.workspaceDir(botId))
      dirReal = await realpath(dir)
    } catch {
      return []
    }
    if (!isInside(dirReal, rootReal, platform)) return []
    let names: string[]
    try {
      names = (await readdir(dirReal)).filter((name) => !name.startsWith('.')).sort()
    } catch {
      return []
    }
    const rel = `${BOT_SPACE_FOLDERS.notes}/deliveries/${requestId}`
    const files: {
      name: string
      path: string
      bytes: number
      mimeType: string | null
      absolute: string
    }[] = []
    for (const name of names) {
      if (files.length >= max) break
      const absolute = path.join(dirReal, name)
      const info = await lstat(absolute).catch(() => null)
      if (!info?.isFile()) continue
      files.push({
        name,
        path: `${rel}/${name}`,
        bytes: info.size,
        mimeType: inferDeliverableMimeType(name),
        absolute,
      })
    }
    return files
  }

  /**
   * The files a Bot saved for a job it was handed, at the top of that job's folder: plain files
   * only, never a link, at most `max`, by name.
   */
  async listHandoffFiles(
    botId: string,
    handoffId: string,
    platform: Platform,
    max: number,
  ): Promise<{ name: string; path: string; bytes: number; absolute: string }[]> {
    const dir = this.handoffFilesDir(botId, handoffId)
    let rootReal: string
    let dirReal: string
    try {
      rootReal = await realpath(this.workspaceDir(botId))
      dirReal = await realpath(dir)
    } catch {
      return []
    }
    // A folder replaced by a link out of the space hands nothing back.
    if (!isInside(dirReal, rootReal, platform)) return []
    let names: string[]
    try {
      names = (await readdir(dirReal)).filter((name) => !name.startsWith('.')).sort()
    } catch {
      return []
    }
    const rel = `${BOT_SPACE_FOLDERS.notes}/handoffs/${handoffId}`
    const files: { name: string; path: string; bytes: number; absolute: string }[] = []
    for (const name of names) {
      if (files.length >= max) break
      const absolute = path.join(dirReal, name)
      const info = await lstat(absolute).catch(() => null)
      if (!info?.isFile()) continue
      files.push({ name, path: `${rel}/${name}`, bytes: info.size, absolute })
    }
    return files
  }

  /** The three parts of a Bot's space, each with its top-level entries. */
  async listSpace(botId: string, platform: Platform): Promise<BotSpaceList> {
    const rootReal = await realpath(await this.ensureWorkspace(botId))
    const listIfPresent = async (dir: string, rel: string): Promise<BotWorkspaceEntry[]> => {
      try {
        return await listWorkspaceDir(dir, rel, rootReal, platform, this.readWorkspaceDir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
    }
    const part = async (folder: string): Promise<BotWorkspaceEntry[]> => {
      const target = path.join(rootReal, folder)
      let real: string
      try {
        real = await realpath(target)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ELOOP') return []
        throw error
      }
      // A part replaced by a link out of the space lists nothing.
      if (!withinWorkspaceRoot(real, rootReal, platform)) return []
      return listIfPresent(real, folder)
    }
    const folders = new Set(Object.values(BOT_SPACE_FOLDERS))
    const [root, notes, inbox, temp, totalBytes] = await Promise.all([
      listIfPresent(rootReal, ''),
      part(BOT_SPACE_FOLDERS.notes),
      part(BOT_SPACE_FOLDERS.inbox),
      part(BOT_SPACE_FOLDERS.temp),
      this.readWorkspaceBytes(botId, rootReal),
    ])
    const loose = root.filter((entry) => !folders.has(entry.name) && !entry.name.startsWith('.'))
    return {
      botId,
      displayPath: rootReal,
      totalBytes,
      notes: [...notes, ...loose].sort(compareWorkspaceEntries),
      inbox,
      temp,
    }
  }

  /**
   * Saves a file the user handed the Bot into its inbox, under a name of its own when one is
   * taken; the same name with the same content is the same file and is not saved twice.
   */
  async addToSpace(
    botId: string,
    name: string,
    bytes: Uint8Array,
    platform: Platform,
    mimeType?: string | null,
    deleted?: AbortSignal,
  ): Promise<BotWorkspaceEntry> {
    const clean = resolveSpaceFileName(name, bytes, mimeType)
    if (bytes.byteLength > BOT_SPACE_ADD_MAX_BYTES) {
      throw invalidParams('File is too large for the Bot space')
    }
    const rootReal = await realpath(await this.ensureWorkspace(botId, deleted))
    const inboxReal = await realpath(path.join(rootReal, BOT_SPACE_FOLDERS.inbox))
    if (!withinWorkspaceRoot(inboxReal, rootReal, platform)) {
      throw invalidParams('Path escapes Bot workspace via symlink')
    }
    const ext = path.extname(clean)
    const stem = clean.slice(0, clean.length - ext.length)
    for (let n = 1; n < 100; n++) {
      const candidate = n === 1 ? clean : `${stem} (${n})${ext}`
      const target = path.join(inboxReal, candidate)
      const existing = await lstat(target).catch(() => null)
      if (existing) {
        if (
          existing.isFile() &&
          existing.size === bytes.byteLength &&
          (await fileEqualsBytes(target, bytes))
        ) {
          return spaceEntry(candidate, existing.size, existing.mtimeMs)
        }
        continue
      }
      try {
        deleted?.throwIfAborted()
        await writeFile(target, bytes, { flag: 'wx' })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
      this.invalidateWorkspaceBytesCache(botId)
      return spaceEntry(candidate, bytes.byteLength, Date.now())
    }
    throw new Error('Too many files of the same name in the Bot space')
  }

  /**
   * Clears the Bot's temporary folder of what nothing changed in for `keepMs`, and of nothing that
   * may still hold work: see `sweepTempFolder`.
   */
  async sweepTemp(
    botId: string,
    now: number,
    keepMs: number,
    platform: Platform,
    options?: TempSweepOptions,
  ): Promise<TempSweep> {
    const nothing: TempSweep = { removed: [], kept: [] }
    // A move may have packed or set aside this workspace. Sweeping must not recreate it.
    let rootReal: string
    try {
      rootReal = await realpath(this.workspaceDir(botId))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return nothing
      throw error
    }
    const tempPath = path.join(rootReal, BOT_SPACE_FOLDERS.temp)
    const tempInfo = await lstat(tempPath).catch(() => null)
    // A temporary folder that is itself a link is left alone.
    if (!tempInfo?.isDirectory()) return nothing
    const tempReal = await realpath(tempPath)
    if (!withinWorkspaceRoot(tempReal, rootReal, platform)) return nothing
    const swept = await sweepTempFolder(tempReal, now - keepMs, platform, options)
    if (swept.removed.length + swept.kept.length > 0) this.invalidateWorkspaceBytesCache(botId)
    return swept
  }

  /**
   * Resolves a workspace-relative path to its real path: checked lexically first, then again after
   * `realpath`, so no link leads out of the workspace.
   */
  private async resolveExistingWorkspaceTarget(
    botId: string,
    relPath: string | undefined,
    platform: Platform,
  ): Promise<{ rootReal: string; targetReal: string; relPosix: string }> {
    const rootDir = await this.ensureWorkspace(botId)
    const rootReal = await realpath(rootDir)
    const segments = splitWorkspaceRelPath(relPath, platform)
    if (segments.length === 0) {
      return { rootReal, targetReal: rootReal, relPosix: '' }
    }
    const candidate = path.resolve(rootReal, ...segments)
    if (!withinWorkspaceRoot(candidate, rootReal, platform)) {
      throw invalidParams('Path escapes Bot workspace')
    }
    let targetReal: string
    try {
      targetReal = await realpath(candidate)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw notFound(`Workspace path not found: ${toPosixRelPath(segments)}`)
      }
      throw error
    }
    if (!withinWorkspaceRoot(targetReal, rootReal, platform)) {
      throw invalidParams('Path escapes Bot workspace via symlink')
    }
    return { rootReal, targetReal, relPosix: toPosixRelPath(segments) }
  }

  /** Lists one folder of the Bot's workspace, with the size of the whole workspace. */
  async listWorkspace(
    botId: string,
    relPath: string | undefined,
    platform: Platform,
  ): Promise<BotWorkspaceList> {
    const { rootReal, targetReal, relPosix } = await this.resolveExistingWorkspaceTarget(
      botId,
      relPath,
      platform,
    )
    const targetStat = await stat(targetReal)
    if (!targetStat.isDirectory()) {
      throw invalidParams('Workspace path is not a directory')
    }
    const [entries, totalBytes] = await Promise.all([
      listWorkspaceDir(targetReal, relPosix, rootReal, platform, this.readWorkspaceDir),
      this.readWorkspaceBytes(botId, rootReal),
    ])
    return {
      botId,
      displayPath: rootReal,
      currentPath: relPosix,
      totalBytes,
      entries,
    }
  }

  /**
   * Reads one file of the workspace for preview: returns a media/document grant (or descriptor for
   * a paired device) when recognized, reports binary files, or decodes up to 512 KB of UTF-8 text.
   */
  async readWorkspaceFile(
    botId: string,
    relPath: string,
    platform: Platform,
    options?: ReadWorkspaceFileOptions,
  ): Promise<BotWorkspaceFileContent | DeviceBotWorkspaceFileContent> {
    const { rootReal, targetReal, relPosix } = await this.resolveExistingWorkspaceTarget(
      botId,
      relPath,
      platform,
    )
    if (!relPosix) throw invalidParams('path must refer to a file')
    const info = await stat(targetReal)
    if (!info.isFile()) throw invalidParams('Workspace path is not a file')

    if (options?.forDevice && options.describeMedia) {
      const mediaFile = await options.describeMedia(targetReal, info)
      if (mediaFile) {
        return {
          path: relPosix,
          content: '',
          truncated: false,
          size: info.size,
          binary: true,
          workspacePath: rootReal,
          mediaFile,
        }
      }
    } else if (!options?.forDevice && options?.media) {
      const media = await options.media(targetReal, info)
      if (media) {
        return {
          path: relPosix,
          content: '',
          truncated: false,
          size: info.size,
          binary: true,
          workspacePath: rootReal,
          media,
        }
      }
    }

    const ext = path.extname(targetReal).toLowerCase()
    if (BINARY_EXTENSIONS.has(ext)) {
      return {
        path: relPosix,
        content: '',
        truncated: false,
        size: info.size,
        binary: true,
        workspacePath: rootReal,
      }
    }

    const handle = await open(targetReal, 'r')
    try {
      const readLimit = BOT_WORKSPACE_READ_MAX_BYTES + 1
      const buffer = Buffer.allocUnsafe(Math.min(info.size, readLimit))
      let totalRead = 0
      while (totalRead < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          totalRead,
          buffer.length - totalRead,
          totalRead,
        )
        if (bytesRead === 0) break
        totalRead += bytesRead
      }
      const sample = buffer.subarray(0, totalRead)
      const probeLen = Math.min(sample.length, WORKSPACE_BINARY_PROBE_BYTES)
      for (let i = 0; i < probeLen; i++) {
        if (sample[i] === 0) {
          return {
            path: relPosix,
            content: '',
            truncated: false,
            size: info.size,
            binary: true,
            workspacePath: rootReal,
          }
        }
      }
      const truncated =
        totalRead > BOT_WORKSPACE_READ_MAX_BYTES || info.size > BOT_WORKSPACE_READ_MAX_BYTES
      const slice = truncated ? sample.subarray(0, BOT_WORKSPACE_READ_MAX_BYTES) : sample
      const content = new TextDecoder('utf-8', { fatal: false }).decode(slice)
      return {
        path: relPosix,
        content,
        truncated,
        size: info.size,
        binary: false,
        workspacePath: rootReal,
      }
    } finally {
      await handle.close()
    }
  }

  /**
   * Deletes `relPath` in the workspace, a link itself rather than what it points to, or without
   * `relPath` empties `workspace/` while keeping the folder.
   */
  async cleanWorkspace(
    botId: string,
    relPath: string | undefined,
    platform: Platform,
    deleted?: AbortSignal,
  ): Promise<{ removed: number }> {
    const rootDir = await this.ensureWorkspace(botId, deleted)
    const rootReal = await realpath(rootDir)
    const segments = splitWorkspaceRelPath(relPath, platform)

    if (segments.length === 0) {
      const items = await readdir(rootReal, { withFileTypes: true })
      let removed = 0
      for (const item of items) {
        deleted?.throwIfAborted()
        const full = path.join(rootReal, item.name)
        await rm(full, { recursive: !item.isSymbolicLink(), force: true })
        removed++
      }
      if (removed > 0) this.invalidateWorkspaceBytesCache(botId)
      return { removed }
    }

    const candidate = path.resolve(rootReal, ...segments)
    if (!isInside(candidate, rootReal, platform)) {
      throw invalidParams('Path escapes Bot workspace')
    }
    // A linked parent folder must not lead the delete out of the workspace.
    let parentReal: string
    try {
      parentReal = await realpath(path.dirname(candidate))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw notFound(`Workspace path not found: ${toPosixRelPath(segments)}`)
      }
      throw error
    }
    if (!withinWorkspaceRoot(parentReal, rootReal, platform)) {
      throw invalidParams('Path escapes Bot workspace via symlink')
    }
    const safeTarget = path.join(parentReal, path.basename(candidate))
    let linkInfo
    try {
      linkInfo = await lstat(safeTarget)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw notFound(`Workspace path not found: ${toPosixRelPath(segments)}`)
      }
      throw error
    }
    if (linkInfo.isSymbolicLink()) {
      deleted?.throwIfAborted()
      await rm(safeTarget, { force: true })
      this.invalidateWorkspaceBytesCache(botId)
      return { removed: 1 }
    }
    const targetReal = await realpath(safeTarget)
    if (!isInside(targetReal, rootReal, platform)) {
      throw invalidParams('Path escapes Bot workspace via symlink')
    }
    deleted?.throwIfAborted()
    await rm(targetReal, { recursive: true, force: true })
    this.invalidateWorkspaceBytesCache(botId)
    return { removed: 1 }
  }

  /** The checked absolute path `bots.workspaceReveal` opens, and whether it is a folder. */
  async resolveWorkspaceRevealTarget(
    botId: string,
    relPath: string | undefined,
    platform: Platform,
  ): Promise<{ absolutePath: string; isDirectory: boolean }> {
    const { targetReal } = await this.resolveExistingWorkspaceTarget(botId, relPath, platform)
    const info = await stat(targetReal)
    return { absolutePath: targetReal, isDirectory: info.isDirectory() }
  }

  /** The Bots whose folder is there while its bot.json cannot be read. */
  unreadableBotIds: string[] = []

  /** yuyu: The ledger of the work or of the hand-offs is there but could not all be read. */
  get workUnread(): boolean {
    return (
      this.handoffsStuck ||
      !this.requests.readWhole ||
      this.unreadable[0].any ||
      this.unreadable[1].any
    )
  }

  /** yuyu: Damaged Bot ledger files or copies still holding back auto-archive. */
  unreadWorkFiles(): string[] {
    if (!this.workUnread) return []
    const files: string[] = []
    const botRecordsFile = path.join(path.dirname(this.requestsFile), BOT_RECORDS_FILE)
    // One stuck on a ledger that did not read may not even be there; the ledger is listed below.
    if (this.handoffsStuck && !this.unreadable[1].stateUnread) files.push(this.handoffsFile)
    if (this.requests.isStuck && !this.unreadable[0].stateUnread) files.push(this.requestsFile)
    if (!this.requests.windowLoaded) files.push(botRecordsFile)
    files.push(
      ...this.unreadable[0].holdFiles(),
      ...this.unreadable[1].holdFiles(),
      ...this.unreadable[2].holdFiles(),
    )
    return files.length > 0 ? [...new Set(files)] : [botRecordsFile]
  }

  /** yuyu: Rechecks whether damaged Bot ledger backups still sit on disk. */
  async refreshWorkUnread(): Promise<boolean> {
    await Promise.all([
      this.unreadable[0].refresh(),
      this.unreadable[1].refresh(),
      this.unreadable[2].refresh(),
    ])
    return this.workUnread
  }

  /** yuyu: Unread Bot ledger files holding back auto-archive, as an `UnreadSource`. */
  unreadWorkSource(loaded: () => boolean = () => true): UnreadSource {
    return {
      holdFiles: () => (loaded() ? this.unreadWorkFiles() : []),
      refresh: () => this.refreshWorkUnread(),
    }
  }

  /** Whether the hand-offs ledger did not all read or could not be backed up. */
  get handoffsUnread(): boolean {
    return this.handoffsStuck || this.unreadable[1].any
  }

  /** Whether an unreadable hand-off record may be a child of `parentId`. */
  mayHaveChildHandoff(parentId: string): boolean {
    return this.handoffsStuck || this.unreadable[1].mayName('parentHandoffId', parentId, 'handoffs')
  }

  /** Whether an unreadable request record may be a child of `parentId`. */
  mayHaveChildRequest(parentId: string, mayBeFolderParent = true): boolean {
    if (mayBeFolderParent) {
      if (!this.requests.windowLoaded || this.requests.isStuck) return true
      return this.unreadable[0].mayName('parentRequestId', parentId, 'requests')
    }
    return this.unreadable[0].namesField('parentRequestId', parentId, 'requests')
  }

  /** Whether an unreadable hand-off record may have been started by this request. */
  mayHaveOutgoingHandoff(requestId: string, sessionId: string | null): boolean {
    if (this.handoffsStuck) return true
    if (!this.unreadable[1].any) return false
    return this.unreadable[1].mayMatch('handoffs', (value) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return true
      const record = value as Record<string, unknown>
      const srcReq = record.sourceRequestId
      if (typeof srcReq === 'string' && srcReq !== '') return srcReq === requestId
      if (srcReq !== undefined && srcReq !== null) return true
      const srcSess = record.sourceSessionId
      if (typeof srcSess === 'string' && srcSess !== '') {
        return sessionId !== null && srcSess === sessionId
      }
      return true
    })
  }

  /** Loads all persisted Bots and their ROLE.md files from disk. */
  async loadAllBots(): Promise<StoredBot[]> {
    this.unreadableBotIds = []
    let entries: string[]
    try {
      entries = await readdir(this.botsRoot)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const result: StoredBot[] = []
    const savedChats = await this.records.readLists('chat', parseBotChat)
    for (const entry of entries) {
      if (!BOT_ID_RE.test(entry)) continue
      const dir = path.join(this.botsRoot, entry)
      try {
        const jsonText = await readText(path.join(dir, 'bot.json'))
        if (jsonText === null) {
          // A restore can stop after saving ROLE.md. Its surviving edits must not
          // look like a deleted Bot when sync resumes after a restart.
          if ((await this.statRole(entry)).exists) this.unreadableBotIds.push(entry)
          continue
        }
        const raw = withSavedChats(JSON.parse(jsonText), savedChats.get(entry) ?? [])
        const parsed = parseBotJson(raw)
        if (!parsed) {
          this.log('warn', `Skipping malformed bot config in ${entry}`)
          this.unreadableBotIds.push(entry)
          continue
        }
        const roleSnapshot = await this.readRole(entry)
        await this.records.saveList('chat', entry, chatEntries(parsed))
        result.push({
          bot: parsed,
          roleMarkdown: roleSnapshot.markdown,
          roleSnapshot,
          ...(Array.isArray((raw as { chats?: unknown }).chats)
            ? {}
            : { legacyTopics: true as const }),
          ...((raw as { limitsVersion?: unknown }).limitsVersion === BOT_LIMITS_VERSION
            ? {}
            : { legacyLimits: true as const }),
          ...(hasGrantsVersion(raw) ? {} : { legacyGrants: true as const }),
        })
      } catch (error) {
        this.log('warn', `Could not read bot ${entry}: ${(error as Error).message}`)
        this.unreadableBotIds.push(entry)
      }
    }
    return result.sort((a, b) => a.bot.createdAt - b.bot.createdAt)
  }

  /** 仅原子写入 bot.json 并确保隔离工作区存在，绝不重写或触碰 ROLE.md。 */
  async saveBotConfig(bot: Bot, recentChats = RECENT_CHATS, commit?: CommitWrite): Promise<void> {
    const dir = this.botDir(bot.id)
    const workspace = this.workspaceDir(bot.id)
    await mkdir(dir, { recursive: true })
    if (!(await isLink(workspace))) await mkdir(workspace, { recursive: true })
    // The database first, so a chat is never in neither.
    const unsaved = await this.records.saveList('chat', bot.id, chatEntries(bot))
    const contents = `${JSON.stringify(storedBot(bot, recentChats, unsaved), null, 2)}\n`
    await this.settingsFiles.write(bot.id, contents, commit)
    const index = this.unreadableBotIds.indexOf(bot.id)
    if (index !== -1) this.unreadableBotIds.splice(index, 1)
  }

  /**
   * 原子写入 ROLE.md 并返回最新磁盘快照；当提供 expectedHash 时先校验磁盘真实内容哈希，
   * 若与预期不符则拒绝覆盖、记警告并抛出 BotRoleConflictError。
   */
  async saveRole(
    botId: string,
    roleMarkdown: string,
    options?: { expectedHash?: string },
  ): Promise<BotRoleSnapshot> {
    const dir = this.botDir(botId)
    await mkdir(dir, { recursive: true })
    const normalized = roleMarkdown.slice(0, BOT_ROLE_CHARS)
    if (options?.expectedHash !== undefined) {
      const disk = await this.readRoleFile(botId)
      if (disk.hash !== options.expectedHash) {
        this.log(
          'warn',
          `Refused to overwrite externally modified ROLE.md for Bot ${botId} ` +
            `(expected=${options.expectedHash.slice(0, 12)}, disk=${disk.hash.slice(0, 12)})`,
        )
        throw new BotRoleConflictError(botId, options.expectedHash, disk)
      }
    }
    await writeFileAtomic(this.roleFilePath(botId), normalized)
    const fileStat = await this.statRole(botId)
    return {
      ...fileStat,
      markdown: normalized,
      hash: hashRoleMarkdown(normalized),
      checkedAt: Date.now(),
    }
  }

  /** Removes a Bot's directory on disk (session retention is handled by BotManager). */
  async deleteBotDir(botId: string): Promise<void> {
    this.invalidateWorkspaceBytesCache(botId)
    await rm(this.botDir(botId), { recursive: true, force: true })
    await this.records.removeBot(botId)
  }

  private async setAsideMove(dir: string): Promise<string | null> {
    const backup = dir + MOVING_OUT
    if (await movePathTaken(backup)) throw new Error(`An earlier move left files at ${backup}`)
    if (!(await movePathTaken(dir))) return null
    await this.renamePath(dir, backup)
    return backup
  }

  private async restoreMove(dir: string): Promise<boolean> {
    if (await movePathTaken(dir)) {
      this.log('warn', `Kept files at ${dir + MOVING_OUT} because ${dir} is in use`)
      return false
    }
    const move = (from: string, to: string) => this.renamePath(from, to)
    return restoreSetAsideDir(dir + MOVING_OUT, dir, move, this.log)
  }

  /** The Bot folder is set aside first and put back last, so it also identifies its memory. */
  async recoverMoves(memoryDir?: (botId: string) => string | null | undefined): Promise<void> {
    const names = await readdir(this.botsRoot).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
      if (!name.endsWith(MOVING_OUT)) continue
      const id = name.slice(0, -MOVING_OUT.length)
      if (!BOT_ID_RE.test(id)) continue
      const dir = this.botDir(id)
      if (await movePathTaken(dir)) continue
      try {
        const text = await readText(path.join(this.botsRoot, name, 'bot.json'))
        if (text !== null) {
          const bot = parseMovedBot(JSON.parse(text))
          if (bot?.id !== id || !bot.paused || !bot.relocatedTo?.leaving) continue
        }
        const memory = memoryDir?.(id)
        if (memory && (await movePathTaken(memory + MOVING_OUT))) await this.restoreMove(memory)
        await this.restoreMove(dir)
      } catch (error) {
        this.log('warn', `Could not restore files of Bot ${id} from ${name}: ${String(error)}`)
      }
    }
  }

  /** Check and clear only the directories taken out of circulation, never a later writer's. */
  async finishMove(
    botId: string,
    memoryDir: string | null,
    leftChats: boolean,
    matches: ((dir: string, memory: string | null) => Promise<boolean>) | null,
  ): Promise<string[]> {
    this.invalidateWorkspaceBytesCache(botId)
    const dir = this.botDir(botId)
    let source: string | null = null
    let memory: string | null = null
    const keep = async (): Promise<string[]> => {
      const kept: string[] = []
      if (memoryDir && memory && !(await this.restoreMove(memoryDir))) kept.push(memory)
      if (memoryDir && (await movePathTaken(memoryDir))) kept.push(memoryDir)
      if (source && !(await this.restoreMove(dir))) {
        await this.records.removeBot(botId)
        if (await movePathTaken(dir)) kept.unshift(dir)
        return [source, ...kept]
      }
      if (await isLink(dir)) {
        const outside = await realpath(dir)
        await this.keepLinkedWorkspace(dir, this.workspaceDir(botId))
        await this.records.removeBot(botId)
        return [outside, ...kept]
      }
      await this.retireBotKeepFiles(botId)
      return [dir, ...kept]
    }
    if (!matches) return keep()
    try {
      source = await this.setAsideMove(dir)
      if (source && memoryDir) memory = await this.setAsideMove(memoryDir)
      if (
        !source ||
        !(await matches(source, memory)) ||
        (await movePathTaken(dir)) ||
        (memoryDir && (await movePathTaken(memoryDir)))
      ) {
        return keep()
      }
    } catch (error) {
      this.log('warn', `Could not verify original files of Bot ${botId}: ${String(error)}`)
      return keep()
    }
    if (memory) await rm(memory, { recursive: true, force: true })
    if (leftChats) {
      await this.keepOnlyMedia(source)
      if (!(await this.restoreMove(dir))) {
        return (await movePathTaken(dir)) ? [source, dir] : [source]
      }
    } else {
      await rm(source, { recursive: true, force: true })
      await this.records.removeBot(botId)
    }
    return []
  }

  /**
   * Removes a moved Bot's directory but for the pictures, clips and sounds in its workspace, which
   * the chats it left on this computer show by their path. A workspace that is a link stays as it
   * is, whether or not its folder is there: what lies behind a link is the user's, not the Bot's.
   */
  private async keepOnlyMedia(dir: string): Promise<void> {
    const workspace = path.join(dir, 'workspace')
    if (await isLink(dir)) return this.keepLinkedWorkspace(dir, workspace)
    const linked = await isLink(workspace)
    if (!linked) await mkdir(workspace, { recursive: true })
    for (const name of await readdir(dir)) {
      const target = path.join(dir, name)
      if (target !== workspace) await rm(target, { recursive: true, force: true })
    }
    if (!linked) await removeAllButMedia(workspace)
  }

  /**
   * Replaces `dir`, a link in place of the Bot's directory, with a directory that holds a link to
   * the workspace alone: the bot.json behind it would bring the Bot back here at the next start.
   */
  private async keepLinkedWorkspace(dir: string, workspace: string): Promise<void> {
    const parent = await realpath(path.dirname(dir))
    const behind = path.resolve(parent, await readlink(dir), path.basename(workspace))
    await rm(dir, { force: true })
    try {
      await mkdir(dir)
      await symlink(behind, workspace, 'junction')
    } catch (error) {
      this.log('warn', `Could not link ${workspace} again: ${(error as Error).message}`)
    }
  }

  /** The Bots with a directory here, one that moved away and left chats included. */
  async botDirIds(): Promise<string[]> {
    const names = await readdir(this.botsRoot).catch(() => [])
    return names.filter((name) => BOT_ID_RE.test(name))
  }

  /** Lets go of the link `keepOnlyMedia` left, so that nothing is written behind it. */
  async dropWorkspaceLink(botId: string): Promise<void> {
    const workspace = this.workspaceDir(botId)
    if (await isLink(workspace)) await rm(workspace, { force: true })
  }

  /** Removes what `keepOnlyMedia` left, unless a Bot's own files are in the directory again. */
  async deleteLeftDir(botId: string): Promise<void> {
    const dir = this.botDir(botId)
    if ((await movePathTaken(dir + MOVING_OUT)) || (await isLink(dir))) return
    if ((await movePathTaken(dir)) && !(await onlyChatMedia(dir))) return
    await this.deleteBotDir(botId)
  }

  /**
   * Retires a Bot record so it does not reload on restart while keeping its folder, workspace,
   * ROLE.md and avatar files intact on disk.
   */
  async retireBotKeepFiles(botId: string): Promise<void> {
    this.invalidateWorkspaceBytesCache(botId)
    const dir = this.botDir(botId)
    await rename(path.join(dir, 'bot.json'), path.join(dir, 'bot.moved.json')).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
    await this.records.removeBot(botId)
  }

  /** Creates a symbolic link on disk (method on storage so tests can simulate permission errors). */
  createSymlink(target: string, linkPath: string): Promise<void> {
    return symlink(target, linkPath)
  }

  /** Renames a file or folder on disk (method on storage so tests can simulate busy/permission errors). */
  renamePath(from: string, to: string): Promise<void> {
    return rename(from, to)
  }

  /** Saves an uploaded custom avatar after validating format header and <= 64 KB limit. */
  async saveAvatar(
    botId: string,
    mimeType: BotAvatarMimeType,
    dataBase64: string,
  ): Promise<string> {
    if (!(BOT_AVATAR_MIME_TYPES as readonly string[]).includes(mimeType)) {
      throw new Error('Unsupported avatar image format')
    }
    const clean = dataBase64.replace(/^data:[^;]+;base64,/, '')
    const bytes = Buffer.from(clean, 'base64')
    if (bytes.byteLength === 0 || bytes.byteLength > BOT_AVATAR_MAX_BYTES) {
      throw new Error(`Avatar image must be between 1 byte and ${BOT_AVATAR_MAX_BYTES} bytes`)
    }
    const actualMime = sniffBotAvatarMime(bytes)
    if (!actualMime) {
      throw new Error('Unsupported avatar image format')
    }
    const dir = this.botDir(botId)
    await mkdir(dir, { recursive: true })
    const fileName = avatarFileName('avatar', AVATAR_EXT[actualMime], bytes)
    await writeFile(path.join(dir, fileName), bytes)
    return fileName
  }

  /**
   * Copies 1–5 expression state assets from an installed avatar pack into the Bot folder so
   * removing the pack later or migrating the Bot never breaks its avatar.
   */
  async savePackAvatarFiles(
    botId: string,
    files: Partial<Record<AvatarPackState, { mime: AvatarPackImageMime; bytes: Uint8Array }>>,
    rigBundle?: {
      rig: AvatarRig
      assetFiles?: Record<string, { mime: AvatarPackImageMime; bytes: Uint8Array }>
    },
  ): Promise<{
    file: string
    stateFiles: Partial<Record<AvatarPackState, string>>
    rigFile?: string
    rigAssets?: string[]
  }> {
    if (!files.idle || files.idle.bytes.byteLength === 0) {
      throw new Error('Avatar pack character is missing an idle image')
    }
    const dir = this.botDir(botId)
    await mkdir(dir, { recursive: true })
    const stateFiles: Partial<Record<AvatarPackState, string>> = {}
    for (const st of AVATAR_PACK_STATES) {
      const entry = files[st]
      if (!entry) continue
      if (entry.bytes.byteLength === 0 || entry.bytes.byteLength > AVATAR_PACK_MAX_IMAGE_BYTES) {
        throw new Error(
          `Avatar state image ${st} exceeds the ${AVATAR_PACK_MAX_IMAGE_BYTES} byte limit`,
        )
      }
      const ext = PACK_AVATAR_EXT[entry.mime]
      if (!ext) throw new Error(`Unsupported avatar image format: ${entry.mime}`)
      const fileName = avatarFileName(`avatar-${st}`, ext, entry.bytes)
      await writeFile(path.join(dir, fileName), entry.bytes)
      stateFiles[st] = fileName
    }
    let rigFile: string | undefined
    const rigAssets: string[] = []
    if (rigBundle?.rig) {
      const assetMap: Record<string, string> = {}
      let idx = 0
      for (const [rel, entry] of Object.entries(rigBundle.assetFiles ?? {})) {
        if (entry.bytes.byteLength === 0 || entry.bytes.byteLength > AVATAR_PACK_MAX_IMAGE_BYTES) {
          throw new Error(`Avatar rig sprite ${rel} exceeds the byte limit`)
        }
        const ext = PACK_AVATAR_EXT[entry.mime]
        if (!ext) throw new Error(`Unsupported avatar rig sprite format: ${entry.mime}`)
        const localName = avatarFileName(`avatar-rig-${idx++}`, ext, entry.bytes)
        await writeFile(path.join(dir, localName), entry.bytes)
        assetMap[rel] = localName
        rigAssets.push(localName)
      }
      const rewritten = rewriteAvatarRigAssets(rigBundle.rig, assetMap)
      const rigJson = Buffer.from(JSON.stringify(rewritten), 'utf8')
      if (rigJson.byteLength <= AVATAR_RIG_MAX_BYTES) {
        rigFile = avatarFileName('avatar-rig', 'json', rigJson)
        await writeFile(path.join(dir, rigFile), rigJson)
      }
    }
    return {
      file: stateFiles.idle!,
      stateFiles,
      ...(rigFile ? { rigFile } : {}),
      ...(rigAssets.length > 0 ? { rigAssets } : {}),
    }
  }

  /** Reads a local custom or copied pack avatar image as a data URL for renderer display. */
  async readAvatarDataUrl(botId: string, fileName: string): Promise<string | null> {
    if (!/^[a-z0-9._-]+$/i.test(fileName)) return null
    const ext = path.extname(fileName).toLowerCase()
    const mime = MIME_BY_EXT[ext]
    if (!mime) return null
    try {
      const bytes = await readFile(path.join(this.botDir(botId), fileName))
      if (bytes.byteLength === 0 || bytes.byteLength > AVATAR_PACK_MAX_IMAGE_BYTES) return null
      return `data:${mime};base64,${bytes.toString('base64')}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  /** The open and recent requests, as `requests.load` gives them with where older ones go on. */
  async loadRequests(): Promise<BotRequest[]> {
    return (await this.requests.load()).requests
  }

  saveRequests(...args: Parameters<RequestStore['save']>): Promise<boolean> {
    return this.requests.save(...args)
  }

  /**
   * Leaves what a version from before the database can go on with: each Bot's file with its newest
   * chats, and the newest requests.
   */
  async leaveForOlder(
    bots: readonly Bot[],
    requests: readonly BotRequest[],
    pinned: ReadonlySet<string>,
  ): Promise<void> {
    try {
      await this.requests.leaveForOlder(requests, pinned, compactRequestForStorage)
      await Promise.all(
        bots
          .filter((bot) => botChats(bot).length > RECENT_CHATS)
          .map((bot) => this.saveBotConfig(bot, OLDER_CHATS)),
      )
    } catch (error) {
      this.log('warn', `Could not leave the Bots' files for older versions: ${String(error)}`)
    }
  }

  async close(): Promise<void> {
    await this.records.close()
    await this.unreadable[2].settled()
  }

  /** Loads in-flight @Bot handoffs persisted across host restarts. */
  async loadHandoffs(): Promise<BotHandoffRecord[]> {
    return (await this.loadHandoffLedger()).handoffs
  }

  /** Loads in-flight hand-offs and the latest ones that ended, the newest of those first. */
  async loadHandoffLedger(): Promise<HandoffLedger> {
    const [, unreadable] = this.unreadable
    try {
      await unreadable.load()
    } catch (error) {
      this.handoffsStuck = true
      this.log(
        'error',
        `Could not keep ${this.handoffsFile}, so it is not written: ${String(error)}`,
      )
    }
    const text = await readText(this.handoffsFile)
    const { ledger, left, whole } = readHandoffLedger(text, unreadable, {
      handoff: parseHandoff,
      view: parseHandoffView,
      outcome: parseChildHandoffOutcome,
    })
    ledger.history = ledger.history
      .sort((a, b) => (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt))
      .slice(0, MAX_HANDOFF_HISTORY)
    if (this.handoffsStuck) return ledger
    try {
      if (!whole) await unreadable.lose()
      const { changed, finish } = await unreadable.settle(left)
      if (!changed && whole) return ledger
      const { handoffs, history, requestChildHandoffs } = ledger
      const written = this.saveHandoffs(handoffs, history, requestChildHandoffs)
      await written.then(finish, (error: unknown) =>
        this.log('warn', `Could not write the bot handoffs ledger: ${String(error)}`),
      )
    } catch (error) {
      this.handoffsStuck = true
      this.log(
        'error',
        `Could not keep ${this.handoffsFile}, so it is not written: ${String(error)}`,
      )
    }
    return ledger
  }

  /** Atomically persists in-flight @Bot handoffs ordered by creation time, and those that ended. */
  async saveHandoffs(
    handoffs: readonly BotHandoffRecord[],
    history: readonly HandoffHistoryEntry[] = [],
    requestChildHandoffs?: Record<string, BotChildHandoffOutcome[]>,
  ): Promise<void> {
    if (this.handoffsStuck) return
    const ordered = [...handoffs].sort((a, b) => a.createdAt - b.createdAt)
    const ended = [...history]
      .sort((a, b) => (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt))
      .slice(0, MAX_HANDOFF_HISTORY)
    const hasChildOutcomes =
      requestChildHandoffs !== undefined && Object.keys(requestChildHandoffs).length > 0
    const payload: HandoffsEnvelope = {
      version: 1,
      handoffs: ordered,
      history: ended,
      ...(hasChildOutcomes ? { requestChildHandoffs } : {}),
    }
    await writeFileAtomic(this.handoffsFile, `${JSON.stringify(payload)}\n`)
  }

  /** Loads what the coordinator held between turns before the host stopped. */
  async loadRuntime(): Promise<BotRuntimeState> {
    const text = await readText(this.runtimeFile)
    if (!text) return emptyBotRuntimeState()
    try {
      return parseRuntime(JSON.parse(text))
    } catch (error) {
      this.log('warn', `Could not read bot runtime state: ${(error as Error).message}`)
      return emptyBotRuntimeState()
    }
  }

  async saveRuntime(state: BotRuntimeState): Promise<void> {
    await this.settingsFiles.write(
      'bots-runtime',
      `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`,
    )
  }

  /** The user's order of the Bots: empty when none was saved, null when it cannot be read. */
  async loadOrder(): Promise<string[] | null> {
    try {
      const text = await readText(this.orderFile)
      if (text === null) return []
      const saved: unknown = JSON.parse(text)
      const order = (saved as { order?: unknown } | null)?.order
      if (Array.isArray(order)) return [...new Set(order.filter(isBotId))]
      this.log('warn', 'Could not read the Bot order: the file is malformed')
    } catch (error) {
      this.log('warn', `Could not read the Bot order: ${(error as Error).message}`)
    }
    return null
  }

  async saveOrder(order: readonly string[]): Promise<void> {
    await writeFileAtomic(this.orderFile, `${JSON.stringify({ version: 1, order }, null, 2)}\n`)
  }
}

/** Infers a conservative MIME type from a deliverable filename extension, or null when unknown. */
export function inferDeliverableMimeType(fileName: string): string | null {
  const ext = path.extname(fileName).toLowerCase()
  return DELIVERABLE_MIME_BY_EXT[ext] ?? null
}
