// Pure lookup and visibility helpers for sub-agents and child sub-sessions,
// mirroring Kettu for iOS (`SessionSubagents.swift`, `HomeTree.swift`, `SubSessions.swift`).

import type { ConfigChoice, SessionOrigin, SessionSummary } from './DomainModels';
import { ranModel } from './ModelOrigins';
import type { RanModel, RanModelMenu } from './ModelOrigins';
import { isSessionAtWork } from './SessionWork';

export interface PartitionedHostSessions {
  topLevel: SessionSummary[];
  subSessions: SessionSummary[];
  botSessions: SessionSummary[];
}

export interface ParentSubSessionStats {
  total: number;
  running: number;
  waiting: number;
}

/**
 * Pre-indexed parent-to-descendant lookup table built once in O(M), mirroring iOS
 * `SessionSubagents.TreeIndex`, so inbox grouping and Home row rendering stay O(1) per row.
 */
export class SubSessionIndex {
  private readonly byId: Map<string, SessionSummary> = new Map<string, SessionSummary>();
  private readonly byParent: Map<string, SessionSummary[]> = new Map<string, SessionSummary[]>();
  private readonly subagentsByParent: Map<string, SessionSummary[]> = new Map<string, SessionSummary[]>();
  private readonly listCache: Map<string, SessionSummary[]> = new Map<string, SessionSummary[]>();
  private readonly allSubagentsCache: Map<string, SessionSummary[]> = new Map<string, SessionSummary[]>();
  private readonly statsCache: Map<string, ParentSubSessionStats> = new Map<string, ParentSubSessionStats>();

  constructor(subSessions: ReadonlyArray<SessionSummary> = []) {
    for (let i = 0; i < subSessions.length; i++) {
      const s = subSessions[i];
      this.byId.set(s.id, s);
      if (s.archivedAt !== undefined || s.parentId === undefined || s.parentId.length === 0 || s.id === s.parentId) {
        continue;
      }
      const list = this.byParent.get(s.parentId);
      if (list !== undefined) list.push(s);
      else this.byParent.set(s.parentId, [s]);
      if (s.origin === 'subagent') {
        const subList = this.subagentsByParent.get(s.parentId);
        if (subList !== undefined) subList.push(s);
        else this.subagentsByParent.set(s.parentId, [s]);
      }
    }
    this.subagentsByParent.forEach((list: SessionSummary[]): void => {
      list.sort(compareOldestFirst);
    });
  }

  get isEmpty(): boolean {
    return this.byParent.size === 0;
  }

  /**
   * Unarchived sub-agents under `parentId` at any depth (including sub-agents started by a sub-agent),
   * depth-first with siblings oldest first. Does not cross into user sub-sessions, which own their own.
   */
  allSubagents(parentId: string): SessionSummary[] {
    if (!this.subagentsByParent.has(parentId)) return [];
    const cached = this.allSubagentsCache.get(parentId);
    if (cached !== undefined) return cached;

    const seen: Set<string> = new Set<string>([parentId]);
    const out: SessionSummary[] = [];

    const walk = (id: string): void => {
      const kids = this.subagentsByParent.get(id);
      if (kids === undefined) return;
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        out.push(child);
        walk(child.id);
      }
    };

