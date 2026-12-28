// Pure Bot task bucketing, retry grouping, not-done dock summaries, and 7-day history grouping,
// ported 1:1 from Kettu for iOS (BotTaskHelpers.swift, PR #138) and BotTypes.swift (groupedAttempts).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no Node/DOM globals).

import {
  botRequestGroupTaskId,
  botRequestQueueOrderKey,
  isBotRequestTerminal,
  isBotRequestWorking,
} from './BotModels';
import type { BotContactSubtitle, BotRequest, BotView } from './BotModels';
import { botDeliveryAwaitsAction } from './BotModelsV2';

/** Coarse failure reason bucket used to summarize not-done jobs in the bottom dock bar. */
export type BotNotDoneCategory =
  | 'usageLimit'
  | 'worktree'
  | 'auth'
  | 'api'
  | 'timeout'
  | 'expired'
  | 'failed';

export const BOT_NOT_DONE_CATEGORIES: BotNotDoneCategory[] = [
  'usageLimit',
  'worktree',
  'auth',
  'api',
  'timeout',
  'expired',
  'failed',
];

export interface BotNotDoneBucket {
  category: BotNotDoneCategory;
  count: number;
}

export interface BotGroupedAttempts {
  rows: BotRequest[];
  earlier: Record<string, BotRequest[]>;
}

/** Live sections computed for the Bot Tasks view, aligned with desktop `botTaskLists` & iOS `BotTaskSections`. */
export interface BotTaskSections {
  needsYou: BotRequest[];
  running: BotRequest[];
  queued: BotRequest[];
  waitingHost: BotRequest[];
  notDone: BotRequest[];
  todayDone: BotRequest[];
  /** Count of requests that ended in the last 7 days (including archived ones). */
  weekCount: number;
}

export interface BotDoneDaySection {
  dayStartMs: number;
  requests: BotRequest[];
}

export interface BotDoneChatSection {
  id: string;
  title: string;
  requests: BotRequest[];
}

export interface BotResolvedChatInfo {
  id: string;
  title: string;
}

const USAGE_LIMIT_RE: RegExp =
  /usage limit|rate limit|quota|too many requests|\b429\b|billing|credit balance|limit has been reached|hit your .*limit/i;
const WORKTREE_RE: RegExp =
  /git worktree|worktree|branch .* already|already checked out|preparing worktree/i;
const AUTH_RE: RegExp =
  /unauthorized|invalid api key|authentication|not logged in|sign in|login required|\b401\b|\b403\b|permission denied/i;
const API_RE: RegExp =
  /badrequesterror|openaiexception|anthropicerror|apierror|econnrefused|etimedout|enotfound|network error|fetch failed|status code 5\d\d|\b50[0234]\b|bad request|invalid_request_error/i;
const TIMEOUT_RE: RegExp = /timed?\s*out|timeout|deadline exceeded/i;

const SEVEN_DAYS_MS: number = 7 * 24 * 60 * 60 * 1000;

export interface BotContactSubtitleLabels {
  needsApproval: string;
  working: string;
  waitingHost: string;
  failed: string;
  paused: string;
  ready: string;
}

/** Whether `request` failed, still counts as the result of its task, and was not seen yet. */
export function isUnseenBotFailure(request: BotRequest): boolean {
  return request.status === 'failed'
    && request.failureSeen === false
    && (request.supersededBy === undefined || request.supersededBy.length === 0);
}

/** Whether two millisecond timestamps fall on the same local calendar day. */
export function isSameLocalDay(aMs: number, bMs: number): boolean {
  const da = new Date(aMs);
  const db = new Date(bMs);
  return da.getFullYear() === db.getFullYear()
    && da.getMonth() === db.getMonth()
    && da.getDate() === db.getDate();
}

/**
 * Resolves a Bot row's second-line status subtitle.
 * Shows the red `[Failed]` line only while a failure is unseen (`failureSeen === false`),
 * happened today in the device's local timezone, and has no newer finished (`delivered`) work.
 * Older hosts that omit `failureSeen` are treated as seen.
 */
