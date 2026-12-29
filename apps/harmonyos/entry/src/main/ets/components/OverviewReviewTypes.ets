// Shared view-model types and pure projection builders for the Overview v2 Adaptive Decision Desk
// & Panorama Workbench (`Needs review / Panorama / Resolved`).
// Kept ArkTS-strict (no any, no object spread on interfaces).

import {
  agentInboxDoneAt,
  agentInboxToneOf,
  botDeliveryPrNumber,
  canBatchSelectRequest,
  classifyOverviewDecisionGroup,
  defaultAgentInboxAnswerLabel,
  groupOverviewDecisions,
  isAgentInboxDeferred,
  isBotDeliveryMerged,
  isPendingBotWorktreeDelivery,
  isRunActive,
  isSessionAtWork,
  orderOverviewQueueItems,
  overviewAnswerMatches,
  permissionAnswerKey,
  permissionRiskOf,
  requestTakes,
  workflowLocaleName,
} from '@yuyu/kit';
import type {
  AgentInboxArtifact,
  AgentInboxItem,
  AgentInboxTone,
  ArtifactSummary,
  BotHomeHostSnapshot,
  BotRequest,
  BotView,
  OverviewDecisionGroup,
  OverviewDecisionGroups,
  OverviewReviewFilter,
  Routine,
  ScopedAgentInboxItem,
  SessionSummary,
  TaskSummary,
} from '@yuyu/kit';
import type { AppStore, OverviewResolutionTarget, OverviewResolvedRecord } from '../state/AppStore';
import { botWorkAskedInChats } from '../state/RequestStore';
import type { NeedItem } from '../state/RequestStore';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings } from '../theme/BotV2Strings';
import { overviewStrings } from '../theme/OverviewStrings';
import type { TeamHandledRow } from '../yuyu/YuyuTeamViewText';
import { inboxRequestRowTitle } from './RequestCopy';

export type ReviewItemKind = 'blocking' | 'bot_delivery' | 'message';
export type ReviewFilterCategory = 'permission' | 'plan' | 'delivery' | 'failure';

export interface UnifiedReviewItem extends OverviewResolutionTarget {
  key: string;
  kind: ReviewItemKind;
  group: OverviewDecisionGroup;
  category: ReviewFilterCategory;
  hostName: string;
  askedAt: number;
  deferred: boolean;
  unread: boolean;
  batchEligible: boolean;
  needItem?: NeedItem;
  botRequest?: BotRequest;
  inboxItem?: AgentInboxItem;
}

export type PanoramaLiveJobKind = 'workflow' | 'bot' | 'session' | 'routine';
export type PanoramaLiveJobState = 'needs-you' | 'running' | 'paused' | 'queued';

/** The jobs at work, of those Overview lists: waiting, paused, interrupted, and queued jobs are not. */
export function runningPanoramaLiveJobs(jobs: PanoramaLiveJob[]): PanoramaLiveJob[] {
  return jobs.filter((job: PanoramaLiveJob): boolean => job.state === 'running');
}

export interface PanoramaLiveJob {
  id: string;
  kind: PanoramaLiveJobKind;
  state: PanoramaLiveJobState;
  hostId: string;
  botHostId?: string;
  hostName: string;
  title: string;
  projectName: string;
  agentId: string;
  agentName: string;
  botId: string;
  stepText: string;
  doneSteps: number;
  totalSteps: number;
  startedAt: number;
  updatedAt: number;
  sessionId?: string;
  taskId?: string;
  routineId?: string;
  routineRunId?: string;
  botRequestId?: string;
  canStop: boolean;
}

export type PanoramaDeliveryKind = 'pr' | 'task' | 'bot';
export type PanoramaDeliveryState = 'merged' | 'open' | 'draft' | 'done';

export interface PanoramaDeliveryRow {
  key: string;
  kind: PanoramaDeliveryKind;
  state: PanoramaDeliveryState;
  hostId: string;
  hostName: string;
  title: string;
  repoLabel: string;
  numberLabel: string;
  statsLabel: string;
  failing: boolean;
  at: number;
  url?: string;
  sessionId?: string;
  taskId?: string;
  botId?: string;
}

export interface OverviewResolvedEntry {
  key: string;
  kind: 'message' | 'blocking' | 'team';
  hostId: string;
  hostName: string;
  title: string;
  outcomeLabel: string;
  declined: boolean;
  at: number;
  agentId: string;
  agentName: string;
  botId: string;
  projectName: string;
  note: string;
  sessionId?: string;
  taskId?: string;
  inboxItem?: AgentInboxItem;
  teamRow?: TeamHandledRow;
}

export interface OverviewReviewCounts {
  all: number;
  permission: number;
  plan: number;
  delivery: number;
  failure: number;
}

const DAY_MS: number = 24 * 60 * 60 * 1000;

export function botDeliveryReviewKey(hostId: string, requestId: string): string {
  return `bot-delivery:${hostId}/${requestId}`;
}

export function inboxMessageReviewKey(hostId: string, itemId: string): string {
  return `msg:${hostId}/${itemId}`;
}

export function basenameOfFolder(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (trimmed.length === 0) return '';
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] ?? trimmed;
}

