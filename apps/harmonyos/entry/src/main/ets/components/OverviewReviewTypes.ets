// Host-scoped Inbox rows shared by the list, launch targets and final answer checks.
import {
  agentInboxToneOf,
  isAgentInboxDeferred,
  orderOverviewQueueItems,
  overviewAnswerMatches,
  permissionAnswerKey,
  permissionRiskOf,
  requestTakes,
  resolvedInboxSender,
} from '@yuyu/kit';
import type {
  AgentInboxArtifact,
  AgentInboxItem,
  AgentInboxSender,
  AgentInboxTone,
  BotRequest,
} from '@yuyu/kit';
import type { AppStore, OverviewResolutionTarget, OverviewResolvedRecord } from '../state/AppStore';
import type { NeedItem } from '../state/RequestStore';
import type { AppLanguage } from '../theme/Strings';
import { overviewStrings } from '../theme/OverviewStrings';
import { needCardIdentity } from '../yuyu/parity/YuyuNeedModel';
import { inboxRequestRowTitle } from './RequestCopy';

export type ReviewItemKind = 'blocking' | 'bot_delivery' | 'message';

export interface UnifiedReviewItem extends OverviewResolutionTarget {
  key: string;
  kind: ReviewItemKind;
  hostName: string;
  askedAt: number;
  deferred: boolean;
  unread: boolean;
  botName?: string;
  needItem?: NeedItem;
  botRequest?: BotRequest;
  inboxItem?: AgentInboxItem;
}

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

/** The same waiting requests and deliveries on the list and in its detail pager. */
export function buildUnifiedReviewItems(
  store: AppStore,
  hostScope: string | null,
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
      hostId: need.hostId,
      resolutionScope: store.overviewResolutionScope(need.hostId),
      hostName: need.hostName,
      askedAt: need.askedAt,
      deferred: deferredAt[need.id] !== undefined,
      unread: false,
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
      hostId: hid,
      resolutionScope: store.overviewResolutionScope(hid),
      hostName: hostDisplayNameOf(store, hid),
      askedAt: req.delivery?.reportedAt ?? req.endedAt ?? req.updatedAt,
      deferred: deferredAt[key] !== undefined,
      unread: false,
      botRequest: req,
    });
  }

  return out;
}

export function inboxBotSenderName(
  store: AppStore,
  hostId: string,
  msg: AgentInboxItem,
  sender?: AgentInboxSender,
): string {
  const resolved = sender ?? resolvedInboxSender(msg);
  if (resolved.kind !== 'bot' || resolved.id.length === 0) return '';
  const rawSid = msg.sessionId;
  const fullSid = rawSid.length === 0 ? '' : (rawSid.includes('/') ? rawSid : `${hostId}/${rawSid}`);
  const session = fullSid.length > 0 ? store.findSession(fullSid) : undefined;
  const botRef = session?.bot;
  const remoteHome = session !== undefined && botRef !== undefined && botRef.botId === resolved.id
    ? store.resolveBotHomeHost(session.hostId, botRef)
    : '';
  if (remoteHome.length === 0 || remoteHome === hostId) {
    const localName = (store.botById(hostId, resolved.id)?.name ?? '').trim();
    if (localName.length > 0) return localName;
  }
  if (session !== undefined && botRef !== undefined && botRef.botId === resolved.id) {
    const remoteName = (store.resolveBotForSession(session.hostId, botRef)?.name ?? '').trim();
    if (remoteName.length > 0) return remoteName;
    const refName = botRef.botName?.trim() ?? '';
    if (refName.length > 0) return refName;
  }
  return '';
}

export function inboxReviewItem(store: AppStore, hostId: string, msg: AgentInboxItem): UnifiedReviewItem {
  const botName = inboxBotSenderName(store, hostId, msg);
  return {
    key: inboxMessageReviewKey(hostId, msg.id), kind: 'message', hostId,
    resolutionScope: store.overviewResolutionScope(hostId), hostName: hostDisplayNameOf(store, hostId),
    askedAt: msg.createdAt, deferred: msg.laterAt !== undefined && isAgentInboxDeferred(msg, store.hostClockNow(hostId)),
    unread: msg.unread, botName: botName.length > 0 ? botName : undefined, inboxItem: msg,
  };
}

/** A host can replace the contents of an entry without changing its request ID. */
export function reviewItemAnswerId(item: UnifiedReviewItem): string {
  const need = item.needItem;
  const msg = item.inboxItem;
  const bot = item.botRequest;
  // Saving form input must not remount the card or revoke its in-flight submit.
  const request = need?.request?.kind === 'genui' || need?.request?.asks?.kind === 'genui'
    ? needCardIdentity(need) : need?.request;
  return JSON.stringify([item.hostId, item.resolutionScope, need?.sessionId, need?.botHomeHostId, need?.botId,
    request, need?.task?.id, need?.task?.createdAt, need?.task?.status,
    need?.task?.steps.map(step => [step.id, step.state, step.rounds, step.roundStartedAt]),
    bot?.hostId, bot?.id, bot?.delivery, msg?.id, msg?.sessionId, msg?.status,
    msg?.kind, msg?.renderKind, msg?.title, msg?.context, msg?.options, msg?.facts, msg?.sender, msg?.done,
    msg?.link, msg?.artifacts, msg?.suggestions, msg?.createdAt, msg?.notDone, msg?.finished]);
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
    reviewItemSubtitle(item, true), `${item.askedAt}`, `${item.deferred}`,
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
    if (perm !== undefined && (permissionRiskOf(perm) !== 'safe' || perm.clippedDetails?.length)) {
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
    if (item.botName !== undefined && item.botName.length > 0) parts.push(item.botName);
    else if (m.agentName !== undefined && m.agentName.length > 0) parts.push(m.agentName);
    else if (m.agentId !== undefined && m.agentId.length > 0) parts.push(m.agentId);
    if (m.projectPath !== undefined && m.projectPath.length > 0) {
      parts.push(basenameOfFolder(m.projectPath));
    } else if (m.taskTitle.length > 0 && m.taskTitle !== item.botName) {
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
