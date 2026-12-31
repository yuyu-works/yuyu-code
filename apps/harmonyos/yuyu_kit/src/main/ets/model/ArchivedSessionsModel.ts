// Pure logic for Archived Sessions: multi-word search, highlight spans, Project/Agent filtering,
// facet counts, and date bucketing — ported 1:1 from Kettu for iOS ArchivedSessionsModel.swift.

import type { BotSessionRef } from './BotModels';
import type { SessionSummary } from './DomainModels';
import { computeDateBucket, projectGroupPath } from './ProjectSessionOrder';

export type ArchivedProjectFilterKind = 'all' | 'project' | 'no_project';

export interface ArchivedProjectFilter {
  kind: ArchivedProjectFilterKind;
  path?: string;
}

export interface ArchivedBotFilter {
  hostId: string;
  botId: string;
}

export type ArchivedDateBucketKind = 'today' | 'yesterday' | 'this_week' | 'month';

export interface ArchivedDateGroup {
  key: string;
  kind: ArchivedDateBucketKind;
  monthYear?: number;
  monthIndex?: number;
  sessions: SessionSummary[];
}

export interface ArchivedProjectFacet {
  key: string;
  filter: ArchivedProjectFilter;
  name: string;
  count: number;
}

export interface ArchivedAgentFacet {
  agentId: string;
  name: string;
  count: number;
}

export interface HighlightSpan {
  text: string;
  matched: boolean;
}

export function archivedFilterAll(): ArchivedProjectFilter {
  return { kind: 'all' };
}

export function archivedFilterNoProject(): ArchivedProjectFilter {
  return { kind: 'no_project' };
}

export function archivedFilterProject(path: string): ArchivedProjectFilter {
  return { kind: 'project', path };
}

export function archivedProjectFiltersEqual(a: ArchivedProjectFilter, b: ArchivedProjectFilter): boolean {
  return a.kind === b.kind && (a.path ?? '') === (b.path ?? '');
}

/** Splits a search query into trimmed non-empty whitespace-delimited terms. */
export function archivedQueryWords(query: string): string[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [];
  return trimmed.split(/\s+/).filter((w: string): boolean => w.length > 0);
}

