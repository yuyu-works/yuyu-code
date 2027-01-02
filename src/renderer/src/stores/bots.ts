// Renderer Zustand store for Kettu Bots: the Bots of this computer and of every host it connects
// to, each kept with its home host, their work ledger, target host snapshots, the plugin Bot
// channels of this computer and of the hosts Bots live on, custom avatar cache, and bots.* RPC
// wrappers.

import type { WorktreeInspection } from '@shared/git'
import { create } from 'zustand'
import type { HostParams, HostResult, SessionSummary } from '@shared/agent-host'
import { applyPackAvatarAcrossHosts } from '@shared/avatar-packs'
import {
  authorizedHostsFromGrants,
  grantLevelOfScope,
  grantsFromAuthorizedHosts,
} from '@shared/bot-grants'
import {
  botChatOfSession,
  botChats,
  isBotDefaultChat,
  type BotChat,
  botWorkVisibility,
  channelModeOf,
  effectiveAuthorizedHosts,
  isBotAvatarPalette,
  type BotAvatarPalette,
  isBotLimits,
  isBotWorkReadOnly,
  normalizeBotAvatar,
  normalizeBotLimits,
  resolveShownBotChatSession,
  type BotAvatar,
  type BotAvatarMimeType,
  type BotChannelBindingPatch,
  type BotChannelConfig,
  type BotChannelView,
  type BotChanges,
  type BotChatStart,
  type BotCheckFolderResult,
  type BotDraft,
  type BotGrant,
  type BotGrantRef,
  type BotMemoryProposal,
  type BotSpaceList,
  type BotWorkspaceEntry,
  type BotGrantLevel,
  type BotHostTarget,
  type BotList,
  type BotPairingCode,
  type BotPersonalState,
  type BotReassignParams,
  type BotReassignRef,
  type BotReassignResult,
  type BotHandoffView,
  type BotRequest,
  type BotRoutingMode,
  type BotStatus,
  type BotView,
  type BotWebhookInput,
  type BotWorkVisibility,
  type BotWorkspaceFileContent,
  type BotWorkspaceList,
} from '@shared/bots'
import { sortBotsByPriority } from '@shared/bot-sidebar-dedupe'
import type { BotDeliveryAction } from '@shared/bot-delivery'
import {
  botHasMoreChats,
  compareBotCursors,
  mergeBotChatPages,
  type BotPageCursor,
} from '@shared/bot-paging'
import {
  botChatStartOverride,
  botEmptyStartKey,
  botStartForHost,
  dropBotEmptyStarts,
  isDefaultBotEmptyStart,
  pruneBotEmptyStarts,
  resolveBotEmptyStart,
  type BotEmptyComposerStart,
} from './bot-empty-start'
import type { OverviewLoadResult } from '@shared/home-inbox'
import {
  botEmptyPromptStashScopeKey,
  planBotPromptStashReconciliation,
  type BotPromptStashSnapshot,
  type StashedPrompt,
} from '@shared/prompt-stash'
import { isPermissionScope } from '@shared/routines'
import { scopeBotRequestForWindow } from '@renderer/lib/host-session-qualify'
import { applyBotHandoffBatch, buildArchiveParams, scopeBotHandoff } from './bot-handoff-patch'
import type { UserContent } from '@shared/thread'
import {
  botHost,
  botKey,
  botRequestHost,
  errorMessage,
  forgetBotHost,
  fromHost,
  hasBotOnHost,
  host,
  hostAt,
  hostOfBotKey,
  learnBotHost,
  learnBotRequestHost,
  markSessionLocal,
  rawSessionId,
  relinkBotWork,
  resolveBotHomeHost,
  resolveRecordTargetHost,
} from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { avatarPackHostKey, useAvatarPacksStore } from './avatar-packs'
import { loadBotGroups } from './bot-groups'
import { forgetBotChatLists } from './bot-chat-list'
import {
  botChatsBefore,
  clearBotChatLoad,
  dropBotKeys,
  failBotChatLoad,
  keepShownBotChat,
  nextBotChatLoadSeq,
  shownBotChatAfter,
  type BotChatLoadState,
} from './bot-chat-views'
import {
  INITIAL_BOT_TARGETS_STATE,
  NO_BOT_TARGETS,
  refreshBotTargets,
  syncBotTargetNames,
  type BotTargetsFetchState,
} from './bot-targets'
import {
  botStashAccountId,
  cancelBotStashRestore,
  migratePromptStashScope,
  prepareBotStashRestore,
  reconcileBotStashRestore,
  removeStashedPromptsByScope,
  removeStashedPromptsForBot,
  setBotStashSessionLookup,
} from './prompt-stash'
import { useSessionsStore } from './sessions'

/**
 * Grace window (ms) during which a previously connected external channel keeps its
 * sidebar presence while transiently reconnecting (covers e.g. Telegram 20s long-poll
 * recovery and WebSocket backoff retries without flickering the Bot subtitle).
 */
export const BOT_CHANNEL_RECONNECT_GRACE_MS = 30_000

/** Per-channel stability record used by the sidebar to absorb transient reconnects. */
export type BotChannelGraceEntry =
  { status: 'connected' } | { status: 'reconnecting'; graceUntil: number }

export type BotChannelGraceMap = Readonly<Record<string, BotChannelGraceEntry>>

/**
 * Reconciles sidebar reconnect-grace state against the latest channel snapshots.
 *
 * - `connected` channels are tracked as connected.
 * - Enabled, configured channels transitioning from `connected` into `reconnecting`
 *   or `connecting` enter a single fixed grace window (`now + graceMs`) that is not
 *   extended by subsequent retry transitions (`reconnecting` <-> `connecting`).
 * - Channels reporting `off` or `error`, disabled/unconfigured channels, removed
 *   channels, and expired grace windows are dropped immediately.
 * - Channels never observed as `connected` do not receive a grace window.
 */
export function reconcileBotChannelGrace(
  prev: BotChannelGraceMap,
  channels: readonly BotChannelView[],
  now: number,
  graceMs = BOT_CHANNEL_RECONNECT_GRACE_MS,
): BotChannelGraceMap {
  const next: Record<string, BotChannelGraceEntry> = {}
  let changed = false

  for (const ch of graceItems(channels)) {
    const key = ch.key
    const existing = prev[key]

    if (ch.state === 'connected') {
      if (existing?.status === 'connected') {
        next[key] = existing
      } else {
        next[key] = { status: 'connected' }
        changed = true
      }
      continue
    }

    const isTransientReconnect =
      ch.eligible && (ch.state === 'reconnecting' || ch.state === 'connecting')

    if (isTransientReconnect && existing) {
      if (existing.status === 'connected') {
        if (graceMs > 0) {
          next[key] = { status: 'reconnecting', graceUntil: now + graceMs }
        }
        changed = true
        continue
      }
      if (now < existing.graceUntil) {
        next[key] = existing
        continue
      }
    }

    if (existing !== undefined) {
      changed = true
    }
  }

  if (!changed && Object.keys(next).length === Object.keys(prev).length) {
    return prev
  }
  return next
}

/** The grace key of a Bot's own connection on a channel; a shared channel uses its own key. */
export function botChannelGraceKey(channelKey: string, botId: string): string {
  return `${channelKey}#${botId}`
}

/** What can be connected: each shared channel, and each Bot's own connection on the others. */
function graceItems(
  channels: readonly BotChannelView[],
): { key: string; state: BotChannelView['state']; eligible: boolean }[] {
  return channels.flatMap((ch) =>
    channelModeOf(ch) === 'connections'
      ? (ch.connections ?? []).map((conn) => ({
          key: botChannelGraceKey(ch.channelKey, conn.botId),
          state: conn.state,
          eligible: conn.active,
        }))
      : [
          {
            key: ch.channelKey,
            state: ch.state,
            eligible: ch.config.enabled && ch.missingRequiredSettings.length === 0,
          },
        ],
  )
}

/** Returns the earliest active grace deadline (ms), or null when no channel is in grace. */
export function nextBotChannelGraceExpiry(grace: BotChannelGraceMap): number | null {
  let earliest: number | null = null
  for (const entry of Object.values(grace)) {
    if (entry.status !== 'reconnecting') continue
    if (earliest === null || entry.graceUntil < earliest) {
      earliest = entry.graceUntil
    }
  }
  return earliest
}

export {
  botChatStartOverride,
  botEmptyStartKey,
  isDefaultBotEmptyStart,
  resolveBotEmptyStart,
  type BotEmptyComposerStart,
}

/** Whether a first message to one of the Bot's open chats is on its way. */
export function botSendPending(
  state: Partial<Pick<BotsStore, 'pendingMain' | 'pendingChat'>>,
  bot: Pick<BotView, 'id'>,
  chats: readonly BotChat[],
): boolean {
  return (
    Boolean(state.pendingMain?.[bot.id]) ||
    chats.some(
      (chat) => !chat.archived && Boolean(state.pendingChat?.[botEmptyStartKey(bot.id, chat.id)]),
    )
  )
}

function releaseStashedAttachments(entries: readonly StashedPrompt[]): void {
  const attachments = entries.flatMap((entry) => entry.attachments)
  if (attachments.length === 0) return
  // Lazy-load composer attachments so importing `stores/bots` in Node unit tests does not pull in
  // `@renderer/lib/platform`.
  void import('@renderer/features/session/composer/attachments')
    .then(({ releaseUnusedSavedAttachments }) => releaseUnusedSavedAttachments(attachments))
    .catch(() => {})
}

function botPromptStashSnapshot(bot: BotView): BotPromptStashSnapshot {
  return {
    id: bot.id,
    mainSessionId: bot.mainSessionId,
    defaultChatId: bot.defaultChatId,
    chats: botChats(bot),
  }
}

/** Archived sessions can refer to chats outside the Bot's initial archive page. */
export async function withBotStashRestore<T>(
  botId: string,
  name: { chatId: string } | { sessionId: string },
  restore: () => Promise<T>,
  owner = botStashAccountId(),
): Promise<T> {
  if (owner !== botStashAccountId()) throw new Error(i18n.t('composer:stash.updateStorageFailed'))
  const { byId, homes } = useBotsStore.getState()
  const home = homes[botId] ?? botHost(botId)
  const before = byId[botId] ?? (await hostAt(home, 'bots.get', { botId }))
  if (owner !== botStashAccountId()) throw new Error(i18n.t('composer:stash.updateStorageFailed'))
  const chats = botChats(before)
  if (
    before.mainSessionId ||
    !chats.some((c) => c.kind === 'main' && !c.archived && !c.sessionId)
  ) {
    return restore()
  }
  const matches = (c: BotChat) =>
    'chatId' in name ? c.id === name.chatId : c.sessionId === name.sessionId
  let target = chats.find(matches)
  if (!target && botHasMoreChats(before, 'archived')) {
    const page = await hostAt(home, 'bots.chats', { botId, ...name })
    target = page.chats.find(matches)
    if (!target || owner !== botStashAccountId()) {
      throw new Error(i18n.t('composer:stash.updateStorageFailed'))
    }
  }
  if (!target?.archived || target.kind !== 'user' || !target.sessionId) return restore()
  if (!prepareBotStashRestore(botId, target.id, target.sessionId)) {
    throw new Error(i18n.t('composer:stash.updateStorageFailedHint'))
  }
  try {
    return await restore()
  } catch (error) {
    cancelBotStashRestore(botId, target.id, owner)
    throw error
  }
}

function reconcileBotPromptStash(
  previous: BotView | undefined,
  next: BotView,
  push?: BotView,
): void {
  const mainScope = botEmptyPromptStashScopeKey(next.id)
  const keepMain = reconcileBotStashRestore(next, push)
  if (!previous) return
  const plan = planBotPromptStashReconciliation(
    { ...botPromptStashSnapshot(previous), chats: botChatsBefore(previous, next) ?? [] },
    botPromptStashSnapshot(next),
  )
  for (const { fromScope, toScope } of plan.migrations) {
    if (keepMain && fromScope === mainScope) continue
    const { evicted } = migratePromptStashScope(fromScope, toScope, {
      // A restored personal chat may have been outside the previous archive page.
      allowEviction: fromScope !== mainScope || botChatOfSession(next, toScope)?.kind !== 'user',
    })
    if (evicted.length > 0) releaseStashedAttachments(evicted)
  }
  for (const scope of plan.removeScopes) {
    if (keepMain && scope === mainScope) continue
    const { removed } = removeStashedPromptsByScope(scope)
    if (removed.length > 0) releaseStashedAttachments(removed)
  }
}

