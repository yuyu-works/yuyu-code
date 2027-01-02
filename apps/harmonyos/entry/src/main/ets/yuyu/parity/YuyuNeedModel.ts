import { overviewAnswerMatches, permissionAnswerKey, permissionToVerify } from '../../../../../../yuyu_kit/src/main/ets/index';
import type { AgentInboxAnswer, AgentInboxItem, InboxSenderThread, OpenRequest } from '../../../../../../yuyu_kit/src/main/ets/index';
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

function lenPrefixed(value: string | undefined): string {
  if (value === undefined) return '-:';
  return `${value.length}:${value}`;
}

function encodeInboxAnswer(answer: AgentInboxAnswer | undefined): string {
  if (answer === undefined) return '-:';
  if (typeof answer === 'string') return `s:${lenPrefixed(answer)}`;
  return `r:${lenPrefixed(answer.option)}:${lenPrefixed(answer.text)}`;
}

/**
 * Compact revision key for an inbox sender thread covering every field rendered in YuyuNeedPage
 * or read by click, selection, and sender-action handlers.
 */
export function inboxThreadRevision(thread: InboxSenderThread): string {
  const parts: string[] = [
    thread.id,
    thread.hostId,
    thread.sender.kind,
    thread.sender.id,
    thread.latest.id,
    thread.isMuted ? '1' : '0',
    thread.supportsSenderActions ? '1' : '0',
    thread.hasWaitingHandOff ? '1' : '0',
    thread.waitingHandOff?.id ?? '',
    thread.hasUnread ? '1' : '0',
    thread.isUnreadFailure ? '1' : '0',
    `${thread.sortTimestamp}`,
    `${thread.allItems.length}`,
  ];
  for (let i = 0; i < thread.allItems.length; i++) {
    const item = thread.allItems[i];
    const done = item.done;
    parts.push(
      item.id,
      item.unread ? '1' : '0',
      `${item.createdAt}`,
      `${item.updatedAt}`,
      item.kind,
      item.status,
      done !== undefined ? `${done.at}:${encodeInboxAnswer(done.answer)}:${lenPrefixed(done.label)}:${lenPrefixed(done.outcome)}` : '',
      item.laterAt !== undefined ? `${item.laterAt}` : '',
      `${item.options?.length ?? 0}`,
      lenPrefixed(item.title),
      item.sessionId,
      lenPrefixed(item.taskTitle),
      item.agentName ?? '',
      item.agentId ?? '',
      item.botId ?? '',
      lenPrefixed(item.notDone),
      item.sessionArchived === true ? '1' : '0',
      item.wasArchived === true ? '1' : '0',
      item.autoArchiveSummary === true ? '1' : '0',
    );
  }
  return parts.join('\u0001');
}

function sameNeedHost(a: NeedHost, b: NeedHost): boolean {
  return a.id === b.id && a.name === b.name && a.online === b.online && a.loaded === b.loaded;
}

function sameTeamOverviewRow(a: TeamOverviewRow, b: TeamOverviewRow): boolean {
  return a.teamId === b.teamId &&
    a.requestId === b.requestId &&
    a.kind === b.kind &&
    a.person === b.person &&
    a.isMine === b.isMine &&
    a.title === b.title &&
    a.detail === b.detail &&
    a.askedAt === b.askedAt;
}

function sameNeedReview(a: NeedReview, b: NeedReview): boolean {
  return a.hostId === b.hostId &&
    a.key === b.key &&
    a.kind === b.kind &&
    a.title === b.title &&
    a.detail === b.detail &&
    a.at === b.at &&
    a.revision === b.revision &&
    a.unread === b.unread &&
    a.messageId === b.messageId &&
    a.status === b.status &&
    a.danger === b.danger;
}

/** Field-by-field NeedView equality that exits on the first mismatch without allocating strings. */
export function sameNeedView(a: NeedView, b: NeedView): boolean {
  if (a === b) return true;
  if (a.empty !== b.empty) return false;
  if (a.unreadHosts.length !== b.unreadHosts.length) return false;
  if (a.notes.length !== b.notes.length) return false;
  if (a.teams.length !== b.teams.length) return false;
  if (a.waiting.length !== b.waiting.length) return false;
  if (a.messages.length !== b.messages.length) return false;
  for (let i = 0; i < a.unreadHosts.length; i++) {
    if (a.unreadHosts[i] !== b.unreadHosts[i]) return false;
  }
  for (let i = 0; i < a.notes.length; i++) {
    if (a.notes[i].state !== b.notes[i].state || !sameNeedHost(a.notes[i].host, b.notes[i].host)) return false;
  }
  for (let i = 0; i < a.teams.length; i++) {
    if (!sameTeamOverviewRow(a.teams[i], b.teams[i])) return false;
  }
  for (let i = 0; i < a.waiting.length; i++) {
    if (!sameNeedReview(a.waiting[i], b.waiting[i])) return false;
  }
  for (let i = 0; i < a.messages.length; i++) {
    if (!sameNeedReview(a.messages[i], b.messages[i])) return false;
  }
  return true;
}
