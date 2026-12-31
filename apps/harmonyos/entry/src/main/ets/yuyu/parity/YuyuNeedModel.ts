import { overviewAnswerMatches, permissionAnswerKey, permissionToVerify } from '../../../../../../yuyu_kit/src/main/ets/index';
import type { AgentInboxItem, InboxSenderThread, OpenRequest } from '../../../../../../yuyu_kit/src/main/ets/index';
import type { NeedItem, PendingSessionAskState } from '../../state/RequestStore';
import { withSessionChanges } from '../../state/SessionUpdates';
import type { TeamOverviewRow } from '../YuyuTeamViewText';

export interface NeedHost {
  id: string;
  name: string;
  online: boolean;
  loaded: boolean;
}

// AppStore exposes the last successful inbox read. The route also knows about
// refresh failures and methods missing on an older computer.
export interface NeedRead {
  hostId: string;
  cardVersion?: string;
  phase?: 'reading' | 'failed' | 'ready';
  missing?: string[];
}

export interface NeedNotice {
  host: NeedHost;
  state: 'offline' | 'failed' | 'reading';
}

export interface NeedLine {
  hostId: string;
  key: string;
  title: string;
  detail: string;
}

export interface NeedReview extends NeedLine {
  kind: 'blocking' | 'bot_delivery' | 'message';
  at: number;
  revision: string;
  unread: boolean;
  need?: NeedItem;
  messageId?: string;
  thread?: InboxSenderThread;
  danger?: boolean;
  status?: string;
}

export interface NeedReceipt {
  hostId: string;
  key: string;
  at: number;
}

export interface NeedInput {
  hosts: NeedHost[];
  hostsUnread: boolean;
  readings: NeedRead[];
  teams: TeamOverviewRow[];
  reviews: NeedReview[];
  done: NeedReceipt[];
  pending: Record<string, PendingSessionAskState>;
}

export interface NeedView {
  teams: TeamOverviewRow[];
  waiting: NeedReview[];
  messages: NeedReview[];
  unreadHosts: string[];
  notes: NeedNotice[];
  empty: boolean;
}

function scopedKey(hostId: string, key: string): string {
  return hostId.length + ':' + hostId + key;
}

export function needKey(line: NeedLine): string {
  return scopedKey(line.hostId, line.key);
}

// Clock samples advance between displaying a menu and acting on it. Keep the derived waiting state.
export function inboxThreadRevision(thread: InboxSenderThread): string {
  return JSON.stringify(withSessionChanges(thread, { hostNow: undefined }));
}

// Only a Bot with no outstanding action can go straight to chat.
export function inboxRowDetail(thread: InboxSenderThread): AgentInboxItem | undefined {
  const action = thread.waitingHandOff ?? thread.allItems.find(msg =>
    msg.status === 'open' && (msg.options?.length ?? 0) > 0 &&
    (msg.kind === 'default_chosen' || msg.kind === 'failed' || msg.kind === 'report'));
  if (action) return action;
  if (thread.sender.kind === 'bot' && !thread.allItems.some(msg => msg.kind === 'hand_off' && msg.status === 'open')) {
    return undefined;
  }
  return thread.latest;
}

export function inboxReadTarget(thread: InboxSenderThread, item: AgentInboxItem): InboxSenderThread {
  return withSessionChanges(thread, { latest: item, earlier: [], allItems: [item] });
}

function requestWithoutGenUiDraft(request: OpenRequest | undefined): OpenRequest | undefined {
  if (request === undefined) return undefined;
  let entry = request.entry;
  if (entry !== undefined && entry.genUi !== undefined) {
    entry = withSessionChanges(entry, {
      genUi: withSessionChanges(entry.genUi, { stateJson: '' }),
    });
  }
  const asks = request.asks !== undefined ? requestWithoutGenUiDraft(request.asks) : undefined;
  if (entry === request.entry && asks === request.asks) return request;
  if (entry !== request.entry && asks !== request.asks) return withSessionChanges(request, { entry, asks });
  return entry !== request.entry ? withSessionChanges(request, { entry }) : withSessionChanges(request, { asks });
}

