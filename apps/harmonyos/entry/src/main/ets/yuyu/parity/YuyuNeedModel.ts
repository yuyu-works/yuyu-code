import {
  groupResolvedByDay, overviewAnswerMatches, permissionAnswerKey, permissionToVerify, resolveBatchPermissionTarget,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { OpenRequest, OverviewDoneDayGroup } from '../../../../../../yuyu_kit/src/main/ets/index';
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
  batchEligible: boolean;
  unread: boolean;
  need?: NeedItem;
  messageId?: string;
}

export interface NeedJob extends NeedLine {
  state: 'running' | 'paused' | 'needs-you' | 'queued';
}

export interface NeedDone extends NeedLine {
  kind: 'message' | 'blocking' | 'team';
  at: number;
}

export interface NeedInput {
  hosts: NeedHost[];
  hostsUnread: boolean;
  readings: NeedRead[];
  teams: TeamOverviewRow[];
  reviews: NeedReview[];
  jobs: NeedJob[];
  done: NeedDone[];
  pending: Record<string, PendingSessionAskState>;
}

export interface NeedView {
  teams: TeamOverviewRow[];
  waiting: NeedReview[];
  messages: NeedReview[];
  running: NeedJob[];
  paused: NeedJob[];
  days: OverviewDoneDayGroup<NeedDone>[];
  handled: NeedDone[];
  batch: NeedItem[];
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
  return JSON.stringify([item.hostId, item.id, item.sessionId, item.kind, item.task?.id, item.askedAt,
    item.botHomeHostId, item.botId, requestWithoutGenUiDraft(item.request ?? activeRequest)]);
}

export function batchIdentity(item: NeedItem): string {
  const req = item.request?.asks ?? item.request;
  const permission = req?.entry?.permission;
  return JSON.stringify([item.hostId, item.id, item.sessionId, item.kind, item.askedAt, item.botId,
    item.botHomeHostId, item.request?.id, req?.entryId, permission?.resolvedOptionId, permission?.options,
    permission ? permissionToVerify(permission, permission.options[0]?.optionId ?? '') : '']);
}

// A menu item may outlive the requests that were on screen. A changed batch
// must be reviewed again. In particular a new request may reuse an entry id.
export function sameBatch(before: string[], current: NeedItem[]): boolean {
  return before.length > 1 && before.length === current.length &&
    current.every((item: NeedItem, index: number): boolean => before[index] === batchIdentity(item));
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

export function needView(input: NeedInput, now: number): NeedView {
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
  const done = input.done.filter((line: NeedDone): boolean =>
    line.kind !== 'message' || !unavailable.get(line.hostId)?.includes('agentInbox.list'));
  for (const line of done) {
    if (line.kind === 'blocking' && line.key.startsWith('blk:')) {
      const key = scopedKey(line.hostId, line.key.substring(4));
      resolved.set(key, Math.max(resolved.get(key) ?? 0, line.at));
    }
  }
  const handled = done.filter(row => row.kind === 'team');
  const history = done.filter(row => row.kind !== 'team');
  const days = groupResolvedByDay<NeedDone>(history, (line: NeedDone): number => line.at, needKey, now);
  const waiting: NeedReview[] = [];
  const messages: NeedReview[] = [];
  const batch: NeedItem[] = [];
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
    if (!item || !row.batchEligible || !online.has(row.hostId) || item.hostId !== row.hostId) continue;
    // Use the same target resolver as OverviewPage. Never turn a row without a
    // session or an actionable permission into a batch candidate.
    if (resolveBatchPermissionTarget(row.key, item.sessionId, item.request, item.hostOnline,
      'allow_once', item.kind === 'bot_work') !== undefined) batch.push(item);
  }
  const running = input.jobs.filter((job: NeedJob): boolean => job.state === 'running');
  const paused = input.jobs.filter((job: NeedJob): boolean => job.state === 'paused');
  const empty = !input.hostsUnread && notes.length === 0 && input.teams.length === 0 && waiting.length === 0 &&
    messages.length === 0 && running.length === 0 && paused.length === 0 && days.length === 0 && handled.length === 0;
  return { teams: input.teams, waiting, messages, running, paused, days, handled, batch, unreadHosts, notes, empty };
}