function cleanupDeletedBotPromptStash(botId: string, bot?: BotView): void {
  const sessionIds = bot
    ? [bot.mainSessionId, ...botChats(bot).map((chat) => chat.sessionId)]
    : undefined
  const { removed } = removeStashedPromptsForBot(botId, sessionIds)
  if (removed.length > 0) releaseStashedAttachments(removed)
}

interface BotSendOptions {
  content?: UserContent[]
  start?: BotChatStart
  preparedId?: string
  requestId?: string
}

interface BotsStore {
  /** Every host's Bots, this computer's and those of the hosts it connects to. */
  byId: Record<string, BotView>
  /** The host each Bot lives on, null being this computer. */
  homes: Record<string, string | null>
  requestsById: Record<string, BotRequest>
  /** Where the requests not loaded yet go on, for each Bot that has some. */
  olderRequests: Record<string, BotPageCursor>
  /** How often each host's list came, by host key; each one starts what was paged in over. */
  listSeq: Record<string, number>
  channels: BotChannelView[]
  /** The channels of the other hosts Bots live on, by host id; this computer's are `channels`. */
  remoteChannels: Record<string, BotChannelView[]>
  channelGrace: BotChannelGraceMap
  targets: BotHostTarget[]
  /** The home host `targets` was fetched from, null being this computer. */
  targetsHome: string | null
  /** Fetch status and error for `targets`. */
  targetsState: BotTargetsFetchState
  /** Cached custom image avatar data URLs keyed by `${botId}:${file}`. */
  avatars: Record<string, string>
  /** First main-chat prompt currently being sent for a Bot whose main session has not opened yet. */
  pendingMain: Record<string, { content: UserContent[]; startedAt: number }>
  /** First prompt being sent into another chat whose session has not opened yet, by chat ID. */
  /** By `botEmptyStartKey`, since the first chat of every Bot has the same ID. */
  pendingChat: Record<string, { content: UserContent[]; startedAt: number }>
  /** 空对话（尚未创建 session）中用户手动切换的模型/智能体/思考强度/权限模式，按 `${botId}:${chatId}` 缓存。 */
  emptyStart: Record<string, BotEmptyComposerStart>
  /** The chat each Bot's page shows, by Bot ID; the main chat when absent. */
  chatShown: Record<string, string>
  /** Bots whose page waits for a new chat, until it comes or the user picks another one. */
  startingChat: Record<string, true>
  /** Bots paging in an older target chat before switching onto it. */
  loadingChat: Record<string, BotChatLoadState>
  /** Configured default Personal Agent Bot ID per host (`''` for this computer), or null when unset. */
  personalBotByHost: Record<string, string | null>
  /** Configured Personal Agent routing mode per host (`''` for this computer). */
  routingModeByHost: Record<string, BotRoutingMode>
  /** This computer's read, as the rest of the window waits for it. */
  loaded: boolean
  error: string | null
  /** Last load error per remote host id (cleared on list receipt or host close). */
  remoteErrors: Record<string, string>

  /** Reads the Bots of the host named, null being this computer. */
  load(hostId?: string | null): Promise<OverviewLoadResult>
  /** Reads the computers a Bot can work on, as the home host named sees them. */
  refreshTargets(home?: string | null, options?: { force?: boolean }): Promise<BotHostTarget[]>
  /** Updates cached target display names in place when the matching home host's names change. */
  syncTargetNames(home: string | null, names: ReadonlyMap<string | null, string>): void
  checkFolder(
    hostId: string | null,
    path: string,
    home?: string | null,
  ): Promise<BotCheckFolderResult>
  refreshChannels(): Promise<BotChannelView[]>
  /** Creates the Bot on the host named, null being this computer. */
  create(draft: BotDraft, hostId?: string | null): Promise<BotView>
  update(botId: string, changes: BotChanges, baseGrants?: BotGrant[]): Promise<BotView>
  remove(botId: string): Promise<void>
  /** Saves a zip of the Bot's definition, chats, memory and space; false when the user cancelled. */
  exportBot(botId: string): Promise<boolean>
  dismissIdle(botIds: readonly string[]): Promise<void>
  setPaused(botId: string, paused: boolean): Promise<BotView>
  /** Designates or clears a host's default Personal Agent Bot and optional routing mode. */
  setPersonal(params: {
    botId: string | null
    routingMode?: BotRoutingMode
    hostId?: string | null
  }): Promise<BotPersonalState>
  /** Reassigns a Bot work request or handoff to another Bot or to self work. */
  reassign(params: BotReassignParams & { homeHostId?: string | null }): Promise<BotReassignResult>
  resetMain(botId: string): Promise<BotView>
  /** Shows one of a Bot's chats on its page, which then waits for no other. */
  showChat(botId: string, chatId: string): void
  /** Has a Bot's page wait for a new chat in place of the one it shows, or ends the wait. */
  waitForChat(botId: string, waits: boolean): void
  beginLoadingChat(botId: string, sessionId: string): number
  failLoadingChat(botId: string, seq: number, error?: string): void
  clearLoadingChat(botId: string, seq?: number): void
  /** 持久化空对话的手动起始模型/权限模式覆写。 */
  setEmptyStart(chatKey: string, start: BotEmptyComposerStart): void
  /** 清理单个空对话的手动起始配置覆写。 */
  clearEmptyStart(chatKey: string): void
  /**
   * Opens a new chat (or the empty one already open) and shows it; one the Bot's page awaited,
   * only while it still does.
   */
  newChat(botId: string, options?: { awaited?: boolean; silent?: boolean }): Promise<string>
  /** Sends into a chat, the main one too; its first message can pick its agent. */
  sendChat(
    botId: string,
    chatId: string,
    text: string,
    options?: BotSendOptions,
  ): Promise<{ sessionId: string; bot: BotView }>
  archiveChat(botId: string, chatId: string): Promise<BotView>
  restoreChat(botId: string, chatId: string): Promise<BotView>
  deleteChat(botId: string, chatId: string): Promise<BotView>
  renameChat(botId: string, chatId: string, title: string): Promise<BotView>
  setDefaultChat(botId: string, chatId: string): Promise<BotView>
  setChatLevel(botId: string, chatId: string, level: BotGrantLevel): Promise<BotView>
  /** Use `sendChat`: `chatId` is the main chat's, which may no longer be it on the host. */
  sendMain(
    botId: string,
    chatId: string,
    text: string,
    options?: BotSendOptions,
  ): Promise<{ sessionId: string; bot: BotView }>
  dispatch(params: {
    botId: string
    targetHostId: string | null
    projectPath: string
    title: string
    prompt: string
    agentId?: BotView['agentId']
    model?: string | null
    worktree?: boolean
  }): Promise<BotRequest>
  retryPending(requestId: string): Promise<BotRequest>
  cancelRequest(requestId: string): Promise<BotRequest>
  moveToFront(requestId: string): Promise<BotRequest>
  /** Answers a delivery card: hold or carry on, or discard, push and open a PR, or merge. */
  deliveryAction(
    requestId: string,
    action: BotDeliveryAction,
    expected?: WorktreeInspection,
    note?: string,
  ): Promise<BotRequest>
  moveRequest(requestId: string, hostId: string | null): Promise<BotRequest>
  moveHome(botId: string, hostId: string, skipUnread?: string): Promise<void>
  keepHere(
    botId: string,
    moveId: string,
    confirmArrived: boolean,
    keepThere?: boolean,
  ): Promise<boolean>
  archiveDone(botId: string): Promise<number>
  /** Dismisses finished or approval-timed-out requests and failed handoffs from Tasks. */
  archiveRequests(
    botId: string,
    requestIds: readonly string[],
    handoffIds?: readonly string[],
  ): Promise<{ requests: BotRequest[]; handoffs: BotHandoffView[] }>
  /** 停止残余工作会话、清理未交付工作树并将任务彻底移出当前任务面板。 */
  cleanupRequests(botId: string, requestIds: readonly string[]): Promise<BotRequest[]>
  /** Restores previously dismissed requests and failed handoffs back to Tasks (Undo). */
  unarchiveRequests(
    botId: string,
    requestIds: readonly string[],
    handoffIds?: readonly string[],
  ): Promise<{ requests: BotRequest[]; handoffs: BotHandoffView[] }>
  /** Permanently deletes finished work records and their linked work sessions. */
  deleteRequests(
    botId: string,
    requestIds: readonly string[],
  ): Promise<{ deletedRequestIds: string[]; deletedSessionIds: string[] }>
  detachSession(sessionId: string): Promise<boolean>
  copyAsMySession(sessionId: string, botId?: string | null): Promise<SessionSummary>
  configureChannel(channelKey: string, config: Partial<BotChannelConfig>): Promise<BotChannelView>
  /** Lets an authorization an update raised take effect, once the user confirmed it. */
  confirmGrant(botId: string, grant: BotGrantRef): Promise<BotView>
  bindChannel(botId: string, channelKey: string, binding: BotChannelBindingPatch): Promise<BotView>
  /** Sends a group reply kept for the owner, with their own copy when given, or keeps it in Kettu. */
  answerChannelReply(
    botId: string,
    replyId: string,
    action: 'send' | 'keep',
    text?: string,
  ): Promise<BotView>
  /** Lets a group that asked into a Bot's own bot, or keeps it out. */
  answerChannelGroup(
    botId: string,
    channelKey: string,
    chatId: string,
    join: boolean,
  ): Promise<void>
  /** Takes a group off a Bot's own bot; a later mention there asks again. */
  removeChannelGroup(botId: string, channelKey: string, chatId: string): Promise<void>
  /** Tests a Bot's own connection on a channel, on the Bot's home host. */
  testChannel(channelKey: string, botId?: string): Promise<HostResult<'bots.channelTest'>>
  /** Makes a pairing code for a Bot's own connection, on the Bot's home host. */
  startPairing(channelKey: string, botId?: string): Promise<BotPairingCode>
  connectChannel(
    botId: string,
    channelKey: string,
    credentials: Record<string, string>,
  ): Promise<BotView>
  disconnectChannel(botId: string, channelKey: string): Promise<BotView>
  unbindChannelOwner(botId: string, channelKey: string, ownerId: string): Promise<void>
  /** Adds a webhook entry; its secret comes back only here. */
  createWebhook(
    botId: string,
    webhook: BotWebhookInput,
  ): Promise<{ webhookId: string; url: string; secret: string }>
  updateWebhook(
    botId: string,
    webhookId: string,
    changes: Partial<BotWebhookInput>,
  ): Promise<BotView>
  /** Makes a new secret for a webhook entry, which comes back only here. */
  rotateWebhook(botId: string, webhookId: string): Promise<{ url: string; secret: string }>
  removeWebhook(botId: string, webhookId: string): Promise<BotView>
  uploadAvatar(
    botId: string,
    mimeType: BotAvatarMimeType,
    dataBase64: string,
    crop?: { x: number; y: number; scale: number },
  ): Promise<BotView>
  applyPackAvatar(
    botId: string,
    packId: string,
    avatarId: string,
    palette?: BotAvatarPalette,
    options?: { sourceHostId?: string | null },
  ): Promise<BotView>
  ensureAvatarLoaded(botId: string, fileKey: string): Promise<void>
  handoff(params: HostParams<'bots.handoff'>): Promise<{ botSessionId: string; entryId: string }>
  listWorkspace(botId: string, path?: string): Promise<BotWorkspaceList>
  readWorkspaceFile(botId: string, path: string): Promise<BotWorkspaceFileContent>
  cleanWorkspace(botId: string, path?: string): Promise<{ removed: number }>
  revealWorkspace(botId: string, path?: string): Promise<{ ok: boolean }>
  listSpace(botId: string): Promise<BotSpaceList>
  addToSpace(botId: string, file: File): Promise<BotWorkspaceEntry>
  /** When each host last sent its Bots' state, by host id ('' for this computer). */
  syncedAt: Record<string, number>
  /** Hosts whose full `bots.list` snapshot has been received at least once ('' for this computer). */
  loadedHosts: Record<string, true>
  /** Hosts with a `bots.list` load currently in flight ('' for this computer). */
  loadingHosts: Record<string, true>
  /** Bot memories outside sessions proposed, by Bot, once read or pushed by its host. */
  memoryProposals: Record<string, BotMemoryProposal[]>
  loadMemoryProposals(botId: string): Promise<void>
  answerMemoryProposal(
    botId: string,
    proposal: BotMemoryProposal,
    decision: 'remember' | 'skip',
  ): Promise<void>
  receiveMemoryProposals(
    botId: string,
    proposals: BotMemoryProposal[],
    hostId?: string | null,
  ): void