    walk(parentId);
    this.allSubagentsCache.set(parentId, out);
    return out;
  }

  /**
   * How many sub-agents under `parentId` run now (running, starting, or awaiting approval),
   * including nested sub-agents and taking the host's own `stillRunning.subagents` when ahead.
   */
  runningSubagentCount(parentId: string, parent?: SessionSummary): number {
    const subs = this.allSubagents(parentId);
    let listed = 0;
    for (let i = 0; i < subs.length; i++) {
      if (isSubagentRunningNow(subs[i])) listed += 1;
    }
    const owner = parent ?? this.byId.get(parentId);
    const reported = owner?.stillRunningSubagents ?? 0;
    return Math.max(listed, reported > 0 ? reported : 0);
  }

  children(parentId: string): SessionSummary[] {
    if (!this.byParent.has(parentId)) return [];
    const cached = this.listCache.get(parentId);
    if (cached !== undefined) return cached;

    const seen: Set<string> = new Set<string>([parentId]);
    const out: SessionSummary[] = [];

    const walk = (id: string): void => {
      const kids = this.byParent.get(id);
      if (kids === undefined) return;
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        if (child.origin !== 'subagent') {
          out.push(child);
        }
        walk(child.id);
      }
    };

    walk(parentId);

    const direct = this.byParent.get(parentId);
    if (direct !== undefined) {
      for (let i = 0; i < direct.length; i++) {
        if (direct[i].origin === 'subagent') {
          out.push(direct[i]);
        }
      }
    }

    out.sort(compareOldestFirst);
    this.listCache.set(parentId, out);
    return out;
  }

  stats(parentId: string): ParentSubSessionStats | undefined {
    if (!this.byParent.has(parentId)) return undefined;
    const cached = this.statsCache.get(parentId);
    if (cached !== undefined) return cached;
    const kids = this.children(parentId);
    let running = 0;
    let waiting = 0;
    for (let i = 0; i < kids.length; i++) {
      if (isSubSessionWaiting(kids[i])) waiting += 1;
      else if (isSubSessionRunning(kids[i])) running += 1;
    }
    const result: ParentSubSessionStats = { total: kids.length, running, waiting };
    this.statsCache.set(parentId, result);
    return result;
  }

  hasWaiting(parentId: string): boolean {
    const s = this.stats(parentId);
    return s !== undefined && s.waiting > 0;
  }

  hasRunning(parentId: string): boolean {
    const s = this.stats(parentId);
    return s !== undefined && s.running > 0;
  }
}

export function isSubagentOrigin(origin?: SessionOrigin): boolean {
  return origin === 'subagent';
}

export function isUserOrigin(origin?: SessionOrigin): boolean {
  return origin === undefined || origin === 'user';
}

export function isBotOrigin(origin?: SessionOrigin): boolean {
  return origin === 'bot_main' || origin === 'bot_work';
}

export function isSubSessionWaiting(session: SessionSummary): boolean {
  return session.phase === 'needs_you' || session.pendingRequestCount > 0;
}

export function isSubSessionRunning(session: SessionSummary): boolean {
  return isSessionAtWork(session);
}

export function isSubSessionFailed(session: SessionSummary): boolean {
  return session.phase === 'error' || session.status === 'failed';
}

/** Whether a sub-agent counts as running now: running, starting, or awaiting approval; archived never counts. */
export function isSubagentRunningNow(session: SessionSummary): boolean {
  if (session.archivedAt !== undefined) return false;
  if (session.phase === 'background') return false;
  if (session.status === 'running' || session.status === 'starting' || session.status === 'awaiting_permission') {
    return true;
  }
  return session.phase === 'running' || session.phase === 'needs_you' || session.pendingRequestCount > 0;
}

/**
 * Orders sub-agents for the list behind a session's count:
 * 1. Running ones that wait for the user first, latest started first;
 * 2. Other running ones next, latest started first;
 * 3. When `showFinished` is true, finished/failed/stopped ones, latest updated first.
 */