function blockingCategoryOf(item: NeedItem): ReviewFilterCategory {
  const req = item.request?.asks ?? item.request;
  if (req !== undefined) {
    if (req.kind === 'plan' || req.kind === 'decision' || req.kind === 'questions' ||
      req.kind === 'suggestion' || req.kind === 'genui' || req.kind === 'mcp_ask') {
      return 'plan';
    }
    return 'permission';
  }
  if (item.kind === 'task') return 'plan';
  const reason = item.session?.needsYouReason;
  if (reason === 'plan_approval' || reason === 'awaiting_question') return 'plan';
  return 'permission';
}

function inboxCategoryOf(item: AgentInboxItem): ReviewFilterCategory {
  if (item.kind === 'failed') return 'failure';
  if (item.options !== undefined && item.options.length > 0) return 'plan';
  return 'delivery';
}

export function hostDisplayNameOf(store: AppStore, hostId: string): string {
  for (let i = 0; i < store.hosts.length; i++) {
    if (store.hosts[i].id === hostId) return store.hosts[i].name;
  }
  return hostId;
}

// The list and the last check before sending must agree even during a pending refresh.
export function overviewAlreadyAnswered(store: AppStore, item: NeedItem,
  records: OverviewResolvedRecord[] = store.overviewResolvedRecords): boolean {
  const pending = item.sessionId ? store.pendingAsksBySession[item.sessionId] : undefined;
  const request = item.request;
  if (pending?.answeredHere || (request && pending?.answeredRequestIds?.includes(
    permissionAnswerKey(item.sessionId, request) ?? request.id))) return true;
  return overviewAnswerMatches(item.sessionId, request, item.id, item.askedAt,
    (key: string): number | undefined => records.find(
      (record: OverviewResolvedRecord): boolean => record.hostId === item.hostId && record.key === key)?.at);
}

/** Builds the unified three-tier review queue across blocking asks, Bot worktree deliveries, and agentInbox. */
export function buildUnifiedReviewItems(
  store: AppStore,
  hostScope: string | null,
  nowMs: number = Date.now(),
): UnifiedReviewItem[] {
  const out: UnifiedReviewItem[] = [];
  const deferredAt = store.overviewDeferredAt;

  // 1. Blocking requests (Needs you)
  const rawNeeds = hostScope !== null ? store.globalNeedItems([hostScope]) : store.globalNeedItems();
  const answered = store.overviewResolvedRecords;
  const orderedNeeds = orderOverviewQueueItems(
    rawNeeds,
    (n: NeedItem): string => n.id,
    (n: NeedItem): number => n.askedAt,
    deferredAt,
  );
  for (let i = 0; i < orderedNeeds.length; i++) {
    const need = orderedNeeds[i];
    if (overviewAlreadyAnswered(store, need, answered)) continue;
    out.push({
      key: need.id,
      kind: 'blocking',
      group: classifyOverviewDecisionGroup({ source: 'blocking' }),
      category: blockingCategoryOf(need),
      hostId: need.hostId,
      resolutionScope: store.overviewResolutionScope(need.hostId),
      hostName: need.hostName,
      askedAt: need.askedAt,
      deferred: deferredAt[need.id] !== undefined,
      unread: false,
      batchEligible: canBatchSelectRequest(need.request, need.hostOnline, need.kind === 'bot_work'),
      needItem: need,
    });
  }

  // 2. Pending Bot worktree deliveries
  const rawDeliveries = store.pendingBotDeliveries(hostScope);
  const orderedDeliveries = orderOverviewQueueItems(
    rawDeliveries,
    (req: BotRequest): string => {
      const target = req.targetHostId;
      const hid: string = target !== undefined && target !== null && target.length > 0 ? target : req.hostId;
      return botDeliveryReviewKey(hid, req.id);
    },
    (req: BotRequest): number => req.delivery?.reportedAt ?? req.endedAt ?? req.updatedAt,
    deferredAt,
  );
  for (let i = 0; i < orderedDeliveries.length; i++) {
    const req = orderedDeliveries[i];
    const target = req.targetHostId;
    const hid: string = target !== undefined && target !== null && target.length > 0 ? target : req.hostId;
    const key = botDeliveryReviewKey(hid, req.id);
    out.push({
      key,
      kind: 'bot_delivery',
      group: classifyOverviewDecisionGroup({ source: 'bot_delivery' }),
      category: 'delivery',
      hostId: hid,
      resolutionScope: store.overviewResolutionScope(hid),
      hostName: hostDisplayNameOf(store, hid),
      askedAt: req.delivery?.reportedAt ?? req.endedAt ?? req.updatedAt,
      deferred: deferredAt[key] !== undefined,
      unread: false,
      batchEligible: false,
      botRequest: req,
    });
  }

  // 3. Open non-blocking `agentInbox` messages
  const openMessages: ScopedAgentInboxItem[] = store.openAgentInboxItems(hostScope, nowMs);
  for (let i = 0; i < openMessages.length; i++) {
    const scoped = openMessages[i];
    const msg = scoped.item;
    out.push({
      key: inboxMessageReviewKey(scoped.hostId, msg.id),
      kind: 'message',
      group: classifyOverviewDecisionGroup({ source: 'inbox', kind: msg.kind }),
      category: inboxCategoryOf(msg),
      hostId: scoped.hostId,
      resolutionScope: store.overviewResolutionScope(scoped.hostId),
      hostName: hostDisplayNameOf(store, scoped.hostId),
      askedAt: msg.createdAt,
      deferred: isAgentInboxDeferred(msg, nowMs),
      unread: msg.unread,
      batchEligible: false,
      inboxItem: msg,
    });
  }

  return out;
}