export function resolveBotContactSubtitle(
  bot: BotView,
  requests: BotRequest[],
  labels: BotContactSubtitleLabels,
  nowMs: number = Date.now(),
): BotContactSubtitle {
  const rows = groupBotRequestAttempts(requests).rows;
  const activeRows = rows
    .filter((r: BotRequest): boolean =>
      r.archivedAt === undefined && (r.supersededBy === undefined || r.supersededBy.length === 0))
    .sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);

  const waiting = activeRows.find((r: BotRequest): boolean => r.status === 'waiting_user');
  if (waiting !== undefined) {
    const detail = waiting.projectName.length === 0 ? waiting.title : `${waiting.projectName} · ${waiting.title}`;
    return { prefix: labels.needsApproval, text: detail, attention: true };
  }
  const running = activeRows.find((r: BotRequest): boolean => isBotRequestWorking(r.status));
  if (running !== undefined) {
    const detail = running.projectName.length === 0 ? running.title : `${running.projectName} · ${running.title}`;
    return { prefix: labels.working, text: detail, attention: false };
  }
  const pending = activeRows.find((r: BotRequest): boolean => r.status === 'waiting_host');
  if (pending !== undefined) {
    const detail = pending.targetHostName.length === 0 ? pending.title : `${pending.targetHostName} · ${pending.title}`;
    return { prefix: labels.waitingHost, text: detail, attention: false };
  }

  let latestDeliveredAt = -Infinity;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.status === 'delivered' && (r.supersededBy === undefined || r.supersededBy.length === 0)) {
      const at = botRequestEndTimestampMs(r);
      if (at > latestDeliveredAt) latestDeliveredAt = at;
    }
  }

  const failed = activeRows.find((r: BotRequest): boolean => {
    if (!isUnseenBotFailure(r)) return false;
    const at = botRequestEndTimestampMs(r);
    return isSameLocalDay(at, nowMs) && at >= latestDeliveredAt;
  });
  if (failed !== undefined) {
    const text = failed.error !== undefined && failed.error.length > 0 ? failed.error : failed.title;
    if (text.length > 0) {
      return { prefix: labels.failed, text, attention: true };
    }
  }

  const latest = activeRows[0];
  if (latest !== undefined) {
    if (latest.summary !== undefined && latest.summary.length > 0) {
      return { prefix: null, text: latest.summary, attention: false };
    }
    if (latest.title.length > 0) {
      return { prefix: null, text: latest.title, attention: false };
    }
  }
  if (bot.paused) return { prefix: null, text: labels.paused, attention: false };
  if (bot.description.length > 0) return { prefix: null, text: bot.description, attention: false };
  if (bot.handle.length > 0) return { prefix: null, text: `@${bot.handle}`, attention: false };
  return { prefix: null, text: labels.ready, attention: false };
}

