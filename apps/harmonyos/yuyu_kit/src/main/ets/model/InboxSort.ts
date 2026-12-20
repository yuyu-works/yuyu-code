// Multi-computer Inbox grouping and search filtering matching Kettu for iOS ("Needs you" first).

import type { SessionSummary } from './DomainModels';
import {
  isUserOrigin,
  SubSessionIndex,
} from './SessionSubagents';

export interface GroupedInbox {
  needsYou: SessionSummary[];
  running: SessionSummary[];
  recent: SessionSummary[];
  totalNeedsYou: number;
}

function compareByRecency(a: SessionSummary, b: SessionSummary): number {
  const aPinned = a.pinned === true ? 1 : 0;
  const bPinned = b.pinned === true ? 1 : 0;
  if (aPinned !== bPinned) {
    return bPinned - aPinned;
  }
  return b.updatedAt - a.updatedAt;
}

export function groupInboxSessions(
  sessions: ReadonlyArray<SessionSummary>,
  hostFilterId: string | null,
  query: string,
  subSessions: ReadonlyArray<SessionSummary> | SubSessionIndex = []
): GroupedInbox {
  const normalizedQuery = query.trim().toLowerCase();
  const needsYou: SessionSummary[] = [];
  const running: SessionSummary[] = [];
  const recent: SessionSummary[] = [];
  const idSet: Set<string> = new Set<string>();
  for (let i = 0; i < sessions.length; i++) {
    idSet.add(sessions[i].id);
  }
  const subIndex: SubSessionIndex | null = subSessions instanceof SubSessionIndex
    ? (subSessions.isEmpty ? null : subSessions)
    : (subSessions.length > 0 ? new SubSessionIndex(subSessions) : null);

  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    // Defense in depth: never surface sub-agents, bots, routines, tasks, archived, or child sessions at top level.
    if (s.archivedAt !== undefined || !isUserOrigin(s.origin)) {
      continue;
    }
    if (s.parentId !== undefined && s.parentId.length > 0 && s.parentId !== s.id && idSet.has(s.parentId)) {
      continue;
    }
    if (hostFilterId !== null && hostFilterId.length > 0 && s.hostId !== hostFilterId) {
      continue;
    }
    if (normalizedQuery.length > 0) {
      const haystack = `${s.title} ${s.projectName} ${s.hostName} ${s.agentName} ${s.branch ?? ''}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        continue;
      }
    }
    const subWaits = subIndex !== null && subIndex.hasWaiting(s.id);
    const subRuns = subIndex !== null && subIndex.hasRunning(s.id);
    if (s.phase === 'needs_you' || s.pendingRequestCount > 0 || subWaits) {
      needsYou.push(s);
    } else if (s.phase === 'running' || subRuns) {
      running.push(s);
    } else {
      recent.push(s);
    }
  }

  needsYou.sort(compareByRecency);
  running.sort(compareByRecency);
  recent.sort(compareByRecency);

  return {
    needsYou,
    running,
    recent,
    totalNeedsYou: needsYou.length,
  };
}