/** What an answer on the item goes to; it differs once the computer asks something else there. */
export function reviewItemAnswerId(item: UnifiedReviewItem): string {
  const request = item.needItem?.request;
  if (request !== undefined) {
    const inner = request.asks ?? request;
    const askId = inner.entry?.permission?.requestId ??
      request.entry?.botWorkRequest?.permission?.requestId ??
      inner.entry?.question?.requestId ?? '';
    return `${request.id}/${askId}`;
  }
  const delivery = item.botRequest?.delivery;
  if (item.botRequest !== undefined && delivery !== undefined) {
    return `${item.botRequest.hostId}/${item.botRequest.id}/${delivery.reportedAt}/` +
      `${delivery.choice ?? ''}/${delivery.held === true}/${delivery.stoppedAt ?? 0}`;
  }
  return item.inboxItem?.id ?? '';
}

/** Whether `sentTo`, the id an answer is sent with, belongs to this item. */
export function reviewItemTakes(item: UnifiedReviewItem, sentTo: string): boolean {
  if (sentTo.length === 0) return false;
  const request = item.needItem?.request;
  if (request !== undefined) {
    return requestTakes(request, sentTo) || (request.asks !== undefined && requestTakes(request.asks, sentTo));
  }
  return sentTo === (item.botRequest !== undefined ? item.botRequest.id : item.inboxItem?.id);
}

/**
 * Everything the pages draw from the item itself. A builder keeps the item it was called with, so
 * this is its `ForEach` key: a changed item is drawn anew, together with its buttons.
 */
export function reviewItemRevision(item: UnifiedReviewItem, lang: AppLanguage): string {
  const parts: string[] = [
    item.key, item.resolutionScope, reviewItemAnswerId(item), reviewItemTagLabel(item, lang), reviewItemTitle(item, lang),
    reviewItemSubtitle(item, true), `${item.askedAt}`, `${item.deferred}`, `${item.batchEligible}`,
  ];
  if (item.needItem !== undefined) parts.push(`${item.needItem.hostOnline}`);
  if (item.botRequest !== undefined) parts.push(JSON.stringify(item.botRequest.delivery) ?? '');
  const msg = item.inboxItem;
  if (msg !== undefined) {
    parts.push(
      msg.context ?? '', JSON.stringify(msg.options) ?? '', JSON.stringify(msg.facts) ?? '',
      JSON.stringify(msg.link) ?? '', JSON.stringify(msg.suggestions) ?? '', JSON.stringify(msg.artifacts) ?? '',
    );
  }
  return parts.join('\u0001');
}

export function countReviewFilterBuckets(items: UnifiedReviewItem[]): OverviewReviewCounts {
  let permission = 0;
  let plan = 0;
  let delivery = 0;
  let failure = 0;
  for (let i = 0; i < items.length; i++) {
    const cat = items[i].category;
    if (cat === 'permission') permission++;
    else if (cat === 'plan') plan++;
    else if (cat === 'delivery') delivery++;
    else failure++;
  }
  return { all: items.length, permission, plan, delivery, failure };
}

export function countMatching(counts: OverviewReviewCounts, filter: OverviewReviewFilter): number {
  if (filter === 'permission') return counts.permission;
  if (filter === 'plan') return counts.plan;
  if (filter === 'delivery') return counts.delivery;
  if (filter === 'failure') return counts.failure;
  return counts.all;
}

export function filterReviewItems(
  items: UnifiedReviewItem[],
  filter: OverviewReviewFilter,
): UnifiedReviewItem[] {
  if (filter === 'all') return items;
  return items.filter((item: UnifiedReviewItem): boolean => item.category === filter);
}

export function groupUnifiedReviewItems(
  items: UnifiedReviewItem[],
): OverviewDecisionGroups<UnifiedReviewItem> {
  return groupOverviewDecisions(items, (item: UnifiedReviewItem): OverviewDecisionGroup => item.group);
}

export function reviewItemTitle(item: UnifiedReviewItem, lang: AppLanguage): string {
  const s = overviewStrings(lang);
  if (item.kind === 'blocking' && item.needItem !== undefined) {
    const info = inboxRequestRowTitle(item.needItem, undefined, undefined, lang);
    return info.text.length > 0 ? info.text : item.needItem.title;
  }
  if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
    const req = item.botRequest;
    const summary = req.delivery?.summary?.trim() ?? '';
    if (summary.length > 0) return summary;
    const project = req.projectName && req.projectName.length > 0
      ? req.projectName
      : (req.projectPath ? basenameOfFolder(req.projectPath) : req.title);
    return s.detailBotDeliveryTitle.replace('{project}', project || req.title);
  }
  if (item.kind === 'message' && item.inboxItem !== undefined) {
    return item.inboxItem.title;
  }
  return '';
}

export function reviewItemIsMonoTitle(item: UnifiedReviewItem, lang: AppLanguage): boolean {
  if (item.kind === 'blocking' && item.needItem !== undefined) {
    return inboxRequestRowTitle(item.needItem, undefined, undefined, lang).mono;
  }
  return false;
}