export function localStartOfDayMs(timestampMs: number): number {
  const d = new Date(timestampMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function utcStartOfDayMs(timestampMs: number): number {
  const d = new Date(timestampMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Collapses multiple retry attempts of the same task: keeps the latest attempt in `rows` and
 * stores superseded earlier attempts under `earlier[latest.id]` (descending by `attempt`).
 */
export function groupBotRequestAttempts(requests: BotRequest[]): BotGroupedAttempts {
  const byTask: Map<string, BotRequest[]> = new Map();
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    const key = botRequestGroupTaskId(req);
    const list = byTask.get(key);
    if (list !== undefined) {
      list.push(req);
    } else {
      byTask.set(key, [req]);
    }
  }
  const rows: BotRequest[] = [];
  const earlier: Record<string, BotRequest[]> = {};
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    const group = byTask.get(botRequestGroupTaskId(req));
    if (group === undefined || group.length === 0) continue;
    let latest: BotRequest = group[group.length - 1];
    for (let j = 0; j < group.length; j++) {
      if (group[j].supersededBy === undefined) {
        latest = group[j];
        break;
      }
    }
    if (latest.id !== req.id) continue;
    rows.push(req);
    const rest: BotRequest[] = [];
    for (let j = 0; j < group.length; j++) {
      if (group[j].id !== latest.id) {
        rest.push(group[j]);
      }
    }
    rest.sort((a: BotRequest, b: BotRequest): number => (b.attempt ?? 1) - (a.attempt ?? 1));
    if (rest.length > 0) {
      earlier[req.id] = rest;
    }
  }
  return { rows, earlier };
}

/** Effective completion timestamp in milliseconds. */
export function botRequestEndTimestampMs(req: BotRequest): number {
  return req.endedAt ?? req.updatedAt;
}

/** True when a delivered change still waits for the user to pick an action or finish steps. */
export function botRequestAwaitsDeliveryAction(req: BotRequest): boolean {
  return botDeliveryAwaitsAction(req.delivery);
}

/** Whether this request can be dismissed from the live Tasks list without affecting active or delivery-pending jobs. */
export function botRequestCanArchive(req: BotRequest): boolean {
  if (req.archivedAt !== undefined) return false;
  if (req.status === 'delivered' && botRequestAwaitsDeliveryAction(req)) return false;
  return isBotRequestTerminal(req.status) || req.status === 'approval_timeout';
}

/** Collapses a raw error string into a single compact line suitable for list rows. */
export function botRequestOneLineError(req: BotRequest): string | undefined {
  if (req.error === undefined) return undefined;
  const flat = req.error.split(/\s+/).filter((s: string): boolean => s.length > 0).join(' ');
  return flat.length > 0 ? flat : undefined;
}

export function interruptedRoutineId(req: BotRequest | undefined): string | undefined {
  if (req?.status !== 'failed' || req.source.kind !== 'routine' ||
    req.errorMessage?.key !== 'bot_routine_interrupted') return undefined;
  return req.source.routineId || undefined;
}

/** Classifies a not-done request into a short failure reason bucket for dock summaries. */
export function botRequestNotDoneCategory(req: BotRequest): BotNotDoneCategory | 'interrupted' {
  if (interruptedRoutineId(req)) return 'interrupted';
  if (req.status === 'approval_timeout') return 'timeout';
  if (req.status === 'expired') return 'expired';
  const text = botRequestOneLineError(req);
  if (text !== undefined) {
    if (USAGE_LIMIT_RE.test(text)) return 'usageLimit';
    if (WORKTREE_RE.test(text)) return 'worktree';
    if (AUTH_RE.test(text)) return 'auth';
    if (API_RE.test(text)) return 'api';
    if (TIMEOUT_RE.test(text)) return 'timeout';
  }
  return 'failed';
}

/** Counts not-done requests per category, ordered by count descending (ties preserve first seen). */
export function botNotDoneBuckets(
  requests: BotRequest[],
  maxBuckets: number = 3,
): BotNotDoneBucket[] {
  const order: BotNotDoneCategory[] = [];
  const counts: Map<BotNotDoneCategory, number> = new Map();
  for (let i = 0; i < requests.length; i++) {
    const category = botRequestNotDoneCategory(requests[i]);
    if (category === 'interrupted') continue;
    const prev = counts.get(category);
    if (prev === undefined) {
      order.push(category);
      counts.set(category, 1);
    } else {
      counts.set(category, prev + 1);
    }
  }
  const ranked: BotNotDoneBucket[] = [];
  for (let i = 0; i < order.length; i++) {
    const cat = order[i];
    ranked.push({ category: cat, count: counts.get(cat) ?? 0 });
  }
  ranked.sort((lhs: BotNotDoneBucket, rhs: BotNotDoneBucket): number => {
    if (lhs.count !== rhs.count) return rhs.count - lhs.count;
    return order.indexOf(lhs.category) - order.indexOf(rhs.category);
  });
  const cap = Math.max(0, maxBuckets);
  return ranked.slice(0, cap);
}

/** Groups requests into live Tasks view sections after collapsing earlier retry attempts. */
export function buildBotTaskSections(
  requests: BotRequest[],
  nowMs: number = Date.now(),
  startOfDayMsFn: (ms: number) => number = localStartOfDayMs,
): BotTaskSections {
  const rows = groupBotRequestAttempts(requests).rows;
  const startOfTodayMs = startOfDayMsFn(nowMs);
  const weekStartMs = nowMs - SEVEN_DAYS_MS;

  const needsYou: BotRequest[] = [];
  const running: BotRequest[] = [];
  const queued: BotRequest[] = [];
  const waitingHost: BotRequest[] = [];
  const notDone: BotRequest[] = [];
  const todayDone: BotRequest[] = [];
  let weekCount = 0;

  for (let i = 0; i < rows.length; i++) {
    const req = rows[i];
    const ended = isBotRequestTerminal(req.status) || req.status === 'approval_timeout';
    if (ended && botRequestEndTimestampMs(req) >= weekStartMs) {
      weekCount += 1;
    }
    if (req.archivedAt !== undefined) continue;

    if (req.status === 'delivered' && botRequestAwaitsDeliveryAction(req)) {
      needsYou.push(req);
      continue;
    }

    switch (req.status) {
      case 'waiting_user':
        needsYou.push(req);
        break;
      case 'running':
        running.push(req);
        break;
      case 'queued':
      case 'received':
        queued.push(req);
        break;
      case 'waiting_host':
        waitingHost.push(req);
        break;
      case 'approval_timeout':
        notDone.push(req);
        break;
      case 'failed':
      case 'expired':
        if (botRequestEndTimestampMs(req) >= startOfTodayMs) {
          notDone.push(req);
        }
        break;
      case 'delivered':
        if (botRequestEndTimestampMs(req) >= startOfTodayMs) {
          todayDone.push(req);
        }
        break;
      default:
        break;
    }
  }

  needsYou.sort((a: BotRequest, b: BotRequest): number => a.createdAt - b.createdAt);
  running.sort((a: BotRequest, b: BotRequest): number =>
    (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt));
  queued.sort((a: BotRequest, b: BotRequest): number =>
    botRequestQueueOrderKey(a) - botRequestQueueOrderKey(b));
  waitingHost.sort((a: BotRequest, b: BotRequest): number => a.createdAt - b.createdAt);
  notDone.sort((a: BotRequest, b: BotRequest): number =>
    (b.releasedAt ?? botRequestEndTimestampMs(b)) - (a.releasedAt ?? botRequestEndTimestampMs(a)));
  todayDone.sort((a: BotRequest, b: BotRequest): number =>
    botRequestEndTimestampMs(b) - botRequestEndTimestampMs(a));

  return { needsYou, running, queued, waitingHost, notDone, todayDone, weekCount };
}

/**
 * How many of the jobs a Bot's Tasks view lists are today's: they came in or ended today.
 * The host's `todayCount` is for the daily limit, which cancelled and repeated work uses up too.
 */
export function botTodayCount(
  sections: BotTaskSections,
  nowMs: number = Date.now(),
  startOfDayMsFn: (ms: number) => number = localStartOfDayMs,
): number {
  const startOfTodayMs = startOfDayMsFn(nowMs);
  const listed: BotRequest[] = sections.needsYou.concat(
    sections.running,
    sections.queued,
    sections.waitingHost,
    sections.notDone,
    sections.todayDone,
  );
  let count = 0;
  for (let i = 0; i < listed.length; i++) {
    const req = listed[i];
    const ended = isBotRequestTerminal(req.status) || req.status === 'approval_timeout';
    if (req.createdAt >= startOfTodayMs || (ended && botRequestEndTimestampMs(req) >= startOfTodayMs)) {
      count += 1;
    }
  }
  return count;
}

/** How many jobs a Bot delivered today, those cleared from its Tasks view since too. */
export function botDoneTodayCount(
  requests: BotRequest[],
  nowMs: number = Date.now(),
  startOfDayMsFn: (ms: number) => number = localStartOfDayMs,
): number {
  const startOfTodayMs = startOfDayMsFn(nowMs);
  const rows = groupBotRequestAttempts(requests).rows;
  let count = 0;
  for (let i = 0; i < rows.length; i++) {
    const req = rows[i];
    if (req.status === 'delivered' && botRequestEndTimestampMs(req) >= startOfTodayMs) {
      count += 1;
    }
  }
  return count;
}

/** Groups requests into descending day sections using their effective completion timestamp. */
export function groupDoneBotRequestsByDay(
  requests: BotRequest[],
  startOfDayMsFn: (ms: number) => number = localStartOfDayMs,
): BotDoneDaySection[] {
  const byDay: Map<number, BotRequest[]> = new Map();
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    const dayStartMs = startOfDayMsFn(botRequestEndTimestampMs(req));
    const list = byDay.get(dayStartMs);
    if (list !== undefined) {
      list.push(req);
    } else {
      byDay.set(dayStartMs, [req]);
    }
  }
  const days: number[] = Array.from(byDay.keys());
  days.sort((a: number, b: number): number => b - a);
  const out: BotDoneDaySection[] = [];
  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    const items = (byDay.get(day) ?? []).slice();
    items.sort((a: BotRequest, b: BotRequest): number =>
      botRequestEndTimestampMs(b) - botRequestEndTimestampMs(a));
    out.push({ dayStartMs: day, requests: items });
  }
  return out;
}