  /** `askedAt` is what `chatsTaken` was when the list was asked for, by default just now. */
  receiveBotList(list: BotList, hostId?: string | null, askedAt?: number): void
  /** Takes a Bot from an answer, or from its host's own `bot.changed` when `pushed`. */
  receiveBot(bot: BotView, hostId?: string | null, options?: { pushed?: boolean }): void
  receiveRemoved(botId: string, hostId?: string | null): void
  receivePersonalChanged(state: BotPersonalState, hostId?: string | null): void
  receiveRequest(request: BotRequest, hostId?: string | null): void
  /** Requests of a Bot asked for by a page, whose `end` moves, or by what names them. */
  receiveOlderRequests(
    botId: string,
    requests: readonly BotRequest[],
    end?: { from: BotPageCursor; before: BotPageCursor | null },
  ): void
  receiveRequestsRemoved(botId: string, requestIds: readonly string[], hostId?: string | null): void
  receiveChannels(channels: BotChannelView[], hostId?: string | null): void
  clearUnreadLocal(botId: string): void
}

const loadingAvatars = new Set<string>()
const loadingHostCounts = new Map<string, number>()
let channelGraceTimer: ReturnType<typeof setTimeout> | null = null

function clearChannelGraceTimer(): void {
  if (channelGraceTimer !== null) {
    clearTimeout(channelGraceTimer)
    channelGraceTimer = null
  }
}

function scheduleChannelGraceExpiry(grace: BotChannelGraceMap, now: number): void {
  clearChannelGraceTimer()
  const earliest = nextBotChannelGraceExpiry(grace)
  if (earliest === null) return
  const delay = Math.max(0, earliest - now)
  channelGraceTimer = setTimeout(() => {
    channelGraceTimer = null
    const state = useBotsStore.getState()
    const currentNow = Date.now()
    const nextGrace = reconcileBotChannelGrace(state.channelGrace, state.channels, currentNow)
    scheduleChannelGraceExpiry(nextGrace, currentNow)
    if (nextGrace !== state.channelGrace) {
      useBotsStore.setState({ channelGrace: nextGrace })
    }
  }, delay)
}

function applyChannelsUpdate(
  set: (partial: (state: BotsStore) => Partial<BotsStore>) => void,
  deriveChannels: (state: BotsStore) => BotChannelView[],
  extra?: Partial<BotsStore>,
): void {
  const now = Date.now()
  let nextGrace: BotChannelGraceMap = {}
  set((state) => {
    const channels = deriveChannels(state)
    nextGrace = reconcileBotChannelGrace(state.channelGrace, channels, now)
    return {
      ...extra,
      channels,
      channelGrace: nextGrace,
    }
  })
  scheduleChannelGraceExpiry(nextGrace, now)
}

/** Whether this window connects to the host; the window's hosts store answers once it is up. */
let connectsTo: (hostId: string) => boolean = () => true

/** Tells the store which hosts this window connects to, to name where a request runs. */
export function followBotHosts(test: (hostId: string) => boolean): void {
  connectsTo = test
}

/** Takes the order a computer keeps of its Bots, undefined from one that keeps none. */
let takesOrder: (hostId: string | null, order: string[] | undefined) => void = () => {}

/** Tells the store who takes the order each list of Bots comes with. */
export function followBotOrders(take: typeof takesOrder): void {
  takesOrder = take
}

/**
 * A request as this window sees it: its home host names the computer it runs on by that host's own
 * terms, null being the home host itself, and this computer by its id.
 */
function seenFrom(home: string | null, request: BotRequest): BotRequest {
  return scopeBotRequestForWindow(home, request, resolveBotHomeHost)
}

// An action answer can overtake queued pushes. A full list starts a new baseline.
function olderRequest(known: BotRequest | undefined, incoming: BotRequest): boolean {
  return known !== undefined && known.updatedAt > incoming.updatedAt
}

function applyArchiveResult(
  home: string | null,
  res: { requests: BotRequest[]; handoffs?: BotHandoffView[] },
  set: (fn: (state: BotsStore) => Partial<BotsStore>) => void,
): { requests: BotRequest[]; handoffs: BotHandoffView[] } {
  const requests = res.requests.map((req) => scopeBotRequest(home, req))
  const handoffs = (res.handoffs ?? []).map((h) => scopeBotHandoff(home, h))
  if (requests.length > 0 || handoffs.length > 0) {
    set((state) => {
      const reqPatch = requests.length > 0 ? applyRequestBatch(state, home, requests) : {}
      const byId = applyBotHandoffBatch(state.byId, state.homes, home, handoffs)
      return byId ? { ...reqPatch, byId } : reqPatch
    })
  }
  return { requests, handoffs }
}

function applyRequestBatch(state: BotsStore, home: string | null, requests: BotRequest[]) {
  const requestsById = { ...state.requestsById }
  for (const req of requests) {
    if (!ownsBotOnHost(req.botId, home, state.homes) || olderRequest(requestsById[req.id], req))
      continue
    requestsById[req.id] = seenFrom(home, req)
  }
  return { requestsById, syncedAt: { ...state.syncedAt, [home ?? '']: Date.now() } }
}

function scopeReassignRef(
  hostId: string | null,
  ref: BotReassignRef | undefined,
): BotReassignRef | undefined {
  if (!ref) return undefined
  const scopedBotId = botKey(hostId, ref.botId)
  return scopedBotId === ref.botId ? ref : { ...ref, botId: scopedBotId }
}

/** Points work one computer sent another at its sender's Bot, once more is known of the sender. */
export function relinkSentWork(): void {
  const sessions = useSessionsStore.getState()
  sessions.upsertMany(relinkBotWork(Object.values(sessions.byId)), { hydrated: true })
}

/** Ensures a `BotView` and its same-host Bot ID references carry `hostId`'s renderer scope. */
function scopeBotView(hostId: string | null, bot: BotView): BotView {
  const scopedId = botKey(hostId, bot.id)
  let nextCollab = bot.collab
  if (bot.collab && Array.isArray(bot.collab.exceptions)) {
    const mapped = bot.collab.exceptions.map((id) => botKey(hostId, id))
    if (mapped.some((id, i) => id !== bot.collab!.exceptions![i])) {
      nextCollab = { ...bot.collab, exceptions: mapped }
    }
  }
  let nextHandoffs = bot.handoffs
  if (Array.isArray(bot.handoffs)) {
    const mapped = bot.handoffs.map((h) => scopeBotHandoff(hostId, h))
    if (mapped.some((h, i) => h !== bot.handoffs![i])) nextHandoffs = mapped
  }
  if (scopedId === bot.id && nextCollab === bot.collab && nextHandoffs === bot.handoffs) {
    return bot
  }
  return {
    ...bot,
    id: scopedId,
    ...(nextCollab !== undefined ? { collab: nextCollab } : {}),
    ...(nextHandoffs !== undefined ? { handoffs: nextHandoffs } : {}),
  }
}

/** Ensures a `BotRequest`'s `botId`, `handoffChain`, and reassignment pointers carry `hostId`'s renderer scope. */
function scopeBotRequest(hostId: string | null, request: BotRequest): BotRequest {
  const scopedBotId = botKey(hostId, request.botId)
  let nextChain = request.handoffChain
  if (Array.isArray(request.handoffChain)) {
    const mapped = request.handoffChain.map((id) => botKey(hostId, id))
    if (mapped.some((id, i) => id !== request.handoffChain![i])) {
      nextChain = mapped
    }
  }
  const reassignedTo = scopeReassignRef(hostId, request.reassignedTo)
  const reassignedFrom = scopeReassignRef(hostId, request.reassignedFrom)
  if (
    scopedBotId === request.botId &&
    nextChain === request.handoffChain &&
    reassignedTo === request.reassignedTo &&
    reassignedFrom === request.reassignedFrom
  ) {
    return request
  }
  return {
    ...request,
    botId: scopedBotId,
    ...(nextChain !== undefined ? { handoffChain: nextChain } : {}),
    ...(reassignedTo ? { reassignedTo } : {}),
    ...(reassignedFrom ? { reassignedFrom } : {}),
  }
}

/** Ensures channel `defaultBotId` and connection `botId`s carry `hostId`'s renderer scope. */
function scopeBotChannels(
  hostId: string | null,
  channels: readonly BotChannelView[],
): BotChannelView[] {
  let changed = false
  const mapped = channels.map((channel) => {
    const defaultBotId = channel.config.defaultBotId
    const nextDefault =
      typeof defaultBotId === 'string' && defaultBotId.length > 0
        ? botKey(hostId, defaultBotId)
        : defaultBotId
    let connsChanged = false
    const nextConns = channel.connections?.map((conn) => {
      const nextBotId = botKey(hostId, conn.botId)
      if (nextBotId === conn.botId) return conn
      connsChanged = true
      return { ...conn, botId: nextBotId }
    })
    if (nextDefault === defaultBotId && !connsChanged) return channel
    changed = true
    return {
      ...channel,
      config:
        nextDefault === defaultBotId
          ? channel.config
          : { ...channel.config, defaultBotId: nextDefault },
      ...(nextConns !== undefined ? { connections: nextConns } : {}),
    }
  })
  return changed ? mapped : [...channels]
}

/** Whether `scopedBotId` is owned by `hostId` (local or learned/indexed on that remote host). */
function ownsBotOnHost(
  scopedBotId: string,
  hostId: string | null,
  homes: Readonly<Record<string, string | null>>,
): boolean {
  if (hostId === null) {
    return hostOfBotKey(scopedBotId) === null && botHost(scopedBotId) === null
  }
  return hasBotOnHost(scopedBotId, hostId) || homes[scopedBotId] === hostId
}

/** Resolves a Bot's home host from `homes` first so known local Bots never fall through. */
function botHomeHost(homes: Readonly<Record<string, string | null>>, botId: string): string | null {
  return botId in homes ? (homes[botId] ?? null) : botHost(botId)
}

/** Resolves a work request's home host from store state, falling back to `botRequestHost`. */
function requestHomeHost(
  state: Pick<BotsStore, 'requestsById' | 'homes'>,
  requestId: string,
): string | null {
  const existing = state.requestsById[requestId]
  if (existing) return botHomeHost(state.homes, existing.botId)
  return botRequestHost(requestId)
}

const FALLBACK_BOT_AVATAR: BotAvatar = { kind: 'preset', preset: 'fox', palette: 'fox' }