function normalizeForMatch(raw: string): string {
  return raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Whether an archived session was dispatched by [bot] (Bot home host + Bot id). */
export function matchesArchivedBot(
  session: SessionSummary,
  bot: ArchivedBotFilter,
  resolveHomeHost?: (sessionHostId: string, botRef: BotSessionRef | undefined) => string,
): boolean {
  if (session.origin !== 'bot_work' || session.bot === undefined) return false;
  if (session.bot.botId !== bot.botId) return false;
  const owner = resolveHomeHost !== undefined
    ? resolveHomeHost(session.hostId, session.bot)
    : (session.bot.homeHostId || session.hostId);
  return owner === bot.hostId;
}

/** Filters archived sessions by project, optional Bot, agent, and multi-word query, preserving input order. */
export function filterArchivedSessions(
  sessions: ReadonlyArray<SessionSummary>,
  project: ArchivedProjectFilter,
  agentId: string | undefined,
  query: string,
  projectName: (path: string) => string,
  agentName: (agentId: string) => string,
  owners?: Map<string, string>,
  bot?: ArchivedBotFilter | null,
  resolveHomeHost?: (sessionHostId: string, botRef: BotSessionRef | undefined) => string,
): SessionSummary[] {
  const words = archivedQueryWords(query).map(normalizeForMatch);
  const out: SessionSummary[] = [];
  for (let i = 0; i < sessions.length; i++) {
    const summary = sessions[i];
    const path = projectGroupPath(owners, summary.projectPath, summary.scratch);
    if (project.kind === 'no_project') {
      if (path !== null) continue;
    } else if (project.kind === 'project') {
      if (path !== project.path) continue;
    }
    if (bot !== undefined && bot !== null && !matchesArchivedBot(summary, bot, resolveHomeHost)) {
      continue;
    }
    if (agentId !== undefined && agentId.length > 0 && summary.agentId !== agentId) {
      continue;
    }
    if (words.length === 0) {
      out.push(summary);
      continue;
    }
    const fields: string[] = [
      normalizeForMatch(summary.title),
      normalizeForMatch(summary.branch ?? ''),
      summary.scratch === true ? '' : normalizeForMatch(projectName(summary.projectPath)),
      normalizeForMatch(agentName(summary.agentId)),
    ];
    let allMatch = true;
    for (let j = 0; j < words.length; j++) {
      const word = words[j];
      let matched = false;
      for (let k = 0; k < fields.length; k++) {
        if (fields[k].includes(word)) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) out.push(summary);
  }
  return out;
}

/** Groups ordered archived sessions by archivedAt (falling back to updatedAt) into date buckets. */
export function groupArchivedByDate(
  sessions: ReadonlyArray<SessionSummary>,
  nowMs: number = Date.now(),
  weekStartsOn: number = 0,
): ArchivedDateGroup[] {
  const groups: ArchivedDateGroup[] = [];
  for (let i = 0; i < sessions.length; i++) {
    const summary = sessions[i];
    const timestamp = summary.archivedAt ?? summary.updatedAt;
    const bucket = computeDateBucket(timestamp, nowMs, weekStartsOn);
    const last = groups.length > 0 ? groups[groups.length - 1] : undefined;
    if (last !== undefined && last.key === bucket.key) {
      last.sessions.push(summary);
    } else {
      groups.push({
        key: bucket.key,
        kind: bucket.kind,
        monthYear: bucket.monthYear,
        monthIndex: bucket.monthIndex,
        sessions: [summary],
      });
    }
  }
  return groups;
}

/** Counts archived sessions per project (descending count, ascending name; No project fixed last). */
export function archivedProjectFacets(
  sessions: ReadonlyArray<SessionSummary>,
  projectName: (path: string) => string,
  noProjectLabel: string = 'No project',
  owners?: Map<string, string>,
): ArchivedProjectFacet[] {
  const countsByPath = new Map<string, number>();
  let scratchCount = 0;
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const path = projectGroupPath(owners, s.projectPath, s.scratch);
    if (path === null) {
      scratchCount += 1;
    } else {
      countsByPath.set(path, (countsByPath.get(path) ?? 0) + 1);
    }
  }
  const facets: ArchivedProjectFacet[] = [];
  countsByPath.forEach((count: number, path: string): void => {
    facets.push({
      key: `project:${path}`,
      filter: archivedFilterProject(path),
      name: projectName(path),
      count,
    });
  });
  facets.sort((lhs: ArchivedProjectFacet, rhs: ArchivedProjectFacet): number => {
    if (lhs.count !== rhs.count) return rhs.count - lhs.count;
    const cmp = lhs.name.localeCompare(rhs.name, undefined, { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    const lp = lhs.filter.path ?? '';
    const rp = rhs.filter.path ?? '';
    return lp < rp ? -1 : lp > rp ? 1 : 0;
  });
  if (scratchCount > 0) {
    facets.push({
      key: 'no_project',
      filter: archivedFilterNoProject(),
      name: noProjectLabel,
      count: scratchCount,
    });
  }
  return facets;
}

/** Counts archived sessions per agent (descending count, ascending name). */
export function archivedAgentFacets(
  sessions: ReadonlyArray<SessionSummary>,
  agentName: (agentId: string) => string,
): ArchivedAgentFacet[] {
  const countsByAgent = new Map<string, number>();
  for (let i = 0; i < sessions.length; i++) {
    const id = sessions[i].agentId;
    countsByAgent.set(id, (countsByAgent.get(id) ?? 0) + 1);
  }
  const facets: ArchivedAgentFacet[] = [];
  countsByAgent.forEach((count: number, agentId: string): void => {
    facets.push({
      agentId,
      name: agentName(agentId),
      count,
    });
  });
  facets.sort((lhs: ArchivedAgentFacet, rhs: ArchivedAgentFacet): number => {
    if (lhs.count !== rhs.count) return rhs.count - lhs.count;
    const cmp = lhs.name.localeCompare(rhs.name, undefined, { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    return lhs.agentId < rhs.agentId ? -1 : lhs.agentId > rhs.agentId ? 1 : 0;
  });
  return facets;
}

interface MatchInterval {
  start: number;
  end: number;
}

/** Splits `text` into plain and matched spans for case-insensitive multi-word search highlight. */
export function archivedHighlightSpans(text: string, words: ReadonlyArray<string>): HighlightSpan[] {
  if (text.length === 0 || words.length === 0) {
    return [{ text, matched: false }];
  }
  const lower = text.toLowerCase();
  const intervals: MatchInterval[] = [];
  for (let i = 0; i < words.length; i++) {
    const needle = words[i].trim().toLowerCase();
    if (needle.length === 0) continue;
    let pos = 0;
    while (pos < lower.length) {
      const idx = lower.indexOf(needle, pos);
      if (idx < 0) break;
      intervals.push({ start: idx, end: idx + needle.length });
      pos = idx + needle.length;
    }
  }
  if (intervals.length === 0) {
    return [{ text, matched: false }];
  }
  intervals.sort((a: MatchInterval, b: MatchInterval): number =>
    a.start !== b.start ? a.start - b.start : a.end - b.end);
  const merged: MatchInterval[] = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const cur = intervals[i];
    const last = merged[merged.length - 1];
    if (cur.start <= last.end) {
      if (cur.end > last.end) last.end = cur.end;
    } else {
      merged.push({ start: cur.start, end: cur.end });
    }
  }
  const out: HighlightSpan[] = [];
  let cursor = 0;
  for (let i = 0; i < merged.length; i++) {
    const m = merged[i];
    if (m.start > cursor) {
      out.push({ text: text.substring(cursor, m.start), matched: false });
    }
    out.push({ text: text.substring(m.start, m.end), matched: true });
    cursor = m.end;
  }
  if (cursor < text.length) {
    out.push({ text: text.substring(cursor), matched: false });
  }
  return out;
}