interface ChatBucketEntry {
  title: string;
  requests: BotRequest[];
}

/** Groups requests by originating chat, ordered by each chat's most recent completion timestamp. */
export function groupDoneBotRequestsByChat(
  requests: BotRequest[],
  resolveChat: (req: BotRequest) => BotResolvedChatInfo,
): BotDoneChatSection[] {
  const byId: Map<string, ChatBucketEntry> = new Map();
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    const info = resolveChat(req);
    const existing = byId.get(info.id);
    if (existing !== undefined) {
      existing.requests.push(req);
    } else {
      byId.set(info.id, { title: info.title, requests: [req] });
    }
  }
  const sections: BotDoneChatSection[] = [];
  byId.forEach((entry: ChatBucketEntry, id: string): void => {
    const sorted = entry.requests.slice();
    sorted.sort((a: BotRequest, b: BotRequest): number =>
      botRequestEndTimestampMs(b) - botRequestEndTimestampMs(a));
    sections.push({ id, title: entry.title, requests: sorted });
  });
  sections.sort((lhs: BotDoneChatSection, rhs: BotDoneChatSection): number => {
    const lTop = lhs.requests.length > 0 ? botRequestEndTimestampMs(lhs.requests[0]) : 0;
    const rTop = rhs.requests.length > 0 ? botRequestEndTimestampMs(rhs.requests[0]) : 0;
    if (lTop !== rTop) return rTop - lTop;
    return lhs.title.toLowerCase().localeCompare(rhs.title.toLowerCase());
  });
  return sections;
}