export function reviewItemTagLabel(item: UnifiedReviewItem, lang: AppLanguage): string {
  const s = overviewStrings(lang);
  if (item.kind === 'blocking' && item.needItem !== undefined) {
    const req = item.needItem.request?.asks ?? item.needItem.request;
    if (req !== undefined) {
      if (req.kind === 'permission') {
        const perm = req.entry?.permission;
        const risk = perm !== undefined ? permissionRiskOf(perm) : 'safe';
        if (risk === 'destructive') return s.tagPermissionDestructive;
        if (risk === 'risky') return s.tagPermissionRisky;
        return s.tagPermission;
      }
      if (req.kind === 'plan') return s.tagPlan;
      if (req.kind === 'decision') return s.tagDecision;
      if (req.kind === 'questions') return s.tagQuestion;
      if (req.kind === 'mcp_ask' || req.kind === 'genui') return s.tagForm;
      if (req.kind === 'suggestion') return s.tagWorkflow;
      return s.tagAccess;
    }
    if (item.needItem.kind === 'task') return s.tagTask;
    return s.tagPermission;
  }
  if (item.kind === 'bot_delivery') return s.tagBotDelivery;
  if (item.kind === 'message' && item.inboxItem !== undefined) {
    const k = item.inboxItem.kind;
    if (k === 'hand_off') return s.tagHandOff;
    if (k === 'default_chosen') return s.tagDefaultChosen;
    if (k === 'failed') return s.tagFailed;
    return s.tagReport;
  }
  return '';
}

export function reviewItemTone(item: UnifiedReviewItem): AgentInboxTone {
  if (item.kind === 'blocking' && item.needItem !== undefined) {
    const perm = (item.needItem.request?.asks ?? item.needItem.request)?.entry?.permission;
    if (perm !== undefined && permissionRiskOf(perm) === 'destructive') {
      return 'danger';
    }
    return 'wait';
  }
  if (item.kind === 'bot_delivery') return 'info';
  if (item.kind === 'message' && item.inboxItem !== undefined) {
    return agentInboxToneOf(item.inboxItem.kind);
  }
  return 'info';
}

export function reviewItemSubtitle(item: UnifiedReviewItem, showHost: boolean): string {
  const parts: string[] = [];
  if (item.kind === 'blocking' && item.needItem !== undefined) {
    const n = item.needItem;
    if (n.botName !== undefined && n.botName.length > 0) parts.push(n.botName);
    else if (n.session !== undefined && n.session.agentName.length > 0) parts.push(n.session.agentName);
    if (n.projectName.length > 0) parts.push(n.projectName);
    else if (n.folder.length > 0) parts.push(basenameOfFolder(n.folder));
  } else if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
    const r = item.botRequest;
    const proj = r.projectName && r.projectName.length > 0
      ? r.projectName
      : (r.projectPath ? basenameOfFolder(r.projectPath) : '');
    if (proj.length > 0) parts.push(proj);
    if (r.delivery?.base !== undefined && r.delivery.base.length > 0) {
      parts.push(r.delivery.base);
    }
  } else if (item.kind === 'message' && item.inboxItem !== undefined) {
    const m = item.inboxItem;
    if (m.agentName !== undefined && m.agentName.length > 0) parts.push(m.agentName);
    else if (m.agentId !== undefined && m.agentId.length > 0) parts.push(m.agentId);
    if (m.projectPath !== undefined && m.projectPath.length > 0) {
      parts.push(basenameOfFolder(m.projectPath));
    } else if (m.taskTitle.length > 0) {
      parts.push(m.taskTitle);
    }
  }
  if (showHost && item.hostName.length > 0) parts.push(item.hostName);
  return parts.join(' · ');
}

export function reviewItemFullSessionId(item: UnifiedReviewItem): string | undefined {
  if (item.kind === 'blocking' && item.needItem !== undefined) {
    return item.needItem.sessionId;
  }
  if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
    const rawSid = item.botRequest.sessionId;
    if (rawSid === undefined || rawSid.length === 0) return undefined;
    return rawSid.includes('/') ? rawSid : `${item.hostId}/${rawSid}`;
  }
  if (item.kind === 'message' && item.inboxItem !== undefined) {
    const rawSid = item.inboxItem.sessionId;
    if (rawSid.length === 0) return undefined;
    return rawSid.includes('/') ? rawSid : `${item.hostId}/${rawSid}`;
  }
  return undefined;
}

export function reviewItemProjectPath(item: UnifiedReviewItem): string {
  if (item.kind === 'blocking' && item.needItem !== undefined) {
    return item.needItem.folder;
  }
  if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
    return item.botRequest.projectPath ?? '';
  }
  if (item.kind === 'message' && item.inboxItem !== undefined) {
    return item.inboxItem.projectPath ?? '';
  }
  return '';
}