// Rebuild the card whenever its send check would reject a replacement.
export function needCardIdentity(item: NeedItem, activeRequest?: OpenRequest): string {
  return JSON.stringify([item.hostId, item.id, item.sessionId, item.kind, item.task?.id, item.task?.updatedAt, item.askedAt,
    item.botHomeHostId, item.botId, requestWithoutGenUiDraft(item.request ?? activeRequest)]);
}

export function batchIdentity(item: NeedItem): string {
  const req = item.request?.asks ?? item.request;
  const permission = req?.entry?.permission;
  return JSON.stringify([item.hostId, item.id, item.sessionId, item.kind, item.askedAt, item.botId,
    item.botHomeHostId, item.request?.id, req?.entryId, permission?.resolvedOptionId, permission?.options,
    permission ? permissionToVerify(permission, permission.options[0]?.optionId ?? '') : '']);
}

function answered(row: NeedReview, pending: Record<string, PendingSessionAskState>, done: Map<string, number>): boolean {
  const item = row.need;
  const key = permissionAnswerKey(item?.sessionId, item?.request);
  if (item?.sessionId) {
    const state = pending[item.sessionId];
    if (item.request && state?.answeredRequestIds?.includes(key ?? item.request.id)) return true;
    if (state?.answeredHere) return true;
  }
  return overviewAnswerMatches(item?.sessionId, item?.request, row.key, row.at,
    (id: string): number | undefined => done.get(scopedKey(row.hostId, id)));
}

export function needView(input: NeedInput): NeedView {
  const notes: NeedNotice[] = [];
  const online = new Set<string>();
  const unavailable = new Map<string, string[]>();
  for (const host of input.hosts) {
    const result = input.readings.find((r: NeedRead): boolean => r.hostId === host.id);
    const missing = result?.missing ?? [];
    unavailable.set(host.id, missing);
    const loaded = host.loaded || missing.includes('agentInbox.list');
    const phase = result?.phase ?? (loaded ? 'ready' : 'reading');
    if (!host.online) notes.push({ host, state: 'offline' });
    else if (phase !== 'ready') notes.push({ host, state: phase });
    else online.add(host.id);
  }

  const resolved = new Map<string, number>();
  for (const line of input.done) {
    const key = scopedKey(line.hostId, line.key);
    resolved.set(key, Math.max(resolved.get(key) ?? 0, line.at));
  }
  const waiting: NeedReview[] = [];
  const messages: NeedReview[] = [];
  const unreadHosts: string[] = [];
  for (const row of input.reviews) {
    const missing = unavailable.get(row.hostId) ?? [];
    if (row.kind === 'message') {
      if (missing.includes('agentInbox.list')) continue;
      messages.push(row);
      if (row.unread && online.has(row.hostId) && !missing.includes('agentInbox.markAllRead') &&
        !unreadHosts.includes(row.hostId)) unreadHosts.push(row.hostId);
      continue;
    }
    const item = row.need;
    if (item?.sessionId && missing.includes('sessions.requests')) continue;
    if (answered(row, input.pending, resolved)) continue;
    waiting.push(row);
  }
  const empty = !input.hostsUnread && notes.length === 0 && input.teams.length === 0 && waiting.length === 0 &&
    messages.length === 0;
  return { teams: input.teams, waiting, messages, unreadHosts, notes, empty };
}

export interface InboxTarget {
  hostId: string;
  key: string;
}

export interface InboxCandidate extends InboxTarget {
  aliases: string[];
}

// Older notifications carry only a request or session ID. Never guess between computers,
// between two requests on a session, or between a message and a waiting request.
export function resolveInboxTarget(hostId: string, id: string, candidates: InboxCandidate[]): InboxTarget | null | undefined {
  if (!id) return undefined;
  const rows = candidates.filter(row => !hostId || hostId === row.hostId);
  const exact = rows.filter(row => row.key === id);
  const matches = exact.length ? exact : rows.filter(row => row.aliases.includes(id));
  // A missing request can still arrive. An ambiguous link must instead return to the list.
  if (matches.length === 0) return undefined;
  if (matches.length > 1) return null;
  return { hostId: matches[0].hostId, key: matches[0].key };
}