function isBotStatus(value: unknown): value is BotStatus {
  return value === 'needs_you' || value === 'running' || value === 'paused' || value === 'idle'
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function resolveAvatar(raw: unknown): BotAvatar {
  const normalized = normalizeBotAvatar(raw)
  if (normalized) return normalized
  if (typeof raw === 'object' && raw !== null) {
    const palette = (raw as Record<string, unknown>).palette
    if (isBotAvatarPalette(palette)) return { kind: 'preset', preset: 'fox', palette }
  }
  return FALLBACK_BOT_AVATAR
}

function resolveLegacyGrants(raw: BotView): BotGrant[] {
  const fallbackLevel: BotGrantLevel =
    raw.ownerPermissionMode === 'full-access'
      ? 'full'
      : isPermissionScope(raw.scope)
        ? grantLevelOfScope(raw.scope.level)
        : 'read'
  const hosts = effectiveAuthorizedHosts({
    authorizedHosts: Array.isArray(raw.authorizedHosts) ? raw.authorizedHosts : undefined,
    targetMode: raw.targetMode,
    targets: Array.isArray(raw.targets) ? raw.targets : undefined,
  })
  return grantsFromAuthorizedHosts(hosts, fallbackLevel)
}

/** Only a successful list from this Bot's own computer can establish its absence. */
export function botMissing(state: Pick<BotsStore, 'byId' | 'loadedHosts'>, botId: string): boolean {
  return !state.byId[botId] && state.loadedHosts[hostOfBotKey(botId) ?? ''] === true
}

export { resolveShownBotChatSession, type BotChatLoadState }

/** The session of the chat a Bot's page shows: the picked one while open, else the first open chat. */
export function shownBotChatSession(botId: string | null): string | null {
  if (botId === null) return null
  const state = useBotsStore.getState()
  if (state.loadingChat?.[botId]) return null
  return resolveShownBotChatSession(state.byId[botId], state.chatShown, state.startingChat)
}

/**
 * Whether a Bot's page shows that a new chat is on its way in place of the chat it showed. A blank
 * chat stays in view, since the Bot's computer gives that one again.
 */
export function waitsForNewChat(
  state: Pick<BotsStore, 'byId' | 'chatShown' | 'pendingChat' | 'startingChat'>,
  botId: string,
): boolean {
  const bot = state.byId[botId]
  if (!bot || !(botId in state.startingChat)) return false
  const open = botChats(bot).filter((chat) => !chat.archived)
  const shown = open.find((chat) => chat.id === state.chatShown[botId]) ?? open[0]
  const blank = shown?.kind === 'user' && shown.sessionId === null
  return !blank || shown.id in state.pendingChat
}

/** Stable signature of Bot IDs whose project work sessions default to shown in the project sidebar. */
export function shownProjectBotIdsKey(
  byId: Readonly<Record<string, Pick<BotView, 'showWorkInProjects'>>>,
): string {
  let ids: string[] | null = null
  for (const id in byId) {
    if (!Object.hasOwn(byId, id)) continue
    if (byId[id]?.showWorkInProjects === true) {
      ids ??= []
      ids.push(id)
    }
  }
  if (!ids) return ''
  ids.sort()
  return ids.join('\0')
}

/** Parses `shownProjectBotIdsKey` back into a set, returning undefined when no Bot defaults to shown. */
export function parseShownProjectBotIds(key: string): ReadonlySet<string> | undefined {
  return key ? new Set(key.split('\0')) : undefined
}

/** Non-reactive helper for stores/callbacks: true only for `bot_private` Bot work sessions. */
export function isSummaryBotWorkReadOnly(
  summary: Pick<SessionSummary, 'origin' | 'bot'> | null | undefined,
  botsById: Readonly<Record<string, Pick<BotView, 'showWorkInProjects'>>> = useBotsStore.getState()
    .byId,
): boolean {
  if (!summary || summary.origin !== 'bot_work') return false
  const botId = summary.bot?.botId
  return isBotWorkReadOnly(summary, botId ? botsById[botId] : undefined)
}

/** Reactive effective visibility (`bot_private` | `project`) for a Bot work session, else null. */
export function useBotWorkVisibility(
  summary: Pick<SessionSummary, 'origin' | 'bot'> | null | undefined,
): BotWorkVisibility | null {
  const botId = summary?.origin === 'bot_work' ? (summary.bot?.botId ?? null) : null
  const showWorkInProjects = useBotsStore((s) =>
    botId ? s.byId[botId]?.showWorkInProjects : undefined,
  )
  if (!summary || summary.origin !== 'bot_work') return null
  return botWorkVisibility(
    summary,
    showWorkInProjects === undefined ? undefined : { showWorkInProjects },
  )
}

/** Reactive read-only check: `bot_private` Bot work sessions are watch-only; `project` ones are collaborative. */
export function useBotWorkReadOnly(
  summary: Pick<SessionSummary, 'origin' | 'bot'> | null | undefined,
): boolean {
  return useBotWorkVisibility(summary) === 'bot_private'
}

/** Reactive read-only check by sessionId for surface panes and terminal/browser controls. */
export function useSessionBotWorkReadOnly(sessionId: string | null | undefined): boolean {
  const summary = useSessionsStore((s) => (sessionId ? s.byId[sessionId] : undefined))
  return useBotWorkReadOnly(summary)
}

export function normalizeBotView(raw: BotView): BotView {
  const avatarNormalized = normalizeBotAvatar(raw.avatar)
  const avatarChanged =
    avatarNormalized === null ||
    (raw.avatar?.kind === 'preset' &&
      avatarNormalized.kind === 'preset' &&
      avatarNormalized.preset !== raw.avatar.preset)
  const needsGrants = !Array.isArray(raw.grants)
  const needsLimits = !isBotLimits(raw.limits)
  const needsDescription = typeof raw.description !== 'string'
  const needsRole = typeof raw.roleMarkdown !== 'string'
  const needsName = typeof raw.name !== 'string'
  const needsHandle = typeof raw.handle !== 'string'
  const needsMain =
    raw.mainSessionId !== null &&
    (typeof raw.mainSessionId !== 'string' || raw.mainSessionId.length === 0)
  const needsHosts = !Array.isArray(raw.authorizedHosts)
  const needsTargets = !Array.isArray(raw.targets)
  const needsScope = !isPermissionScope(raw.scope)
  const needsStatus = !isBotStatus(raw.status)
  const needsCounts =
    typeof raw.paused !== 'boolean' ||
    typeof raw.unread !== 'boolean' ||
    !Number.isFinite(raw.activeCount) ||
    !Number.isFinite(raw.needsYouCount) ||
    !Number.isFinite(raw.pendingHostCount) ||
    !Number.isFinite(raw.todayCount) ||
    !Number.isFinite(raw.memoryCount) ||
    !Number.isFinite(raw.createdAt) ||
    !Number.isFinite(raw.updatedAt) ||
    (raw.lastActivityAt !== null && !Number.isFinite(raw.lastActivityAt))

  if (
    !avatarChanged &&
    !needsGrants &&
    !needsLimits &&
    !needsDescription &&
    !needsRole &&
    !needsName &&
    !needsHandle &&
    !needsMain &&
    !needsHosts &&
    !needsTargets &&
    !needsScope &&
    !needsStatus &&
    !needsCounts
  ) {
    return raw
  }

  const grants = needsGrants ? resolveLegacyGrants(raw) : raw.grants
  const paused = raw.paused === true
  return {
    ...raw,
    name: needsName ? '' : raw.name,
    handle: needsHandle ? 'bot' : raw.handle,
    description: needsDescription ? '' : raw.description,
    roleMarkdown: needsRole ? '' : raw.roleMarkdown,
    avatar: avatarChanged ? resolveAvatar(raw.avatar) : raw.avatar,
    grants,
    authorizedHosts: needsHosts ? authorizedHostsFromGrants(grants) : raw.authorizedHosts,
    targets: needsTargets ? [] : raw.targets,
    scope: needsScope ? { level: 'read', web: true } : raw.scope,
    limits: needsLimits ? normalizeBotLimits(raw.limits) : raw.limits,
    paused,
    unread: raw.unread === true,
    status: needsStatus ? (paused ? 'paused' : 'idle') : raw.status,
    mainSessionId: needsMain ? null : raw.mainSessionId,
    activeCount: finiteNumber(raw.activeCount, 0),
    needsYouCount: finiteNumber(raw.needsYouCount, 0),
    pendingHostCount: finiteNumber(raw.pendingHostCount, 0),
    todayCount: finiteNumber(raw.todayCount, 0),
    memoryCount: finiteNumber(raw.memoryCount, 0),
    createdAt: finiteNumber(raw.createdAt, 0),
    updatedAt: finiteNumber(raw.updatedAt, 0),
    lastActivityAt:
      typeof raw.lastActivityAt === 'number' && Number.isFinite(raw.lastActivityAt)
        ? raw.lastActivityAt
        : null,
  }
}

// A state of a Bot may be older than the chats already shown: a short answer overtakes the
// `bot.changed` events queued before it, and a list is read a while before it comes. Such a state
// gives everything but its chats. Its host's clock tells which is newer, unless the order does: a
// host sends its events in order and that of a change before its answer, so once that event is here
// later ones are newer whatever their times, as with a clock set back. A list requested after the
// answer can also overtake queued events, so it cannot tell us that they have caught up.

/** Where the shown chats of a Bot come from. */
interface ChatsSource {
  /** The state of the Bot they were taken from. */
  bot: BotView
  /** `chatsTaken` once they were, so a list can tell whether that was after it was asked for. */
  seq: number
  /** From an answer whose own `bot.changed` is still to come, so others may come that are older. */
  ahead: boolean
}

const chatsSources = new Map<string, ChatsSource>()
let chatsTaken = 0

function takeChats(bot: BotView, ahead: boolean): BotView {
  chatsSources.set(bot.id, { bot, seq: ++chatsTaken, ahead })
  return bot
}

/** When a Bot or one of its chats last changed, by its host's clock. */
function changedAt(bot: BotView): number {
  let at = bot.updatedAt
  for (const chat of bot.chats ?? []) at = Math.max(at, finiteNumber(chat.updatedAt, 0))
  return at
}

function sameChats(a: BotView, b: BotView): boolean {
  return (
    changedAt(a) === changedAt(b) &&
    a.mainSessionId === b.mainSessionId &&
    (a.defaultChatId ?? null) === (b.defaultChatId ?? null) &&
    sameBotValue(a.chats ?? [], b.chats ?? [])
  )
}

/** Whether the chats of `bot` are from before those of `shown`. */
function hasOlderChats(bot: BotView, shown: BotView): boolean {
  // Two changes can share a millisecond, so other chats at the same time are not newer.
  return changedAt(bot) <= changedAt(shown) && !sameChats(bot, shown)
}

function withChatsOf(bot: BotView, shown: BotView): BotView {
  const { chats, mainSessionId, defaultChatId, chatPage } = shown
  return { ...bot, chats, mainSessionId, defaultChatId, ...(chatPage ? { chatPage } : {}) }
}

function answeredBot(bot: BotView): BotView {
  const shown = chatsSources.get(bot.id)
  // Answers can overtake each other too.
  if (shown?.ahead && changedAt(bot) < changedAt(shown.bot)) return withChatsOf(bot, shown.bot)
  return takeChats(bot, !shown || shown.ahead || !sameChats(bot, shown.bot))
}

function pushedBot(bot: BotView): BotView {
  const shown = chatsSources.get(bot.id)
  if (shown?.ahead && hasOlderChats(bot, shown.bot)) return withChatsOf(bot, shown.bot)
  return takeChats(bot, false)
}

function listedBot(bot: BotView, askedAt: number): BotView {
  const shown = chatsSources.get(bot.id)
  if (!shown || shown.seq <= askedAt) return takeChats(bot, shown?.ahead ?? false)
  if (hasOlderChats(bot, shown.bot)) return withChatsOf(bot, shown.bot)
  return takeChats(bot, shown.ahead)
}

export const useBotsStore = create<BotsStore>()((set, get) => ({
  byId: {},
  homes: {},
  requestsById: {},
  olderRequests: {},
  listSeq: {},
  syncedAt: {},
  loadedHosts: {},
  loadingHosts: {},
  memoryProposals: {},
  channels: [],
  remoteChannels: {},
  channelGrace: {},
  targets: NO_BOT_TARGETS,
  targetsHome: null,
  targetsState: INITIAL_BOT_TARGETS_STATE,
  avatars: {},
  pendingMain: {},
  pendingChat: {},
  emptyStart: {},
  chatShown: {},
  startingChat: {},
  loadingChat: {},
  personalBotByHost: {},
  routingModeByHost: {},
  loaded: false,
  error: null,
  remoteErrors: {},

  async load(hostId = null) {
    const hostKey = hostId ?? ''
    const nextCount = (loadingHostCounts.get(hostKey) ?? 0) + 1
    loadingHostCounts.set(hostKey, nextCount)
    if (nextCount === 1) {
      set((state) =>
        hostKey in state.loadingHosts
          ? state
          : { loadingHosts: { ...state.loadingHosts, [hostKey]: true } },
      )
    }
    try {
      const askedAt = chatsTaken
      const list = await hostAt(hostId, 'bots.list', undefined)
      get().receiveBotList(list, hostId, askedAt)
      takesOrder(hostId, list.order)
      // The list never waits for its groups: the remembered ones show until these come.
      void loadBotGroups(hostId)
      return { ok: true }
    } catch (error) {
      const message = errorMessage(error)
      if (hostId === null) {
        set({ error: message, loaded: true })
      } else {
        set((state) => ({
          remoteErrors: { ...state.remoteErrors, [hostId]: message },
        }))
      }
      return { ok: false, error: message }
    } finally {
      const remaining = (loadingHostCounts.get(hostKey) ?? 1) - 1
      if (remaining <= 0) {
        loadingHostCounts.delete(hostKey)
        set((state) => {
          if (!(hostKey in state.loadingHosts)) return state
          const loadingHosts = { ...state.loadingHosts }
          delete loadingHosts[hostKey]
          return { loadingHosts }
        })
      } else {
        loadingHostCounts.set(hostKey, remaining)
      }
    }
  },

  receiveBotList(list, hostId = null, askedAt = chatsTaken) {
    const rawBots = Array.isArray(list?.bots) ? list.bots : []
    const rawRequests = Array.isArray(list?.requests) ? list.requests : []
    const { byId: prevById, chatShown: prevShown } = get()
    const bots: BotView[] = []
    for (const raw of rawBots) {
      const embedded = hostOfBotKey(raw.id)
      if (embedded !== null && embedded !== hostId) continue
      const scoped = scopeBotView(hostId, raw)
      if (!learnBotHost(scoped.id, hostId)) continue
      const bot = listedBot(normalizeBotView(scoped), askedAt)
      bots.push(keepShownBotChat(prevById[bot.id], bot, prevShown[bot.id]))
    }
    const ids = new Set(bots.map((bot) => bot.id))
    const requests = rawRequests
      .filter((req) => {
        const embedded = hostOfBotKey(req.botId)
        return embedded === null || embedded === hostId
      })
      .map((req) => scopeBotRequest(hostId, req))
      .filter((req) => ids.has(req.botId))
      .map((req) => seenFrom(hostId, req))
    for (const req of requests) learnBotRequestHost(req.id, hostId)
    const droppedIds: string[] = []
    set((state) => {
      const byId: Record<string, BotView> = {}
      const homes: Record<string, string | null> = {}
      for (const [id, bot] of Object.entries(state.byId)) {
        if ((state.homes[id] ?? null) === hostId) {
          if (!ids.has(id)) droppedIds.push(id)
          continue
        }
        byId[id] = bot
        homes[id] = state.homes[id] ?? null
      }
      for (const bot of bots) {
        byId[bot.id] = bot
        homes[bot.id] = hostId
      }
      const requestsById: Record<string, BotRequest> = {}
      for (const [id, req] of Object.entries(state.requestsById)) {
        if ((state.homes[req.botId] ?? null) !== hostId) requestsById[id] = req
      }
      for (const req of requests) requestsById[req.id] = req
      const olderRequests: Record<string, BotPageCursor> = {}
      for (const [id, cursor] of Object.entries(state.olderRequests)) {
        if ((state.homes[id] ?? null) !== hostId) olderRequests[id] = cursor
      }
      for (const [id, cursor] of Object.entries(list?.olderRequests ?? {})) {
        if (ids.has(botKey(hostId, id))) olderRequests[botKey(hostId, id)] = cursor
      }
      let emptyStart = state.emptyStart
      let emptyStartChanged = false
      for (const id of droppedIds) {
        const dropped = dropBotEmptyStarts(emptyStart, id)
        if (dropped.changed) {
          emptyStart = dropped.emptyStart
          emptyStartChanged = true
        }
      }
      for (const bot of bots) {
        const pruned = pruneBotEmptyStarts(emptyStart, bot)
        if (pruned.changed) {
          emptyStart = pruned.emptyStart
          emptyStartChanged = true
        }
      }
      let chatShown = dropBotKeys(state.chatShown, droppedIds)
      let chatShownChanged = chatShown !== state.chatShown
      const loadingChat = dropBotKeys(state.loadingChat, droppedIds)
      for (const bot of bots) {
        const prevShownId = chatShown[bot.id]
        if (prevShownId === undefined) continue
        const fallbackId = shownBotChatAfter(bot, prevShownId)
        if (fallbackId !== prevShownId) {
          if (!chatShownChanged) {
            chatShown = { ...chatShown }
            chatShownChanged = true
          }
          if (fallbackId !== undefined) chatShown[bot.id] = fallbackId
          else delete chatShown[bot.id]
        }
      }
      const hostKey = hostId ?? ''
      const hasPersonalFields =
        typeof list === 'object' &&
        list !== null &&
        ('personalBotId' in list || 'routingMode' in list)
      const rawPersonal = hasPersonalFields ? list.personalBotId : undefined
      const scopedPersonal =
        typeof rawPersonal === 'string' && rawPersonal.length > 0
          ? botKey(hostId, rawPersonal)
          : null
      const personalBotId = scopedPersonal && ids.has(scopedPersonal) ? scopedPersonal : null
      const routingMode: BotRoutingMode = list?.routingMode === 'confirm' ? 'confirm' : 'auto'
      const personalBotByHost = {
        ...state.personalBotByHost,
        [hostKey]: hasPersonalFields ? personalBotId : null,
      }
      const routingModeByHost = {
        ...state.routingModeByHost,
        [hostKey]: routingMode,
      }
      const syncedAt = { ...state.syncedAt, [hostKey]: Date.now() }
      const listSeq = { ...state.listSeq, [hostKey]: (state.listSeq[hostKey] ?? 0) + 1 }
      const loadedHosts =
        hostKey in state.loadedHosts
          ? state.loadedHosts
          : { ...state.loadedHosts, [hostKey]: true as const }
      if (hostId === null) {
        return {
          byId,
          homes,
          requestsById,
          olderRequests,
          listSeq,
          syncedAt,
          ...(loadedHosts !== state.loadedHosts ? { loadedHosts } : {}),
          personalBotByHost,
          routingModeByHost,
          ...(emptyStartChanged ? { emptyStart } : {}),
          ...(chatShownChanged ? { chatShown } : {}),
          ...(loadingChat !== state.loadingChat ? { loadingChat } : {}),
          loaded: true,
          error: null,
        }
      }
      const hasRemoteError = hostId in state.remoteErrors
      const remoteErrors = hasRemoteError ? { ...state.remoteErrors } : state.remoteErrors
      if (hasRemoteError) delete remoteErrors[hostId]
      return {
        byId,
        homes,
        requestsById,
        olderRequests,
        listSeq,
        syncedAt,
        ...(loadedHosts !== state.loadedHosts ? { loadedHosts } : {}),
        personalBotByHost,
        routingModeByHost,
        ...(hasRemoteError ? { remoteErrors } : {}),
        ...(emptyStartChanged ? { emptyStart } : {}),
        ...(chatShownChanged ? { chatShown } : {}),
        ...(loadingChat !== state.loadingChat ? { loadingChat } : {}),
      }
    })
    for (const id of droppedIds) {
      chatsSources.delete(id)
      forgetBotHost(id, hostId)
      cleanupDeletedBotPromptStash(id, prevById[id])
    }
    for (const bot of bots) {
      reconcileBotPromptStash(prevById[bot.id], bot)
    }
    forgetBotChatLists((id) => hostOfBotKey(id) === hostId && !ids.has(id))
    const channels = Array.isArray(list?.channels) ? list.channels : []
    const nextChannels = scopeBotChannels(hostId, channels)
    if (hostId === null) applyChannelsUpdate(set, () => nextChannels)
    else set((state) => ({ remoteChannels: { ...state.remoteChannels, [hostId]: nextChannels } }))
    if (hostId !== null) relinkSentWork()
  },

  refreshTargets(home = null, options) {
    return refreshBotTargets(set, get, home, options)
  },

  syncTargetNames(home, names) {
    set((state) => syncBotTargetNames(state, home, names) ?? state)
  },

  async checkFolder(hostId, path, home = null) {
    return hostAt(home, 'bots.checkFolder', { hostId, path })
  },

  async refreshChannels() {
    try {
      const channels = await host('bots.channelsList', undefined)
      applyChannelsUpdate(set, () => channels)
      return channels
    } catch {
      return get().channels
    }
  },

  async create(draft, hostId = null) {
    const bot = scopeBotView(hostId, await hostAt(hostId, 'bots.create', draft))
    get().receiveBot(bot, hostId)
    return bot
  },

  async update(botId, changes, baseGrants) {
    const home = get().homes[botId] ?? botHost(botId)
    const params = baseGrants ? { botId, changes, baseGrants } : { botId, changes }
    const bot = scopeBotView(home, await hostAt(home, 'bots.update', params))
    get().receiveBot(bot, home)
    return bot
  },

  async remove(botId) {
    const home = get().homes[botId] ?? botHost(botId)
    // The work sessions it opened in projects stay there as the user's own.
    await hostAt(home, 'bots.delete', { botId, keepSessions: true })
    get().receiveRemoved(botId, home)
  },

  async exportBot(botId) {
    const home = get().homes[botId] ?? botHost(botId)
    const { fileName, bytes } = await hostAt(home, 'bots.export', { botId })
    const saved = await window.kettu.dialogs.exportBot(fileName, bytes)
    return saved !== false
  },

  async dismissIdle(botIds) {
    if (botIds.length === 0) return
    const now = Date.now()
    const { homes } = get()
    const byHost = new Map<string | null, string[]>()
    for (const botId of botIds) {
      const home = homes[botId] ?? botHost(botId)
      const list = byHost.get(home)
      if (list) list.push(botId)
      else byHost.set(home, [botId])
    }
    set((state) => {
      const byId = { ...state.byId }
      for (const botId of botIds) {
        const existing = byId[botId]
        if (existing) byId[botId] = { ...existing, idleDismissedAt: now }
      }
      return { byId }
    })
    await Promise.all(
      [...byHost.entries()].map(([home, ids]) =>
        hostAt(home, 'bots.dismissIdle', { botIds: ids }).catch(() => undefined),
      ),
    )
  },

  async setPaused(botId, paused) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.setPaused', { botId, paused }))
    get().receiveBot(bot, home)
    return bot
  },

  async setPersonal(params) {
    const home =
      params.hostId !== undefined
        ? params.hostId
        : params.botId !== null
          ? (get().homes[params.botId] ?? botHost(params.botId))
          : null
    const res = await hostAt(home, 'bots.setPersonal', {
      botId: params.botId,
      ...(params.routingMode !== undefined ? { routingMode: params.routingMode } : {}),
    })
    get().receivePersonalChanged(res, home)
    return res
  },

  async reassign(params) {
    const { homeHostId, ...payload } = params
    const state = get()
    let home: string | null = homeHostId ?? null
    if (homeHostId === undefined) {
      if (payload.requestId) {
        const req = state.requestsById[payload.requestId]
        home = req ? (state.homes[req.botId] ?? botHost(req.botId)) : null
      } else if (payload.handoffId) {
        const owner = Object.values(state.byId).find((bot) =>
          bot.handoffs?.some((item) => item.id === payload.handoffId),
        )
        home = owner ? (state.homes[owner.id] ?? botHost(owner.id)) : null
      }
    }
    const res = await hostAt(home, 'bots.reassign', payload)
    if (res.request) get().receiveRequest(res.request, home)
    await get()
      .load(home)
      .catch(() => {})
    return res
  },

  async resetMain(botId) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.resetMain', { botId }))
    const mainChat = botChats(bot)[0]
    if (mainChat) get().clearEmptyStart(botEmptyStartKey(botId, mainChat.id))
    get().receiveBot(bot, home)
    return bot
  },

  showChat(botId, chatId) {
    set((state) => {
      const sameShown = state.chatShown[botId] === chatId
      const loadingChat = clearBotChatLoad(state.loadingChat, botId)
      const startingChat = dropBotKeys(state.startingChat, [botId])
      if (sameShown && loadingChat === state.loadingChat && startingChat === state.startingChat)
        return state
      return {
        ...(sameShown ? {} : { chatShown: { ...state.chatShown, [botId]: chatId } }),
        ...(loadingChat !== state.loadingChat ? { loadingChat } : {}),
        ...(startingChat !== state.startingChat ? { startingChat } : {}),
      }
    })
  },

  waitForChat(botId, waits) {
    set((state) => {
      const loadingChat = waits ? clearBotChatLoad(state.loadingChat, botId) : state.loadingChat
      if (botId in state.startingChat === waits && loadingChat === state.loadingChat) return state
      const startingChat = waits
        ? { ...state.startingChat, [botId]: true as const }
        : dropBotKeys(state.startingChat, [botId])
      return { startingChat, ...(loadingChat !== state.loadingChat ? { loadingChat } : {}) }
    })
  },

  beginLoadingChat(botId, sessionId) {
    const seq = nextBotChatLoadSeq()
    set((state) => {
      const startingChat = dropBotKeys(state.startingChat, [botId])
      return {
        loadingChat: { ...state.loadingChat, [botId]: { sessionId, status: 'loading', seq } },
        ...(startingChat !== state.startingChat ? { startingChat } : {}),
      }
    })
    return seq
  },

  failLoadingChat(botId, seq, error) {
    set((state) => {
      const loadingChat = failBotChatLoad(state.loadingChat, botId, seq, error)
      return loadingChat === state.loadingChat ? state : { loadingChat }
    })
  },

  clearLoadingChat(botId, seq) {
    set((state) => {
      const loadingChat = clearBotChatLoad(state.loadingChat, botId, seq)
      return loadingChat === state.loadingChat ? state : { loadingChat }
    })
  },

  setEmptyStart(chatKey, start) {
    set((state) => {
      const prev = state.emptyStart[chatKey]
      if (
        prev &&
        prev.agentId === start.agentId &&
        prev.model === start.model &&
        prev.effort === start.effort &&
        prev.serviceTier === start.serviceTier &&
        prev.mode === start.mode
      ) {
        return state
      }
      return { emptyStart: { ...state.emptyStart, [chatKey]: start } }
    })
  },

  clearEmptyStart(chatKey) {
    set((state) => {
      if (!(chatKey in state.emptyStart)) return state
      const emptyStart = { ...state.emptyStart }
      delete emptyStart[chatKey]
      return { emptyStart }
    })
  },

  async newChat(botId, { awaited = false, silent = false } = {}) {
    const home = get().homes[botId] ?? botHost(botId)
    const res = await hostAt(home, 'bots.newChat', { botId })
    const bot = scopeBotView(home, res.bot)
    get().receiveBot(bot, home)
    if (!silent && (!awaited || botId in get().startingChat)) get().showChat(botId, res.chatId)
    return res.chatId
  },

  async sendChat(botId, chatId, text, options) {
    const bot = get().byId[botId]
    const home = get().homes[botId] ?? botHost(botId)
    const chat = bot ? botChats(bot).find((item) => item.id === chatId) : undefined
    if (bot && chat?.kind === 'main' && isBotDefaultChat(bot, chat)) {
      return get().sendMain(botId, chatId, text, options)
    }
    const pendingKey = botEmptyStartKey(botId, chatId)
    const startingFirst = !chat?.sessionId
    if (startingFirst) {
      const content: UserContent[] =
        options?.content && options.content.length > 0
          ? options.content
          : text.trim()
            ? [{ type: 'text', text }]
            : []
      if (content.length > 0) {
        set((state) => ({
          pendingChat: { ...state.pendingChat, [pendingKey]: { content, startedAt: Date.now() } },
        }))
      }
    }
    try {
      if (options?.start?.serviceTier !== undefined) options = await botStartForHost(home, options)
      const res = await hostAt(home, 'bots.sendChat', {
        botId,
        chatId,
        text,
        ...(options?.content ? { content: options.content } : {}),
        ...(options?.start ? { start: options.start } : {}),
        ...(options?.preparedId ? { preparedId: options.preparedId } : {}),
        ...(options?.requestId ? { requestId: options.requestId } : {}),
      })
      const scopedBot = scopeBotView(home, res.bot)
      get().receiveBot(scopedBot, home)
      return { ...res, bot: scopedBot }
    } finally {
      if (pendingKey in get().pendingChat) {
        set((state) => {
          const pendingChat = { ...state.pendingChat }
          delete pendingChat[pendingKey]
          return { pendingChat }
        })
      }
    }
  },

  async archiveChat(botId, chatId) {
    const prevBot = get().byId[botId]
    const prevChat = prevBot ? botChats(prevBot).find((item) => item.id === chatId) : undefined
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.archiveChat', { botId, chatId }))
    get().receiveBot(bot, home)
    const nextChats = botChats(bot)
    if (prevChat && prevChat.sessionId === null && !nextChats.some((item) => item.id === chatId)) {
      const hasOpenEmptyMain = nextChats.some(
        (item) => !item.archived && item.kind === 'main' && item.sessionId === null,
      )
      if (prevChat.kind !== 'main' || !hasOpenEmptyMain) {
        const { removed } = removeStashedPromptsByScope(
          botEmptyPromptStashScopeKey(botId, prevChat),
        )
        if (removed.length > 0) releaseStashedAttachments(removed)
      }
    }
    if (get().chatShown[botId] === chatId) {
      const open = nextChats.filter((item) => !item.archived)
      get().showChat(botId, (open[0] ?? nextChats[0])!.id)
    }
    return bot
  },

  async restoreChat(botId, chatId) {
    const home = get().homes[botId] ?? botHost(botId)
    const owner = botStashAccountId()
    return withBotStashRestore(botId, { chatId }, async () => {
      const bot = scopeBotView(home, await hostAt(home, 'bots.restoreChat', { botId, chatId }))
      if (owner !== botStashAccountId()) return bot
      get().receiveBot(bot, home)
      get().showChat(botId, chatId)
      return bot
    })
  },

  async deleteChat(botId, chatId) {
    const prevBot = get().byId[botId]
    const prevChat = prevBot ? botChats(prevBot).find((item) => item.id === chatId) : undefined
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.deleteChat', { botId, chatId }))
    get().receiveBot(bot, home)
    const nextChats = botChats(bot)
    if (prevChat && !nextChats.some((item) => item.id === chatId)) {
      if (prevChat.sessionId !== null) {
        const stillReferenced =
          bot.mainSessionId === prevChat.sessionId ||
          nextChats.some((item) => item.sessionId === prevChat.sessionId)
        if (!stillReferenced) {
          const { removed } = removeStashedPromptsByScope(prevChat.sessionId)
          if (removed.length > 0) releaseStashedAttachments(removed)
        }
      } else {
        const hasOpenEmptyMain = nextChats.some(
          (item) => !item.archived && item.kind === 'main' && item.sessionId === null,
        )
        if (prevChat.kind !== 'main' || !hasOpenEmptyMain) {
          const { removed } = removeStashedPromptsByScope(
            botEmptyPromptStashScopeKey(botId, prevChat),
          )
          if (removed.length > 0) releaseStashedAttachments(removed)
        }
      }
    }
    if (get().chatShown[botId] === chatId) {
      const open = nextChats.filter((item) => !item.archived)
      get().showChat(botId, (open[0] ?? nextChats[0])!.id)
    }
    return bot
  },

  async renameChat(botId, chatId, title) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.renameChat', { botId, chatId, title }))
    get().receiveBot(bot, home)
    return bot
  },

  async setDefaultChat(botId, chatId) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.setDefaultChat', { botId, chatId }))
    get().receiveBot(bot, home)
    return bot
  },

  async setChatLevel(botId, chatId, level) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(
      home,
      await hostAt(home, 'bots.setChatLevel', { botId, chatId, level }),
    )
    get().receiveBot(bot, home)
    return bot
  },

  async sendMain(botId, chatId, text, options) {
    const existing = get().byId[botId]
    const home = get().homes[botId] ?? botHost(botId)
    const startingFirst = !existing?.mainSessionId
    if (startingFirst) {
      const content: UserContent[] =
        options?.content && options.content.length > 0
          ? options.content
          : text.trim()
            ? [{ type: 'text', text }]
            : []
      if (content.length > 0) {
        set((state) => ({
          pendingMain: {
            ...state.pendingMain,
            [botId]: { content, startedAt: Date.now() },
          },
        }))
      }
    }
    try {
      if (options?.start?.serviceTier !== undefined) options = await botStartForHost(home, options)
      const res = await hostAt(home, 'bots.sendChat', {
        botId,
        chatId,
        text,
        ...(options?.content ? { content: options.content } : {}),
        ...(options?.start ? { start: options.start } : {}),
        ...(options?.preparedId ? { preparedId: options.preparedId } : {}),
        ...(options?.requestId ? { requestId: options.requestId } : {}),
      })
      const scopedBot = scopeBotView(home, res.bot)
      get().receiveBot(scopedBot, home)
      return { ...res, bot: scopedBot }
    } finally {
      if (startingFirst && botId in get().pendingMain) {
        set((state) => {
          if (!(botId in state.pendingMain)) return state
          const pendingMain = { ...state.pendingMain }
          delete pendingMain[botId]
          return { pendingMain }
        })
      }
    }
  },

  async dispatch(params) {
    const home = botHomeHost(get().homes, params.botId)
    const req = scopeBotRequest(home, await hostAt(home, 'bots.dispatch', params))
    get().receiveRequest(req, home)
    return req
  },

  async retryPending(requestId) {
    const home = requestHomeHost(get(), requestId)
    const req = scopeBotRequest(home, await hostAt(home, 'bots.retryPending', { requestId }))
    get().receiveRequest(req, home)
    return req
  },

  async cancelRequest(requestId) {
    const home = requestHomeHost(get(), requestId)
    const req = scopeBotRequest(home, await hostAt(home, 'bots.cancelRequest', { requestId }))
    get().receiveRequest(req, home)
    return req
  },

  async moveToFront(requestId) {
    const home = requestHomeHost(get(), requestId)
    const req = scopeBotRequest(home, await hostAt(home, 'bots.moveToFront', { requestId }))
    get().receiveRequest(req, home)
    return req
  },

  async deliveryAction(requestId, action, expected, note) {
    const home = requestHomeHost(get(), requestId)
    const params = {
      requestId,
      action,
      ...(expected ? { expected } : {}),
      ...(note ? { note } : {}),
    }
    const req = scopeBotRequest(home, await hostAt(home, 'bots.deliveryAction', params))
    get().receiveRequest(req, home)
    return req
  },

  async moveRequest(requestId, hostId) {
    const home = requestHomeHost(get(), requestId)
    const req = scopeBotRequest(home, await hostAt(home, 'bots.moveRequest', { requestId, hostId }))
    get().receiveRequest(req, home)
    return req
  },

  async keepHere(botId, moveId, confirmArrived, keepThere) {
    const bot = get().byId[botId]
    const move = bot?.pendingMove
    if ((move?.moveId ?? bot?.damagedMove) !== moveId) return false
    if ((get().homes[botId] ?? botHost(botId)) !== null) return false
    const result = await hostAt(null, 'bots.moveHome', {
      botId,
      hostId: move?.hostId ?? 'local',
      keepHere: moveId,
      ...(confirmArrived ? { confirmArrived: true } : {}),
      ...(keepThere ? { keepThere: true } : {}),
    }).catch(async (error: unknown) => {
      if (bot?.damagedMove)
        await get()
          .load(null)
          .catch(() => {})
      throw error
    })
    if (!result) await get().load(null)
    return result?.confirmArrived === true
  },

  async moveHome(botId, hostId, skipUnread) {
    const home = get().homes[botId] ?? botHost(botId)
    await hostAt(home, 'bots.moveHome', { botId, hostId, ...(skipUnread ? { skipUnread } : {}) })
    await get().load(home)
  },

  async archiveDone(botId) {
    const home = get().homes[botId] ?? botHost(botId)
    const res = await hostAt(home, 'bots.archiveDone', { botId })
    await get().load(home)
    return res.archived
  },

  async archiveRequests(botId, requestIds, handoffIds = []) {
    const params = buildArchiveParams(requestIds, handoffIds)
    if (!params) return { requests: [], handoffs: [] }
    const home = get().homes[botId] ?? botHost(botId)
    return applyArchiveResult(home, await hostAt(home, 'bots.archiveRequests', params), set)
  },

  async cleanupRequests(botId, requestIds) {
    if (requestIds.length === 0) return []
    const home = get().homes[botId] ?? botHost(botId)
    const res = await hostAt(home, 'bots.cleanupRequests', { requestIds: [...requestIds] })
    const scoped = res.requests.map((req) => scopeBotRequest(home, req))
    if (scoped.length > 0) set((state) => applyRequestBatch(state, home, scoped))
    return scoped
  },

  async unarchiveRequests(botId, requestIds, handoffIds = []) {
    const params = buildArchiveParams(requestIds, handoffIds)
    if (!params) return { requests: [], handoffs: [] }
    const home = get().homes[botId] ?? botHost(botId)
    return applyArchiveResult(home, await hostAt(home, 'bots.unarchiveRequests', params), set)
  },

  async deleteRequests(botId, requestIds) {
    if (requestIds.length === 0) return { deletedRequestIds: [], deletedSessionIds: [] }
    const home = get().homes[botId] ?? botHost(botId)
    const res = await hostAt(home, 'bots.deleteRequests', { requestIds: [...requestIds] })
    if (res.deletedRequestIds.length > 0) {
      set((state) => {
        const requestsById = { ...state.requestsById }
        for (const id of res.deletedRequestIds) delete requestsById[id]
        return {
          requestsById,
          syncedAt: { ...state.syncedAt, [home ?? '']: Date.now() },
        }
      })
    }
    return res
  },

  async detachSession(sessionId) {
    const res = await host('bots.detachSession', { sessionId })
    await get().load()
    return res.ok
  },

  async copyAsMySession(sessionId, botId) {
    const homeHost = botId ? (get().homes[botId] ?? botHost(botId)) : null
    const res = await hostAt(homeHost, 'bots.copyAsMySession', {
      sessionId: rawSessionId(sessionId),
    })
    const targetHost = resolveRecordTargetHost(homeHost, res.hostId)
    const copied =
      targetHost !== null
        ? (fromHost(
            targetHost,
            'sessions.copyBotWork',
            structuredClone(res.session),
          ) as SessionSummary)
        : res.session
    if (targetHost === null) markSessionLocal(copied.id)
    useSessionsStore.getState().upsert(copied)
    await get().load(homeHost)
    return copied
  },

  async configureChannel(channelKey, config) {
    const updated = await host('bots.channelConfigure', { channelKey, config })
    applyChannelsUpdate(set, (state) => {
      const exists = state.channels.some((c) => c.channelKey === updated.channelKey)
      return exists
        ? state.channels.map((c) => (c.channelKey === updated.channelKey ? updated : c))
        : [...state.channels, updated]
    })
    return updated
  },

  async bindChannel(botId, channelKey, binding) {
    const home = get().homes[botId] ?? botHost(botId)
    if (binding.start) binding = await botStartForHost(home, binding)
    const bot = scopeBotView(
      home,
      await hostAt(home, 'bots.channelBind', { botId, channelKey, binding }),
    )
    get().receiveBot(bot, home)
    return bot
  },

  async confirmGrant(botId, grant) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.grantConfirm', { botId, grant }))
    get().receiveBot(bot, home)
    return bot
  },

  async answerChannelReply(botId, replyId, action, text) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(
      home,
      await hostAt(home, 'bots.channelReplyAnswer', {
        botId,
        replyId,
        action,
        ...(text !== undefined ? { text } : {}),
        ...(action === 'send' ? { shown: ['files'] } : {}),
      }),
    )
    get().receiveBot(bot, home)
    return bot
  },

  async answerChannelGroup(botId, channelKey, chatId, join) {
    const home = get().homes[botId] ?? botHost(botId)
    await hostAt(home, 'bots.channelGroupAnswer', { botId, channelKey, chatId, join })
  },

  async removeChannelGroup(botId, channelKey, chatId) {
    const home = get().homes[botId] ?? botHost(botId)
    await hostAt(home, 'bots.channelGroupRemove', { botId, channelKey, chatId })
  },

  async testChannel(channelKey, botId) {
    if (!botId) return host('bots.channelTest', { channelKey })
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.channelTest', { channelKey, botId })
  },

  async startPairing(channelKey, botId) {
    if (!botId) return host('bots.channelPairStart', { channelKey })
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.channelPairStart', { channelKey, botId })
  },

  async connectChannel(botId, channelKey, credentials) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(
      home,
      await hostAt(home, 'bots.channelConnect', { botId, channelKey, credentials }),
    )
    get().receiveBot(bot, home)
    return bot
  },

  async disconnectChannel(botId, channelKey) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(
      home,
      await hostAt(home, 'bots.channelDisconnect', { botId, channelKey }),
    )
    get().receiveBot(bot, home)
    return bot
  },

  async unbindChannelOwner(botId, channelKey, ownerId) {
    const home = get().homes[botId] ?? botHost(botId)
    await hostAt(home, 'bots.channelOwnerUnbind', { botId, channelKey, ownerId })
  },

  async createWebhook(botId, webhook) {
    const home = get().homes[botId] ?? botHost(botId)
    if (webhook.start) webhook = await botStartForHost(home, webhook)
    const res = await hostAt(home, 'bots.webhookCreate', { botId, webhook })
    get().receiveBot(scopeBotView(home, res.bot), home)
    return { webhookId: res.webhookId, url: res.url, secret: res.secret }
  },

  async updateWebhook(botId, webhookId, changes) {
    const home = get().homes[botId] ?? botHost(botId)
    if (changes.start) changes = await botStartForHost(home, changes)
    const bot = scopeBotView(
      home,
      await hostAt(home, 'bots.webhookUpdate', { botId, webhookId, changes }),
    )
    get().receiveBot(bot, home)
    return bot
  },

  async rotateWebhook(botId, webhookId) {
    const home = get().homes[botId] ?? botHost(botId)
    const res = await hostAt(home, 'bots.webhookRotate', { botId, webhookId })
    get().receiveBot(scopeBotView(home, res.bot), home)
    return { url: res.url, secret: res.secret }
  },

  async removeWebhook(botId, webhookId) {
    const home = get().homes[botId] ?? botHost(botId)
    const bot = scopeBotView(home, await hostAt(home, 'bots.webhookRemove', { botId, webhookId }))
    get().receiveBot(bot, home)
    return bot
  },

  async uploadAvatar(botId, mimeType, dataBase64, crop) {
    const home = get().homes[botId] ?? botHost(botId)
    if (home !== null && !hasBotOnHost(botId, home)) learnBotHost(botId, home)
    const bot = scopeBotView(
      home,
      await hostAt(home, 'bots.uploadAvatar', { botId, mimeType, dataBase64, crop }),
    )
    get().receiveBot(bot, home)
    if (bot.avatar.kind === 'image') {
      const cacheKey = `${bot.id}:${bot.avatar.file}`
      const dataUrl = dataBase64.startsWith('data:')
        ? dataBase64
        : `data:${mimeType};base64,${dataBase64}`
      set((state) => ({ avatars: { ...state.avatars, [cacheKey]: dataUrl } }))
    }
    return bot
  },

  async applyPackAvatar(botId, packId, avatarId, palette, options) {
    const home = get().homes[botId] ?? botHost(botId)
    if (home !== null && !hasBotOnHost(botId, home)) learnBotHost(botId, home)
    const rawBot = await applyPackAvatarAcrossHosts(
      {
        botId,
        targetHostId: home,
        packId,
        avatarId,
        ...(palette ? { palette } : {}),
        ...(options?.sourceHostId !== undefined ? { sourceHostId: options.sourceHostId } : {}),
      },
      {
        applyOnHost: (targetHostId, params) => hostAt(targetHostId, 'bots.applyPackAvatar', params),
        readBundleFromHost: async (sourceHostId, targetPackId, targetAvatarId) => {
          const res = await hostAt(sourceHostId, 'avatarPacks.readAvatar', {
            packId: targetPackId,
            avatarId: targetAvatarId,
          })
          return res?.bundle ?? null
        },
        listPacksOnHost: async (sourceHostId) => {
          const store = useAvatarPacksStore.getState()
          const cached = store.packsByHost[avatarPackHostKey(sourceHostId)]
          return cached ?? (await store.refresh(sourceHostId))
        },
        readAssetDataUrlOnHost: async (sourceHostId, targetPackId, assetPath) => {
          const res = await hostAt(sourceHostId, 'avatarPacks.asset', {
            packId: targetPackId,
            path: assetPath,
          })
          return res?.dataUrl ?? null
        },
      },
    )
    const bot = scopeBotView(home, rawBot)
    // Clear stale cached avatar data URLs for this Bot before updating its record so freshly
    // copied state images and rig JSON load cleanly even when filenames match.
    const prefix = `${bot.id}:`
    set((state) => {
      const nextAvatars: Record<string, string> = {}
      for (const [k, v] of Object.entries(state.avatars)) {
        if (!k.startsWith(prefix)) nextAvatars[k] = v
      }
      return { avatars: nextAvatars }
    })
    get().receiveBot(bot, home)
    return bot
  },

  async ensureAvatarLoaded(botId, fileKey) {
    const cacheKey = `${botId}:${fileKey}`
    if (get().avatars[cacheKey] || loadingAvatars.has(cacheKey)) return
    loadingAvatars.add(cacheKey)
    try {
      const home = get().homes[botId] ?? botHost(botId)
      const res = await hostAt(home, 'bots.readAvatar', { botId, file: fileKey })
      if (res?.dataUrl) {
        set((state) => ({ avatars: { ...state.avatars, [cacheKey]: res.dataUrl } }))
      }
    } catch {
      // Ignore missing avatar file; BotAvatar falls back to monogram/initial.
    } finally {
      loadingAvatars.delete(cacheKey)
    }
  },

  async handoff(params) {
    const home = get().homes[params.botId] ?? botHost(params.botId)
    return hostAt(home, 'bots.handoff', params)
  },

  async listWorkspace(botId, path) {
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.workspaceList', { botId, ...(path ? { path } : {}) })
  },

  async readWorkspaceFile(botId, path) {
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.workspaceRead', { botId, path })
  },

  async cleanWorkspace(botId, path) {
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.workspaceClean', { botId, ...(path ? { path } : {}) })
  },

  async revealWorkspace(botId, path) {
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.workspaceReveal', { botId, ...(path ? { path } : {}) })
  },

  async listSpace(botId) {
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.spaceList', { botId })
  },

  async addToSpace(botId, file) {
    const home = get().homes[botId] ?? botHost(botId)
    return hostAt(home, 'bots.spaceAdd', {
      botId,
      name: file.name,
      bytes: await file.arrayBuffer(),
    })
  },

  async loadMemoryProposals(botId) {
    const home = get().homes[botId] ?? botHost(botId)
    const proposals = await hostAt(home, 'bots.memoryProposals', { botId })
    set((state) => ({ memoryProposals: { ...state.memoryProposals, [botId]: proposals } }))
  },

  async answerMemoryProposal(botId, proposal, decision) {
    const home = get().homes[botId] ?? botHost(botId)
    try {
      await hostAt(home, 'bots.answerMemoryProposal', {
        botId,
        sessionId: rawSessionId(proposal.sessionId),
        entryId: proposal.entryId,
        decision,
        digest: decision === 'remember' ? proposal.digest : undefined,
      })
    } finally {
      await get()
        .loadMemoryProposals(botId)
        .catch(() => {})
    }
  },

  receiveMemoryProposals(botId, proposals, hostId = botHost(botId)) {
    const embedded = hostOfBotKey(botId)
    if (embedded !== null && embedded !== hostId) return
    const scopedId = botKey(hostId, botId)
    if (!ownsBotOnHost(scopedId, hostId, get().homes)) return
    set((state) => ({ memoryProposals: { ...state.memoryProposals, [scopedId]: proposals } }))
  },

  receiveBot(rawBot, hostId = botHost(rawBot.id), { pushed = false } = {}) {
    const embedded = hostOfBotKey(rawBot.id)
    if (embedded !== null && embedded !== hostId) return
    const received = normalizeBotView(scopeBotView(hostId, rawBot))
    if (!learnBotHost(received.id, hostId)) return
    const fresh = pushed ? pushedBot(received) : answeredBot(received)
    const previous = get().byId[fresh.id]
    const bot = mergeBotChatPages(previous, fresh)
    set((state) => {
      const existing = state.byId[bot.id]
      const sameBot = existing !== undefined && sameBotValue(existing, bot)
      const sameHome = state.homes[bot.id] === hostId
      const clearPending = bot.mainSessionId !== null && bot.id in state.pendingMain
      const pruned = pruneBotEmptyStarts(state.emptyStart, bot)
      const prevShownId = state.chatShown[bot.id]
      const nextShownId =
        prevShownId === undefined ? undefined : shownBotChatAfter(bot, prevShownId)
      const updateShown = nextShownId !== undefined && nextShownId !== prevShownId
      if (sameBot && sameHome && !clearPending && !pruned.changed && !updateShown) return state
      const pendingMain = clearPending ? { ...state.pendingMain } : state.pendingMain
      if (clearPending) delete pendingMain[bot.id]
      return {
        ...(sameBot ? {} : { byId: { ...state.byId, [bot.id]: bot } }),
        ...(sameHome ? {} : { homes: { ...state.homes, [bot.id]: hostId } }),
        ...(clearPending ? { pendingMain } : {}),
        ...(pruned.changed ? { emptyStart: pruned.emptyStart } : {}),
        ...(nextShownId !== undefined && nextShownId !== prevShownId
          ? { chatShown: { ...state.chatShown, [bot.id]: nextShownId } }
          : {}),
      }
    })
    reconcileBotPromptStash(previous, bot, pushed ? received : undefined)
  },

  receiveRemoved(botId, hostId = null) {
    const embedded = hostOfBotKey(botId)
    if (embedded !== null && embedded !== hostId) return
    const scopedId = botKey(hostId, botId)
    // A host removes only its own.
    if (!ownsBotOnHost(scopedId, hostId, get().homes)) return
    const removedBot = get().byId[scopedId]
    chatsSources.delete(scopedId)
    forgetBotHost(scopedId, hostId)
    set((state) => {
      const byId = { ...state.byId }
      delete byId[scopedId]
      const homes = { ...state.homes }
      delete homes[scopedId]
      const pendingMain = { ...state.pendingMain }
      delete pendingMain[scopedId]
      const memoryProposals =
        scopedId in state.memoryProposals ? { ...state.memoryProposals } : state.memoryProposals
      if (scopedId in state.memoryProposals) delete memoryProposals[scopedId]
      const dropped = dropBotEmptyStarts(state.emptyStart, scopedId)
      const chatShown = dropBotKeys(state.chatShown, [scopedId])
      const loadingChat = dropBotKeys(state.loadingChat, [scopedId])
      const requestsById = Object.fromEntries(
        Object.entries(state.requestsById).filter(([, req]) => req.botId !== scopedId),
      )
      const hostKey = hostId ?? ''
      const clearsPersonal = state.personalBotByHost[hostKey] === scopedId
      const personalBotByHost = clearsPersonal
        ? { ...state.personalBotByHost, [hostKey]: null }
        : state.personalBotByHost
      return {
        byId,
        homes,
        pendingMain,
        requestsById,
        ...(clearsPersonal ? { personalBotByHost } : {}),
        ...(memoryProposals !== state.memoryProposals ? { memoryProposals } : {}),
        ...(dropped.changed ? { emptyStart: dropped.emptyStart } : {}),
        ...(chatShown !== state.chatShown ? { chatShown } : {}),
        ...(loadingChat !== state.loadingChat ? { loadingChat } : {}),
      }
    })
    cleanupDeletedBotPromptStash(scopedId, removedBot)
    forgetBotChatLists((id) => id === scopedId)
  },

  receivePersonalChanged(personal, hostId = null) {
    const hostKey = hostId ?? ''
    const scopedId =
      typeof personal.personalBotId === 'string' && personal.personalBotId.length > 0
        ? botKey(hostId, personal.personalBotId)
        : null
    const mode: BotRoutingMode = personal.routingMode === 'confirm' ? 'confirm' : 'auto'
    set((state) => {
      if (
        state.personalBotByHost[hostKey] === scopedId &&
        state.routingModeByHost[hostKey] === mode
      ) {
        return state
      }
      return {
        personalBotByHost: { ...state.personalBotByHost, [hostKey]: scopedId },
        routingModeByHost: { ...state.routingModeByHost, [hostKey]: mode },
      }
    })
  },

  receiveRequest(rawRequest, hostId) {
    const embedded = hostOfBotKey(rawRequest.botId)
    const resolvedHost =
      hostId !== undefined
        ? hostId
        : embedded !== null
          ? embedded
          : rawRequest.id in get().requestsById
            ? requestHomeHost(get(), rawRequest.id)
            : (botRequestHost(rawRequest.id) ?? botHost(rawRequest.botId))
    if (embedded !== null && embedded !== resolvedHost) return
    const request = scopeBotRequest(resolvedHost, rawRequest)
    if (!ownsBotOnHost(request.botId, resolvedHost, get().homes)) return
    if (olderRequest(get().requestsById[request.id], request)) return
    learnBotRequestHost(request.id, resolvedHost)
    const seen = seenFrom(resolvedHost, request)
    set((state) => ({
      requestsById: { ...state.requestsById, [seen.id]: seen },
      syncedAt: { ...state.syncedAt, [resolvedHost ?? '']: Date.now() },
    }))
    if (resolvedHost !== null) relinkSentWork()
  },

  receiveOlderRequests(botId, requests, end) {
    const home = botHomeHost(get().homes, botId)
    const seen = requests.map((request) => seenFrom(home, scopeBotRequest(home, request)))
    for (const request of seen) learnBotRequestHost(request.id, home)
    set((state) => {
      if (!(botId in state.byId)) return state
      const requestsById = { ...state.requestsById }
      for (const request of seen) {
        const known = requestsById[request.id]
        if (!olderRequest(known, request)) requestsById[request.id] = request
      }
      const from = state.olderRequests[botId]
      if (!end || !from || compareBotCursors(from, end.from) !== 0) return { requestsById }
      const olderRequests = { ...state.olderRequests }
      if (end.before) olderRequests[botId] = end.before
      else delete olderRequests[botId]
      return { requestsById, olderRequests }
    })
    if (home !== null) relinkSentWork()
  },

  receiveRequestsRemoved(botId, requestIds, hostId = botHost(botId)) {
    if (requestIds.length === 0) return
    const embedded = hostOfBotKey(botId)
    if (embedded !== null && embedded !== hostId) return
    const scopedId = botKey(hostId, botId)
    if (!ownsBotOnHost(scopedId, hostId, get().homes)) return
    set((state) => {
      let changed = false
      const requestsById = { ...state.requestsById }
      for (const id of requestIds) {
        if (id in requestsById && requestsById[id]?.botId === scopedId) {
          delete requestsById[id]
          changed = true
        }
      }
      if (!changed) return state
      return {
        requestsById,
        syncedAt: { ...state.syncedAt, [hostId ?? '']: Date.now() },
      }
    })
  },

  receiveChannels(channels, hostId = null) {
    const scoped = scopeBotChannels(hostId, channels)
    if (hostId === null) applyChannelsUpdate(set, () => scoped)
    else set((state) => ({ remoteChannels: { ...state.remoteChannels, [hostId]: scoped } }))
  },

  clearUnreadLocal(botId) {
    set((state) => {
      const existing = state.byId[botId]
      if (!existing || !existing.unread) return state
      return {
        byId: {
          ...state.byId,
          [botId]: { ...existing, unread: false },
        },
      }
    })
  },
}))