export function reviewItemArtifacts(item: UnifiedReviewItem, store: AppStore): AgentInboxArtifact[] {
  const out: AgentInboxArtifact[] = [];
  const seen = new Set<string>();
  const pushArt = (id: string, title: string, kind?: string, version?: number): void => {
    if (id.length === 0 || seen.has(id)) return;
    seen.add(id);
    const art: AgentInboxArtifact = { id, title: title.length > 0 ? title : id };
    if (kind !== undefined) art.kind = kind;
    if (version !== undefined) art.version = version;
    out.push(art);
  };
  if (item.kind === 'message' && item.inboxItem !== undefined) {
    const arts = item.inboxItem.artifacts ?? [];
    for (let i = 0; i < arts.length; i++) {
      pushArt(arts[i].id, arts[i].title, arts[i].kind, arts[i].version);
    }
    const doneArts = item.inboxItem.done?.artifacts ?? [];
    for (let i = 0; i < doneArts.length; i++) {
      pushArt(doneArts[i].id, doneArts[i].title, doneArts[i].kind, doneArts[i].version);
    }
  }
  const fullSid = reviewItemFullSessionId(item);
  if (fullSid !== undefined) {
    const outputs = store.sessionOutputsFor(item.hostId, fullSid);
    const outArts = outputs?.artifacts ?? [];
    for (let i = 0; i < outArts.length; i++) {
      pushArt(outArts[i].id, outArts[i].title);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Panorama Live Jobs, Recent Deliveries, & Resolved History Builders
// ---------------------------------------------------------------------------

export function buildPanoramaLiveJobs(
  store: AppStore,
  hostScope: string | null,
  lang: AppLanguage,
): PanoramaLiveJob[] {
  const s = overviewStrings(lang);
  const out: PanoramaLiveJob[] = [];
  const allowHost = (hid: string): boolean => hostScope === null || hid === hostScope;
  const seenSessionIds = botWorkAskedInChats(store.bots, store.botRequests, store.botSessions);
  const botMap = new Map<string, BotView>();
  for (let i = 0; i < store.bots.length; i++) {
    const b = store.bots[i];
    botMap.set(`${b.hostId}/${b.id}`, b);
  }
  const sessionById = new Map<string, SessionSummary>();
  for (let i = 0; i < store.sessions.length; i++) {
    sessionById.set(store.sessions[i].id, store.sessions[i]);
  }
  for (let i = 0; i < store.botSessions.length; i++) {
    sessionById.set(store.botSessions[i].id, store.botSessions[i]);
  }

  // 1. Active Bot dispatches (running / queued / received), scoped and deduplicated by target computer.
  for (let i = 0; i < store.botRequests.length; i++) {
    const req = store.botRequests[i];
    if (req.archivedAt !== undefined) continue;
    if (req.status !== 'running' && req.status !== 'queued' && req.status !== 'received') continue;
    const targetHostId = (req.targetHostId !== undefined && req.targetHostId !== null && req.targetHostId.length > 0)
      ? req.targetHostId
      : req.hostId;
    if (!allowHost(targetHostId)) continue;
    const fullSid = req.sessionId !== undefined && req.sessionId.length > 0
      ? (req.sessionId.includes('/') ? req.sessionId : `${targetHostId}/${req.sessionId}`)
      : undefined;
    if (fullSid !== undefined && seenSessionIds.has(fullSid)) continue;
    if (fullSid !== undefined) seenSessionIds.add(fullSid);
    const pairedHome = store.hasPairedHost(req.hostId);
    const bot = pairedHome ? botMap.get(`${req.hostId}/${req.botId}`) : undefined;
    const sess = fullSid !== undefined ? sessionById.get(fullSid) : undefined;
    const waiting = sess !== undefined &&
      (sess.phase === 'needs_you' || sess.pendingRequestCount > 0 || sess.status === 'awaiting_permission');
    const state: PanoramaLiveJobState = waiting ? 'needs-you' : (req.status === 'queued' ? 'queued' : 'running');
    const stepText = state === 'needs-you'
      ? s.liveStatusWaiting
      : (state === 'queued' ? botV2Strings(lang).queued : s.liveStatusRunning);
    const title = req.title.trim().length > 0
      ? req.title.trim()
      : (bot !== undefined && bot.name.length > 0 ? bot.name : s.liveFilterBot);
    out.push({
      id: `botreq:${req.hostId}/${req.id}`,
      kind: 'bot',
      state,
      hostId: targetHostId,
      botHostId: pairedHome ? req.hostId : undefined,
      hostName: hostDisplayNameOf(store, targetHostId),
      title,
      projectName: req.projectName,
      agentId: req.agentId,
      agentName: store.agentDisplayName(targetHostId, req.agentId),
      botId: req.botId,
      stepText,
      doneSteps: sess?.plan?.done ?? 0,
      totalSteps: sess?.plan?.total ?? 0,
      // The dispatching computer timestamps the request even when another computer runs it.
      startedAt: store.onPhoneClock(req.hostId, req.startedAt ?? req.updatedAt),
      updatedAt: store.onPhoneClock(req.hostId, req.updatedAt),
      sessionId: fullSid,
      botRequestId: req.id,
      canStop: fullSid !== undefined && state === 'running',
    });
  }

  // 2. Running workflow tasks
  for (let i = 0; i < store.tasks.length; i++) {
    const task: TaskSummary = store.tasks[i];
    if (task.archivedAt !== undefined || task.status !== 'running') continue;
    if (!allowHost(task.hostId)) continue;
    let done = 0;
    let frontName = '';
    let frontSessionId: string | undefined;
    let frontPriority = 3;
    for (let j = 0; j < task.steps.length; j++) {
      const st = task.steps[j];
      if (st.sessionId !== undefined && st.sessionId.length > 0) {
        const fullSid = st.sessionId.includes('/') ? st.sessionId : `${task.hostId}/${st.sessionId}`;
        seenSessionIds.add(fullSid);
      }
      if (st.state === 'done') {
        done++;
        continue;
      }
      const priority = (st.state === 'needs_you' || st.state === 'error')
        ? 0
        : (st.state === 'running' ? 1 : 2);
      if (priority < frontPriority) {
        frontPriority = priority;
        frontName = st.name;
        frontSessionId = st.sessionId !== undefined && st.sessionId.length > 0
          ? (st.sessionId.includes('/') ? st.sessionId : `${task.hostId}/${st.sessionId}`)
          : undefined;
      }
    }
    const state: PanoramaLiveJobState = task.needsYou ? 'needs-you' : (task.error ? 'paused' : 'running');
    const stepText = frontName.length > 0
      ? frontName
      : (state === 'needs-you' ? s.liveStatusWaiting : (state === 'paused' ? s.liveStatusPaused : s.liveStatusRunning));
    const view = store.taskViewFor(task.hostId, task.id);
    out.push({
      id: `task:${task.hostId}/${task.id}`,
      kind: 'workflow',
      state,
      hostId: task.hostId,
      hostName: hostDisplayNameOf(store, task.hostId),
      title: task.title.trim().length > 0 ? task.title : workflowLocaleName(view, task, lang === 'zh-CN' ? 'zh-CN' : 'en'),
      projectName: task.projectName,
      agentId: 'workflow',
      agentName: task.workflowName,
      botId: '',
      stepText,
      doneSteps: done,
      totalSteps: task.steps.length,
      startedAt: store.onPhoneClock(task.hostId, task.createdAt),
      updatedAt: store.onPhoneClock(task.hostId, task.updatedAt),
      sessionId: frontSessionId,
      taskId: task.id,
      canStop: state === 'running',
    });
  }

  // 3. Active sessions & Bot sessions
  const allSessions: SessionSummary[] = store.sessions.concat(store.botSessions);
  let cachedBotHomeSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
  const getBotHomeSnapshots = (): ReadonlyArray<BotHomeHostSnapshot> => {
    if (cachedBotHomeSnapshots === undefined) {
      cachedBotHomeSnapshots = store.botHomeHostSnapshots();
    }
    return cachedBotHomeSnapshots;
  };
  for (let i = 0; i < allSessions.length; i++) {
    const sess = allSessions[i];
    if (sess.archivedAt !== undefined) continue;
    if (!allowHost(sess.hostId)) continue;
    if (seenSessionIds.has(sess.id)) continue;
    const waiting = sess.phase === 'needs_you' || sess.pendingRequestCount > 0 || sess.status === 'awaiting_permission';
    const running = isSessionAtWork(sess);
    const paused = !waiting && !running && (sess.lastTurnReason === 'interrupted' || sess.lastTurn?.reason === 'interrupted');
    if (!waiting && !running && !paused) continue;
    seenSessionIds.add(sess.id);

    const isBot = sess.origin === 'bot_work' || sess.origin === 'bot_main' || sess.bot !== undefined;
    const botId = sess.bot?.botId ?? '';
    const resolvedBotHomeHostId = sess.bot !== undefined
      ? store.resolveBotHomeHost(sess.hostId, sess.bot, getBotHomeSnapshots)
      : sess.hostId;
    const botHomeHostId = sess.bot !== undefined && store.hasPairedHost(resolvedBotHomeHostId)
      ? resolvedBotHomeHostId
      : undefined;
    const resolvedBot = botHomeHostId !== undefined && botId.length > 0
      ? store.botById(botHomeHostId, botId)
      : undefined;
    const botName = resolvedBot?.name ?? sess.bot?.botName ?? '';
    const baseTitle = sess.title.trim().length > 0 ? sess.title.trim() : sess.agentName;
    const title = isBot && botName.length > 0 && !baseTitle.startsWith(botName)
      ? `${botName} · ${baseTitle}`
      : baseTitle;
    const state: PanoramaLiveJobState = waiting ? 'needs-you' : (running ? 'running' : 'paused');
    const stepText = waiting
      ? s.liveStatusWaiting
      : (sess.status === 'starting' ? s.liveStatusStarting : (paused ? s.liveStatusPaused : s.liveStatusRunning));

    out.push({
      id: `session:${sess.id}`,
      kind: isBot ? 'bot' : 'session',
      state,
      hostId: sess.hostId,
      botHostId: isBot ? botHomeHostId : undefined,
      hostName: hostDisplayNameOf(store, sess.hostId),
      title,
      projectName: sess.projectName,
      agentId: sess.agentId,
      agentName: sess.agentName,
      botId,
      stepText,
      doneSteps: sess.plan?.done ?? 0,
      totalSteps: sess.plan?.total ?? 0,
      startedAt: store.onPhoneClock(sess.hostId, sess.startedAt ?? sess.updatedAt),
      updatedAt: store.onPhoneClock(sess.hostId, sess.updatedAt),
      sessionId: sess.id,
      canStop: running,
    });
  }

  // 3. Running routines not already represented by session
  for (let i = 0; i < store.routines.length; i++) {
    const routine: Routine = store.routines[i];
    if (!allowHost(routine.hostId)) continue;
    const run = routine.activeRun;
    if (run === undefined || !isRunActive(run.status)) continue;
    const fullSid = run.sessionId !== undefined && run.sessionId.length > 0
      ? (run.sessionId.includes('/') ? run.sessionId : `${routine.hostId}/${run.sessionId}`)
      : undefined;
    if (fullSid !== undefined && seenSessionIds.has(fullSid)) continue;
    const state: PanoramaLiveJobState = run.status === 'waiting'
      ? 'needs-you'
      : (run.status === 'queued' ? 'queued' : 'running');
    out.push({
      id: `routine:${routine.hostId}/${routine.id}:${run.id}`,
      kind: 'routine',
      state,
      hostId: routine.hostId,
      hostName: hostDisplayNameOf(store, routine.hostId),
      title: routine.name.trim().length > 0 ? routine.name.trim() : routine.id,
      projectName: routine.projectPath ? basenameOfFolder(routine.projectPath) : '',
      agentId: routine.agentId,
      agentName: store.agentDisplayName(routine.hostId, routine.agentId),
      botId: routine.botId ?? '',
      stepText: run.status === 'starting'
        ? s.liveStatusStarting
        : (state === 'needs-you' ? s.liveStatusWaiting : (state === 'queued' ? botV2Strings(lang).queued : s.liveStatusRunning)),
      doneSteps: 0,
      totalSteps: 0,
      startedAt: store.onPhoneClock(routine.hostId, run.startedAt ?? routine.updatedAt),
      updatedAt: store.onPhoneClock(routine.hostId, Math.max(run.startedAt ?? 0, routine.updatedAt)),
      sessionId: fullSid,
      routineId: routine.id,
      routineRunId: run.id,
      canStop: true,
    });
  }

  const rankOf = (st: PanoramaLiveJobState): number => (
    st === 'needs-you' ? 0 : (st === 'running' ? 1 : (st === 'queued' ? 2 : 3))
  );
  out.sort((a: PanoramaLiveJob, b: PanoramaLiveJob): number => {
    const ra = rankOf(a.state);
    const rb = rankOf(b.state);
    if (ra !== rb) return ra - rb;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return out;
}

export function buildPanoramaDeliveries(
  store: AppStore,
  hostScope: string | null,
  nowMs: number,
  lang: AppLanguage,
): PanoramaDeliveryRow[] {
  const s = overviewStrings(lang);
  const cutoff = nowMs - DAY_MS;
  const rows: PanoramaDeliveryRow[] = [];
  const seenPrUrls = new Set<string>();
  const allowHost = (hid: string): boolean => hostScope === null || hid === hostScope;

  // 1. PRs from sessions updated in the last 24h
  const allSessions = store.sessions.concat(store.subSessions).concat(store.botSessions);
  for (let i = 0; i < allSessions.length; i++) {
    const sess = allSessions[i];
    if (sess.archivedAt !== undefined || sess.updatedAt < cutoff) continue;
    if (!allowHost(sess.hostId)) continue;
    if (sess.prs !== undefined && sess.prs.length > 0) {
      for (let j = 0; j < sess.prs.length; j++) {
        const pr = sess.prs[j];
        if (seenPrUrls.has(pr.url)) continue;
        seenPrUrls.add(pr.url);
        const state: PanoramaDeliveryState =
          pr.state === 'merged' ? 'merged' : (pr.state === 'draft' ? 'draft' : 'open');
        rows.push({
          key: `pr:${pr.url}`,
          kind: 'pr',
          state,
          hostId: sess.hostId,
          hostName: hostDisplayNameOf(store, sess.hostId),
          title: sess.title.trim().length > 0 ? sess.title.trim() : `${pr.repo} #${pr.number}`,
          repoLabel: pr.repo.length > 0 ? pr.repo : sess.projectName,
          numberLabel: `#${pr.number}`,
          statsLabel: '',
          failing: pr.failing === true,
          at: sess.updatedAt,
          url: pr.url,
          sessionId: sess.id,
        });
      }
    } else if (sess.pr !== undefined && !seenPrUrls.has(sess.pr.url)) {
      const pr = sess.pr;
      seenPrUrls.add(pr.url);
      const state: PanoramaDeliveryState =
        pr.state === 'merged' ? 'merged' : (pr.state === 'draft' ? 'draft' : 'open');
      rows.push({
        key: `pr:${pr.url}`,
        kind: 'pr',
        state,
        hostId: sess.hostId,
        hostName: hostDisplayNameOf(store, sess.hostId),
        title: sess.title.trim().length > 0 ? sess.title.trim() : `${sess.projectName} #${pr.number}`,
        repoLabel: sess.projectName,
        numberLabel: `#${pr.number}`,
        statsLabel: '',
        failing: false,
        at: sess.updatedAt,
        url: pr.url,
        sessionId: sess.id,
      });
    }
  }

  // 2. Completed workflow tasks in the last 24h
  for (let i = 0; i < store.tasks.length; i++) {
    const task = store.tasks[i];
    if (task.archivedAt !== undefined || task.status !== 'done' || task.updatedAt < cutoff) continue;
    if (!allowHost(task.hostId)) continue;
    rows.push({
      key: `task:${task.hostId}/${task.id}`,
      kind: 'task',
      state: 'done',
      hostId: task.hostId,
      hostName: hostDisplayNameOf(store, task.hostId),
      title: task.title,
      repoLabel: task.workflowName.length > 0 ? task.workflowName : task.projectName,
      numberLabel: '',
      statsLabel: s.deliveryTaskDone,
      failing: false,
      at: task.updatedAt,
      taskId: task.id,
    });
  }

  // 3. Completed Bot deliveries in the last 24h (excluding worktrees still pending decision)
  for (let i = 0; i < store.botRequests.length; i++) {
    const req = store.botRequests[i];
    if (req.archivedAt !== undefined || req.status !== 'delivered') continue;
    if (isPendingBotWorktreeDelivery(req)) continue;
    const at = req.delivery?.reportedAt ?? req.endedAt ?? req.updatedAt;
    if (at < cutoff) continue;
    const target = req.targetHostId;
    const hid: string = target !== undefined && target !== null && target.length > 0 ? target : req.hostId;
    if (!allowHost(hid)) continue;
    const prNum = botDeliveryPrNumber(req.delivery);
    const merged = isBotDeliveryMerged(req.delivery);
    const statsLabel = req.delivery !== undefined && (req.delivery.added !== undefined || req.delivery.removed !== undefined)
      ? `+${req.delivery.added ?? 0} −${req.delivery.removed ?? 0}`
      : s.deliveryBotDone;
    rows.push({
      key: `bot:${hid}/${req.id}`,
      kind: 'bot',
      state: merged ? 'merged' : (prNum !== undefined ? 'open' : 'done'),
      hostId: hid,
      hostName: hostDisplayNameOf(store, hid),
      title: req.delivery?.summary && req.delivery.summary.length > 0 ? req.delivery.summary : req.title,
      repoLabel: req.projectName && req.projectName.length > 0 ? req.projectName : basenameOfFolder(req.projectPath ?? ''),
      numberLabel: prNum !== undefined ? `#${prNum}` : '',
      statsLabel,
      failing: false,
      at,
      botId: req.botId,
      sessionId: req.sessionId !== undefined && req.sessionId.length > 0
        ? (req.sessionId.includes('/') ? req.sessionId : `${hid}/${req.sessionId}`)
        : undefined,
    });
  }

  rows.sort((a: PanoramaDeliveryRow, b: PanoramaDeliveryRow): number => b.at - a.at);
  return rows.length > 8 ? rows.slice(0, 8) : rows;
}

export function buildPanoramaRecentArtifacts(
  store: AppStore,
  hostScope: string | null,
  nowMs: number,
): ArtifactSummary[] {
  const cutoff = nowMs - DAY_MS;
  const out: ArtifactSummary[] = [];
  for (let i = 0; i < store.artifacts.length; i++) {
    const art = store.artifacts[i];
    if (hostScope !== null && art.hostId !== hostScope) continue;
    if (art.updatedAt < cutoff) continue;
    out.push(art);
  }
  out.sort((a: ArtifactSummary, b: ArtifactSummary): number => b.updatedAt - a.updatedAt);
  return out.length > 8 ? out.slice(0, 8) : out;
}

export function buildOverviewResolvedEntries(
  store: AppStore,
  hostScope: string | null,
  lang: AppLanguage,
  teamRows: TeamHandledRow[] = [],
): OverviewResolvedEntry[] {
  const zh = lang === 'zh-CN';
  const entries: OverviewResolvedEntry[] = [];

  // 1. Completed `agentInbox` messages
  const doneMsgs = store.doneAgentInboxItems(hostScope);
  for (let i = 0; i < doneMsgs.length; i++) {
    const scoped = doneMsgs[i];
    const msg = scoped.item;
    const done = msg.done;
    const outcomeLabel = done?.label && done.label.length > 0
      ? done.label
      : defaultAgentInboxAnswerLabel(msg, done?.answer ?? 'archive', zh);
    const note = done !== undefined && typeof done.answer !== 'string' && done.answer.text !== undefined
      ? done.answer.text
      : (done?.outcome ?? '');
    const fullSid = msg.sessionId.length > 0
      ? (msg.sessionId.includes('/') ? msg.sessionId : `${scoped.hostId}/${msg.sessionId}`)
      : undefined;
    entries.push({
      key: `msg:${scoped.key}`,
      kind: 'message',
      hostId: scoped.hostId,
      hostName: hostDisplayNameOf(store, scoped.hostId),
      title: msg.title,
      outcomeLabel,
      declined: done?.answer === 'decline',
      at: agentInboxDoneAt(msg),
      agentId: msg.agentId ?? '',
      agentName: msg.agentName ?? '',
      botId: msg.botId ?? '',
      projectName: msg.projectPath ? basenameOfFolder(msg.projectPath) : msg.taskTitle,
      note,
      sessionId: fullSid,
      taskId: msg.taskId,
      inboxItem: msg,
    });
  }

  // 2. Session-local resolved blocking requests & Bot worktree deliveries
  const records = store.overviewResolvedRecords;
  for (let i = 0; i < records.length; i++) {
    const rec: OverviewResolvedRecord = records[i];
    if (hostScope !== null && rec.hostId !== hostScope) continue;
    entries.push({
      key: `blk:${rec.key}`,
      kind: 'blocking',
      hostId: rec.hostId,
      hostName: rec.hostName,
      title: rec.title,
      outcomeLabel: rec.answerLabel,
      declined: rec.declined,
      at: rec.at,
      agentId: rec.agentId ?? '',
      agentName: rec.agentName ?? '',
      botId: rec.botId ?? '',
      projectName: rec.projectName,
      note: rec.note ?? '',
      sessionId: rec.sessionId,
      taskId: rec.taskId,
    });
  }

  // 3. Devices that were let into a team, which are on no computer
  for (const row of teamRows) {
    entries.push({
      key: `team:${JSON.stringify(row)}`,
      kind: 'team',
      hostId: '',
      hostName: '',
      title: row.title,
      outcomeLabel: '',
      declined: false,
      at: row.at,
      agentId: '',
      agentName: '',
      botId: '',
      projectName: '',
      note: '',
      teamRow: row,
    });
  }

  entries.sort((a: OverviewResolvedEntry, b: OverviewResolvedEntry): number => b.at - a.at);
  return entries;
}