export function orderSubagentsForList(
  subagents: ReadonlyArray<SessionSummary>,
  showFinished: boolean,
): SessionSummary[] {
  const running: SessionSummary[] = [];
  const finished: SessionSummary[] = [];
  for (let i = 0; i < subagents.length; i++) {
    const s = subagents[i];
    if (s.archivedAt !== undefined) continue;
    if (isSubagentRunningNow(s)) running.push(s);
    else finished.push(s);
  }
  running.sort((a: SessionSummary, b: SessionSummary): number => {
    const aWaits = isSubSessionWaiting(a);
    const bWaits = isSubSessionWaiting(b);
    if (aWaits !== bWaits) return aWaits ? -1 : 1;
    const aStart = a.createdAt ?? a.updatedAt;
    const bStart = b.createdAt ?? b.updatedAt;
    if (aStart !== bStart) return bStart - aStart;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  if (!showFinished) return running;
  finished.sort((a: SessionSummary, b: SessionSummary): number => {
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return running.concat(finished);
}

// MARK: Sub-agent model & effort parsing

export interface SubagentRawModel {
  model?: string;
  effort?: string;
  swarmMemberModel?: string;
}

export interface SubagentParsedModel {
  model: string | null;
  effort: string | null;
  fromSwarm: boolean;
}

/** The efforts Pi puts in parentheses behind the model, as in `provider/model (medium)`. */
const PAREN_EFFORT_PATTERN: RegExp = /^(\S+) \((off|minimal|low|medium|high|xhigh|max)\)$/;
const EFFORT_HEADING_PREFIX: RegExp = /^[^:]+:\s*/;

function toldText(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Reads what a sub-agent runs on from what the host reports (`subagent.model`, `subagent.effort`,
 * or `subagent.swarmMember.model`), splitting Pi's trailing `(effort)` only for the known levels
 * when no separate `effort` was reported.
 */
export function parseSubagentModel(raw: SubagentRawModel | undefined): SubagentParsedModel {
  const effort = toldText(raw?.effort);
  const swarmModel = toldText(raw?.swarmMemberModel);
  if (swarmModel !== null) {
    return { model: swarmModel, effort, fromSwarm: true };
  }
  const model = toldText(raw?.model);
  if (model !== null && effort === null) {
    const match = PAREN_EFFORT_PATTERN.exec(model);
    if (match !== null) {
      return { model: match[1], effort: match[2], fromSwarm: false };
    }
  }
  return { model, effort, fromSwarm: false };
}

/** Formats an effort level by the parent session's `thought_level` menu, else capitalizes it. */
export function resolveSubagentEffortName(effort: string, efforts: ReadonlyArray<ConfigChoice>): string {
  const clean = effort.trim();
  if (clean.length === 0) return '';
  const lower = clean.toLowerCase();
  const choice = efforts.find((c: ConfigChoice): boolean => c.value.toLowerCase() === lower);
  if (choice !== undefined) {
    const rawName = choice.name.trim();
    const stripped = rawName.replace(EFFORT_HEADING_PREFIX, '').trim();
    if (stripped.length > 0 && stripped === rawName) return stripped;
    if (stripped.length > 0) return stripped.charAt(0).toUpperCase() + stripped.slice(1);
  }
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Resolves a sub-agent's reported model and effort against its parent session's menus using the
 * shared `ranModel` rule. Returns `null` when the sub-agent reports no model (never guesses the
 * parent's model or effort).
 */
export function subagentRanModel(
  raw: SubagentRawModel | undefined,
  menu: RanModelMenu,
): RanModel | null {
  const parsed = parseSubagentModel(raw);
  if (parsed.model === null) return null;
  const resolved = ranModel(parsed.model, menu);
  const rawEffort = parsed.effort ?? (resolved.effort.length > 0 ? resolved.effort : null);
  const effort = rawEffort !== null ? resolveSubagentEffortName(rawEffort, menu.efforts) : '';
  return { words: resolved.words, effort };
}

/** Walks up `parentId` links to check whether `sessionId` or any ancestor is archived. */
export function isArchivedWithAncestors(
  sessionId: string,
  byId: ReadonlyMap<string, SessionSummary>,
): boolean {
  const start = byId.get(sessionId);
  if (start === undefined) return false;
  if (start.archivedAt !== undefined) return true;
  const visited: Set<string> = new Set<string>([sessionId]);
  let current: SessionSummary = start;
  while (current.parentId !== undefined && current.parentId.length > 0) {
    const parentId = current.parentId;
    if (visited.has(parentId)) break;
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (parent === undefined) break;
    if (parent.archivedAt !== undefined) return true;
    current = parent;
  }
  return false;
}

/**
 * Splits a host's sessions into top-level inbox sessions, child/sub-agent sessions, and Bot sessions.
 * Matches iOS `HomeTree.buildHomeTree()` and `HostModel.visibleSessions`:
 * - Sub-agents (`origin === 'subagent'`) NEVER appear in `topLevel`.
 * - Routines (`routine`), workflow steps (`task`), and `unknown` origins NEVER appear in `topLevel`.
 * - User-originated child sessions (`parentId` pointing to an existing session) live in `subSessions`.
 * - Sessions whose own `archivedAt` or any ancestor's `archivedAt` is set are excluded from active lists.
 */
export function partitionHostSessions(all: ReadonlyArray<SessionSummary>): PartitionedHostSessions {
  const byId: Map<string, SessionSummary> = new Map<string, SessionSummary>();
  for (let i = 0; i < all.length; i++) {
    byId.set(all[i].id, all[i]);
  }

  const topLevel: SessionSummary[] = [];
  const subSessions: SessionSummary[] = [];
  const botSessions: SessionSummary[] = [];

  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    if (isBotOrigin(s.origin)) {
      if (s.origin === 'bot_main' && s.archivedAt !== undefined) continue;
      botSessions.push(s);
      continue;
    }
    if (isArchivedWithAncestors(s.id, byId)) continue;

    if (s.origin === 'subagent') {
      subSessions.push(s);
      continue;
    }
    if (!isUserOrigin(s.origin)) {
      // Routine runs, workflow task steps, and unknown future origins are never listed on Home.
      continue;
    }
    const parentId = s.parentId;
    if (parentId !== undefined && parentId.length > 0 && parentId !== s.id && byId.has(parentId)) {
      subSessions.push(s);
      continue;
    }
    topLevel.push(s);
  }

  return { topLevel, subSessions, botSessions };
}

function compareOldestFirst(a: SessionSummary, b: SessionSummary): number {
  const aTime = a.createdAt ?? a.updatedAt;
  const bTime = b.createdAt ?? b.updatedAt;
  if (aTime !== bTime) return aTime - bTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Direct unarchived sub-agents (`origin === 'subagent'`) of `parentId`, oldest first. */
export function directSubagents(
  parentId: string,
  allSessions: ReadonlyArray<SessionSummary>,
): SessionSummary[] {
  const out: SessionSummary[] = [];
  for (let i = 0; i < allSessions.length; i++) {
    const s = allSessions[i];
    if (s.parentId === parentId && s.origin === 'subagent' && s.archivedAt === undefined && s.id !== parentId) {
      out.push(s);
    }
  }
  out.sort(compareOldestFirst);
  return out;
}

export function allSubagentsOf(
  parentId: string,
  allSessions: ReadonlyArray<SessionSummary>,
): SessionSummary[] {
  return new SubSessionIndex(allSessions).allSubagents(parentId);
}

export function runningSubagentCountOf(
  parentId: string,
  allSessions: ReadonlyArray<SessionSummary>,
  parent?: SessionSummary,
): number {
  return new SubSessionIndex(allSessions).runningSubagentCount(parentId, parent);
}

/**
 * All unarchived sub-sessions hanging under `parentId`, matching iOS `HostModel.subSessionList(of:)`:
 * user child sub-sessions at any depth (including ones spawned by intermediate sub-agents) plus
 * `parentId`'s own direct sub-agents, ordered oldest first.
 */
export function subSessionList(
  parentId: string,
  allSessions: ReadonlyArray<SessionSummary>,
): SessionSummary[] {
  return new SubSessionIndex(allSessions).children(parentId);
}

/** Whether any descendant sub-agent or child sub-session under `parentId` is waiting on the user. */
export function hasWaitingSubSession(
  parentId: string,
  allSessions: ReadonlyArray<SessionSummary>,
): boolean {
  return new SubSessionIndex(allSessions).hasWaiting(parentId);
}

/** Whether any descendant sub-agent or child sub-session under `parentId` is actively running. */
export function hasRunningSubSession(
  parentId: string,
  allSessions: ReadonlyArray<SessionSummary>,
): boolean {
  return new SubSessionIndex(allSessions).hasRunning(parentId);
}

/**
 * Resolves the display title for a session or sub-agent, matching iOS `SessionSubagents.displayTitle`:
 * prefers non-empty `title`, falls back to `description` for sub-agents, then the localized fallback.
 */
export function subagentDisplayTitle(
  summary: SessionSummary | undefined,
  subagentFallback: string,
  sessionFallback: string,
  entryTitle?: string,
): string {
  const summaryTitle = summary?.title?.trim() ?? '';
  if (summaryTitle.length > 0) return summaryTitle;
  const desc = summary?.description?.trim() ?? '';
  if (summary?.origin === 'subagent' && desc.length > 0) return desc;
  const fallbackEntry = entryTitle?.trim() ?? '';
  if (fallbackEntry.length > 0) return fallbackEntry;
  return summary?.origin === 'subagent' ? subagentFallback : sessionFallback;
}