setBotStashSessionLookup((id) => {
  const origin = useSessionsStore.getState().byId[id]?.origin
  if (!origin) return undefined
  return origin === 'bot_main' || origin === 'bot_work'
})

/** Returns Bots sorted by priority: needs_you > running > idle > paused, then recency. */
export function sortedBots(byId: Record<string, BotView>): BotView[] {
  return sortBotsByPriority(Object.values(byId))
}

/**
 * Finds a Bot by its lowercase handle. When synced Bots share a handle across hosts, prefers the
 * Bot on `preferredHostId` (when given), then this computer's Bot, before falling back to any match.
 */
export function botByHandle(
  byId: Record<string, BotView>,
  handle: string,
  options?: { homes?: Readonly<Record<string, string | null>>; preferredHostId?: string | null },
): BotView | null {
  const lower = handle.toLowerCase()
  const matches = Object.values(byId).filter((bot) => bot.handle === lower)
  if (matches.length <= 1) return matches[0] ?? null
  const homes = options?.homes
  if (homes && options?.preferredHostId !== undefined) {
    const preferred = matches.find((bot) => (homes[bot.id] ?? null) === options.preferredHostId)
    if (preferred) return preferred
  }
  if (homes) {
    const local = matches.find((bot) => (homes[bot.id] ?? null) === null)
    if (local) return local
  }
  return matches[0] ?? null
}

function sameBotValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!sameBotValue(a[i], b[i])) return false
    }
    return true
  }
  if (Array.isArray(b)) return false
  const recA = a as Record<string, unknown>
  const recB = b as Record<string, unknown>
  let countA = 0
  for (const key in recA) {
    if (!Object.hasOwn(recA, key) || recA[key] === undefined) continue
    countA++
    if (!sameBotValue(recA[key], recB[key])) return false
  }
  let countB = 0
  for (const key in recB) {
    if (!Object.hasOwn(recB, key) || recB[key] === undefined) continue
    countB++
  }
  return countA === countB
}

const EMPTY_BOT_REQUESTS: BotRequest[] = []
const requestsByBotCache = new WeakMap<Record<string, BotRequest>, Map<string, BotRequest[]>>()

function groupedRequestsByBot(requestsById: Record<string, BotRequest>): Map<string, BotRequest[]> {
  let grouped = requestsByBotCache.get(requestsById)
  if (grouped) return grouped
  grouped = new Map<string, BotRequest[]>()
  for (const key in requestsById) {
    const req = requestsById[key]
    if (!req) continue
    let list = grouped.get(req.botId)
    if (!list) {
      list = []
      grouped.set(req.botId, list)
    }
    list.push(req)
  }
  for (const list of grouped.values()) {
    if (list.length > 1) list.sort((a, b) => b.createdAt - a.createdAt)
  }
  requestsByBotCache.set(requestsById, grouped)
  return grouped
}

/** Lists requests belonging to one Bot, newest first. */
export function requestsOfBot(
  requestsById: Record<string, BotRequest>,
  botId: string,
): BotRequest[] {
  return groupedRequestsByBot(requestsById).get(botId) ?? EMPTY_BOT_REQUESTS
}

/** Whether a given Bot accepts traffic from an installed plugin Bot channel. */
export function isBotBoundToChannel(bot: BotView, channel: BotChannelView): boolean {
  const binding = bot.channels?.[channel.channelKey]
  if (binding) return binding.enabled
  return channel.config.defaultBotId === bot.id
}

/**
 * Counts historical sessions owned by a Bot for the delete confirmation dialog:
 * all work sessions (local + remote requests) plus all non-empty main conversations
 * (both current and previously archived via resetMain).
 */
export function countBotHistoricalSessions(
  botId: string,
  sessionsById: Record<string, SessionSummary>,
  requestsById: Record<string, BotRequest>,
): number {
  const localWorkIds = new Set<string>()
  let mainCount = 0
  for (const s of Object.values(sessionsById)) {
    if (s.bot?.botId !== botId) continue
    if (s.origin === 'bot_work') localWorkIds.add(s.id)
    else if (s.origin === 'bot_main' && s.empty !== true) mainCount++
  }
  let extraRequestCount = 0
  for (const req of Object.values(requestsById)) {
    if (req.botId !== botId || !req.sessionId) continue
    if (req.targetHostId === null && localWorkIds.has(req.sessionId)) continue
    extraRequestCount++
  }
  return localWorkIds.size + extraRequestCount + mainCount
}

/** A connection to another host opened: its Bots are read again. */
export function botsHostOpened(hostId: string): void {
  void useBotsStore.getState().load(hostId)
}

/**
 * The connection to another host ended: its Bots stay as last read while this computer still knows
 * the host, and leave the list once it does not.
 */
export function botsHostClosed(hostId: string): void {
  if (connectsTo(hostId)) return
  useBotsStore.setState((state) => {
    const gone = new Set(Object.keys(state.homes).filter((id) => state.homes[id] === hostId))
    const hasChannels = hostId in state.remoteChannels
    const hasSynced = hostId in state.syncedAt
    const hasLoaded = hostId in state.loadedHosts
    const hasRemoteError = hostId in state.remoteErrors
    const hasTargets = state.targetsHome === hostId
    const hasPersonal = hostId in state.personalBotByHost || hostId in state.routingModeByHost
    if (
      gone.size === 0 &&
      !hasChannels &&
      !hasSynced &&
      !hasLoaded &&
      !hasRemoteError &&
      !hasTargets &&
      !hasPersonal
    ) {
      return state
    }
    const byId = { ...state.byId }
    const homes = { ...state.homes }
    const pendingMain = { ...state.pendingMain }
    const memoryProposals = { ...state.memoryProposals }
    let emptyStart = state.emptyStart
    let emptyStartChanged = false
    for (const id of gone) {
      chatsSources.delete(id)
      delete byId[id]
      delete homes[id]
      delete pendingMain[id]
      delete memoryProposals[id]
      const dropped = dropBotEmptyStarts(emptyStart, id)
      if (dropped.changed) {
        emptyStart = dropped.emptyStart
        emptyStartChanged = true
      }
    }
    const requestsById = Object.fromEntries(
      Object.entries(state.requestsById).filter(([, req]) => !gone.has(req.botId)),
    )
    const remoteChannels = hasChannels ? { ...state.remoteChannels } : state.remoteChannels
    if (hasChannels) delete remoteChannels[hostId]
    const syncedAt = hasSynced ? { ...state.syncedAt } : state.syncedAt
    if (hasSynced) delete syncedAt[hostId]
    const loadedHosts = hasLoaded ? { ...state.loadedHosts } : state.loadedHosts
    if (hasLoaded) delete loadedHosts[hostId]
    const remoteErrors = hasRemoteError ? { ...state.remoteErrors } : state.remoteErrors
    if (hasRemoteError) delete remoteErrors[hostId]
    const personalBotByHost = hasPersonal ? { ...state.personalBotByHost } : state.personalBotByHost
    const routingModeByHost = hasPersonal ? { ...state.routingModeByHost } : state.routingModeByHost
    if (hasPersonal) {
      delete personalBotByHost[hostId]
      delete routingModeByHost[hostId]
    }
    return {
      byId,
      homes,
      pendingMain,
      memoryProposals,
      requestsById,
      ...(hasChannels ? { remoteChannels } : {}),
      ...(hasSynced ? { syncedAt } : {}),
      ...(hasLoaded ? { loadedHosts } : {}),
      ...(hasRemoteError ? { remoteErrors } : {}),
      ...(hasPersonal ? { personalBotByHost, routingModeByHost } : {}),
      ...(emptyStartChanged ? { emptyStart } : {}),
      ...(hasTargets
        ? { targets: NO_BOT_TARGETS, targetsHome: null, targetsState: INITIAL_BOT_TARGETS_STATE }
        : {}),
    }
  })
}

/** The Bots living on `hostId`, null being this computer. */
export function botsOn(
  byId: Record<string, BotView>,
  homes: Record<string, string | null>,
  hostId: string | null,
): BotView[] {
  return Object.values(byId).filter((bot) => (homes[bot.id] ?? null) === hostId)
}
