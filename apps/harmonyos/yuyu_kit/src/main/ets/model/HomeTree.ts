// Conversations keep their own rows. Only workflow steps and their descendants nest under a task.

import type { Project, SessionSummary } from './DomainModels';
import type { PinScope } from './PinModels';
import type { TaskStepSummary, TaskSummary } from './WorkflowModels';
import { hasActiveTaskError, hasOwnBlockingTaskNeed, startedTaskSteps, stepSessionKey, taskStepSessions } from './WorkflowModels';
import { WorkflowSources } from './WorkflowReturn';

export type HomeGroupKind = 'needs_you' | 'running' | 'recent';

export interface HomeChild {
  kind: 'session' | 'step';
  id: string;
  level: number;
  session?: SessionSummary;
  step?: TaskStepSummary;
  /** Full host-prefixed session id to open when tapped, if any. */
  sessionId?: string;
  subagents: SessionSummary[];
  waits: boolean;
  running: boolean;
  agentId?: string;
  /** Tree connector geometry matching iOS TreePlace. */
  placeFirst: boolean;
  placeLast: boolean;
  placeOuterLast: boolean;
}

export interface HomeNode {
  id: string;
  hostId: string;
  hostName: string;
  kind: 'session' | 'task';
  session?: SessionSummary;
  task?: TaskSummary;
  children: HomeChild[];
  subagents: SessionSummary[];
  createdAt: number;
  updatedAt: number;
  pinnedAt?: number;
  pinScope?: PinScope;
  projectPath: string;
  scratch: boolean;
  needsYou: boolean;
  ownWaits: boolean;
  running: boolean;
  requests: number;
  failed: boolean;
  /** Folded by default; a session opens automatically while a child runs or waits, a task stays folded. */
  opensByItself: boolean;
  group: HomeGroupKind;
  /** A workflow whose computer is out of reach. Nobody knows how far it is, so it does not count as running. */
  stale?: boolean;
}

export interface HomeGroups {
  needsYou: HomeNode[];
  running: HomeNode[];
  recent: HomeNode[];
  totalNeedsYou: number;
}

function stripHostPrefix(hostId: string, id: string): string {
  const prefix = hostId + '/';
  return id.startsWith(prefix) ? id.substring(prefix.length) : id;
}

function rawSessionId(session: SessionSummary): string {
  return stripHostPrefix(session.hostId, session.id);
}

function rawParentId(session: SessionSummary): string | undefined {
  if (session.parentId === undefined || session.parentId.length === 0) return undefined;
  return stripHostPrefix(session.hostId, session.parentId);
}

function sessionWaits(s: SessionSummary): boolean {
  return s.phase === 'needs_you' || s.pendingRequestCount > 0;
}

function sessionWorking(s: SessionSummary): boolean {
  return s.phase === 'running' || s.status === 'starting' || s.status === 'awaiting_permission';
}

function isUserOrigin(s: SessionSummary): boolean {
  return s.origin === undefined || s.origin === 'user';
}

function isSessionScratch(summary: SessionSummary): boolean {
  if (summary.scratch === true) return true;
  if (summary.scratch === false) return false;
  return summary.projectName.length === 0;
}

/** Normalizes POSIX and Windows project paths for cross-host key comparisons. */
export function normalizeProjectPathKey(path: string): string {
  const trimmed = path.trim();
  if (trimmed.length === 0) return '';
  const first = trimmed.charCodeAt(0);
  const isLetter = (first >= 65 && first <= 90) || (first >= 97 && first <= 122);
  const isWindows = (trimmed.length >= 2 && trimmed.charAt(1) === ':' && isLetter) ||
    trimmed.startsWith('\\\\') ||
    (trimmed.indexOf('\\') >= 0 && !trimmed.startsWith('/'));
  if (isWindows) {
    const unified = trimmed.replace(/\\/g, '/');
    const collapsed = unified.replace(/\/+$/, '');
    let base = collapsed;
    if (collapsed.length === 2 && collapsed.charAt(1) === ':') {
      base = collapsed + '/';
    } else if (collapsed.length === 0) {
      base = '/';
    }
    return base.toLowerCase();
  }
  const collapsed = trimmed.replace(/\/+$/, '');
  return collapsed.length === 0 ? '/' : collapsed;
}

/**
 * Normalized paths belonging to every registered project on a host (active and archived),
 * including secondary folders and discovered repositories.
 */
export function registeredProjectPathKeys(projects: ReadonlyArray<Project>): Set<string> {
  const keys = new Set<string>();
  for (let i = 0; i < projects.length; i++) {
    const project = projects[i];
    const primary = normalizeProjectPathKey(project.path);
    if (primary.length > 0) keys.add(primary);
    const folders = project.folders;
    if (folders !== undefined) {
      for (let j = 0; j < folders.length; j++) {
        const normalized = normalizeProjectPathKey(folders[j]);
        if (normalized.length > 0) keys.add(normalized);
      }
    }
    const repositories = project.repositories;
    if (repositories !== undefined) {
      for (let j = 0; j < repositories.length; j++) {
        const normalized = normalizeProjectPathKey(repositories[j].path);
        if (normalized.length > 0) keys.add(normalized);
      }
    }
  }
  return keys;
}

/** Matches generated scratch folder names of the form `scratch-YYYY-MM-DD-xxxxxx`. */
function isGeneratedScratchFolderName(segment: string): boolean {
  if (segment.length !== 25) return false;
  if (segment.substring(0, 8).toLowerCase() !== 'scratch-') return false;
  if (segment.charAt(12) !== '-' || segment.charAt(15) !== '-' || segment.charAt(18) !== '-') return false;
  const digitIndices: number[] = [8, 9, 10, 11, 13, 14, 16, 17];
  for (let i = 0; i < digitIndices.length; i++) {
    const code = segment.charCodeAt(digitIndices[i]);
    if (code < 48 || code > 57) return false;
  }
  for (let i = 19; i < 25; i++) {
    const code = segment.charCodeAt(i);
    const isHex = (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
    if (!isHex) return false;
  }
  return true;
}

/**
 * Whether `path` matches Yuyu Code's scratch workspace layout (`scratch-YYYY-MM-DD-xxxxxx` or a child
 * folder inside `<Yuyu Code userData>/scratch/...`). Used only as a fallback when no originating or
 * sibling session summary is present and the path does not belong to a registered project.
 */
export function isScratchDirectoryPath(path: string): boolean {
  const normalized = normalizeProjectPathKey(path);
  if (normalized.length === 0) return false;
  const rawSegments = normalized.split(/[\\/]/);
  const segments: string[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    if (rawSegments[i].length > 0) segments.push(rawSegments[i]);
  }
  if (segments.length === 0) return false;
  for (let i = 0; i < segments.length; i++) {
    if (isGeneratedScratchFolderName(segments[i])) return true;
  }
  for (let i = 1; i + 1 < segments.length; i++) {
    if (segments[i].toLowerCase() !== 'scratch') continue;
    const parent = segments[i - 1].toLowerCase();
    if (parent === 'yuyu code' || parent === 'yuyu-code' || parent === '.yuyu' || parent.startsWith('yuyu code ') ||
      parent === 'kettu' || parent === '.kettu' || parent.startsWith('kettu-') || parent.startsWith('kettu ')) {
      return true;
    }
  }
  return false;
}

/**
 * Classifies whether a workflow task belongs under "No project" (scratch) rather than a
 * registered project.
 */
export function isScratchWorkflowTask(
  hostId: string,
  task: TaskSummary,
  origin: SessionSummary | undefined,
  allSessionsByRawId: Map<string, SessionSummary>,
  registeredProjectPaths: Set<string>,
  scratchSessionPaths: Set<string>
): boolean {
  if (origin !== undefined) return isSessionScratch(origin);
  if (task.from?.sessionId) {
    const fromSession = allSessionsByRawId.get(stripHostPrefix(hostId, task.from.sessionId));
    if (fromSession !== undefined) return isSessionScratch(fromSession);
  }

  const normalizedPath = normalizeProjectPathKey(task.projectPath);
  if (normalizedPath.length === 0) return true;
  if (registeredProjectPaths.has(normalizedPath)) return false;

  for (let i = 0; i < task.steps.length; i++) {
    const sid = task.steps[i].sessionId;
    if (sid === undefined || sid.length === 0) continue;
    const stepSession = allSessionsByRawId.get(stripHostPrefix(hostId, sid));
    if (stepSession !== undefined && isSessionScratch(stepSession)) return true;
  }
  if (scratchSessionPaths.has(normalizedPath)) return true;
  return isScratchDirectoryPath(normalizedPath);
}

function oldestFirst(a: SessionSummary, b: SessionSummary): number {
  const aCreated = a.createdAt ?? a.updatedAt;
  const bCreated = b.createdAt ?? b.updatedAt;
  if (aCreated !== bCreated) {
    return aCreated - bCreated;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function latestFirst(a: HomeNode, b: HomeNode): number {
  if (a.updatedAt !== b.updatedAt) {
    return b.updatedAt - a.updatedAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function pinnedFirst(a: HomeNode, b: HomeNode): number {
  const aPin = a.pinnedAt;
  const bPin = b.pinnedAt;
  if (aPin !== undefined && bPin !== undefined) {
    if (aPin !== bPin) {
      return aPin - bPin;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  if (aPin !== undefined) return -1;
  if (bPin !== undefined) return 1;
  return latestFirst(a, b);
}

function annotatePlaces(children: HomeChild[]): void {
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.level === 1) {
      let hasEarlierL1 = false;
      for (let j = 0; j < i; j++) {
        if (children[j].level === 1) {
          hasEarlierL1 = true;
          break;
        }
      }
      let hasLaterL1 = false;
      for (let j = i + 1; j < children.length; j++) {
        if (children[j].level === 1) {
          hasLaterL1 = true;
          break;
        }
      }
      child.placeFirst = !hasEarlierL1;
      child.placeLast = !hasLaterL1;
      child.placeOuterLast = true;
    } else {
      child.placeFirst = i === 0 || children[i - 1].level === 1;
      child.placeLast = i + 1 >= children.length || children[i + 1].level !== 2;
      let hasLaterL1 = false;
      for (let j = i + 1; j < children.length; j++) {
        if (children[j].level === 1) {
          hasLaterL1 = true;
          break;
        }
      }
      child.placeOuterLast = !hasLaterL1;
    }
  }
}

function makeSessionChild(
  session: SessionSummary,
  level: number,
  subagents: SessionSummary[]
): HomeChild {
  const waits = sessionWaits(session) || subagents.some(sessionWaits);
  const running = sessionWorking(session) || subagents.some(sessionWorking);
  return {
    kind: 'session',
    id: session.id,
    level,
    session,
    sessionId: session.id,
    subagents,
    waits,
    running,
    agentId: session.agentId,
    placeFirst: false,
    placeLast: false,
    placeOuterLast: true,
  };
}

function makeStepChild(
  hostId: string,
  step: TaskStepSummary,
  session: SessionSummary | undefined,
  subagents: SessionSummary[]
): HomeChild {
  const waits = (session !== undefined && sessionWaits(session)) || subagents.some(sessionWaits);
  const running = (step.state === 'running' && step.heldByUser === undefined) || subagents.some(sessionWorking);
  const sid = step.sessionId !== undefined && step.sessionId.length > 0
    ? stepSessionKey(hostId, step.sessionId)
    : undefined;
  return {
    kind: 'step',
    id: `step/${step.id}`,
    level: 1,
    session,
    step,
    sessionId: sid,
    subagents,
    waits,
    running,
    agentId: step.agentId ?? session?.agentId,
    placeFirst: false,
    placeLast: false,
    placeOuterLast: true,
  };
}

interface HomeSessionIndex {
  byFullId: Map<string, SessionSummary>;
  kidsByParent: Map<string, SessionSummary[]>;
  agentsByParent: Map<string, SessionSummary[]>;
  listedSteps: Set<string>;
}

function fullSessionKey(session: SessionSummary): string {
  return session.hostId + '/' + rawSessionId(session);
}

function fullParentKey(session: SessionSummary): string | undefined {
  const parent = rawParentId(session);
  return parent !== undefined ? stepSessionKey(session.hostId, parent) : undefined;
}

function buildSessionIndex(
  sessions: ReadonlyArray<SessionSummary>,
  taskSessions: ReadonlyArray<SessionSummary>,
  tasks: ReadonlyArray<TaskSummary>,
  sources: WorkflowSources
): HomeSessionIndex {
  const byFullId: Map<string, SessionSummary> = new Map();
  const add = (s: SessionSummary): void => {
    if (s.origin === 'bot_main' || s.origin === 'bot_work') return;
    byFullId.set(fullSessionKey(s), s);
  };
  for (let i = 0; i < sessions.length; i++) add(sessions[i]);
  for (let i = 0; i < taskSessions.length; i++) add(taskSessions[i]);

  const kidsByParent: Map<string, SessionSummary[]> = new Map();
  const agentsByParent: Map<string, SessionSummary[]> = new Map();
  byFullId.forEach((s: SessionSummary): void => {
    if (s.archivedAt !== undefined) return;
    const parent = fullParentKey(s);
    if (parent === undefined) return;
    if (isUserOrigin(s)) {
      const list = kidsByParent.get(parent) ?? [];
      list.push(s);
      kidsByParent.set(parent, list);
    } else if (s.origin === 'subagent') {
      const list = agentsByParent.get(parent) ?? [];
      list.push(s);
      agentsByParent.set(parent, list);
    }
  });
  kidsByParent.forEach((list: SessionSummary[]): void => { list.sort(oldestFirst); });
  agentsByParent.forEach((list: SessionSummary[]): void => { list.sort(oldestFirst); });

  const listedSteps: Set<string> = new Set();
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task.archivedAt !== undefined || sources.recorded(task)) continue;
    for (const step of startedTaskSteps(task)) {
      for (const id of taskStepSessions(step)) listedSteps.add(stepSessionKey(task.hostId, id));
    }
  }
  return { byFullId, kidsByParent, agentsByParent, listedSteps };
}

function buildHostTree(
  hostId: string,
  hostSessions: SessionSummary[],
  hostTasks: TaskSummary[],
  hostProjects: ReadonlyArray<Project>,
  sources: WorkflowSources,
  index: HomeSessionIndex
): HomeNode[] {
  const byRawId: Map<string, SessionSummary> = new Map();
  for (let i = 0; i < hostSessions.length; i++) {
    const s = hostSessions[i];
    if (s.origin === 'bot_main' || s.origin === 'bot_work') continue;
    byRawId.set(rawSessionId(s), s);
  }

  const registeredProjectPaths = registeredProjectPathKeys(hostProjects);
  const scratchSessionPaths = new Set<string>();
  byRawId.forEach((s: SessionSummary): void => {
    if (!isSessionScratch(s)) return;
    const normalized = normalizeProjectPathKey(s.projectPath);
    if (normalized.length > 0) scratchSessionPaths.add(normalized);
  });

  const isArchived = (rawId: string): boolean => {
    const seen: Set<string> = new Set();
    let current: string | undefined = rawId;
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      const s = byRawId.get(current);
      if (s === undefined) return false;
      if (s.archivedAt !== undefined) return true;
      current = rawParentId(s);
    }
    return false;
  };

  const liveTasks = hostTasks.filter((t: TaskSummary): boolean => t.archivedAt === undefined && !sources.recorded(t));

  /**
   * Whether a session shows in another row: below the one that started it or, started by a step's
   * agent, below that step for as long as its workflow has a row and knows the step's session. An
   * older computer names only the one of a step's last round.
   */
  const showsBelow = (session: SessionSummary): boolean => {
    const seen: Set<string> = new Set([fullSessionKey(session)]);
    let key = fullParentKey(session);
    while (key !== undefined && !seen.has(key)) {
      seen.add(key);
      if (index.listedSteps.has(key)) return true;
      const above = index.byFullId.get(key);
      if (above === undefined || above.origin === 'task') return false;
      if (above.origin !== 'subagent') return true;
      key = fullParentKey(above);
    }
    return false;
  };

  // Each session or step owns its agents, including agents they dispatch in turn.
  const homeRowsUnder = (
    fullId: string, level: number, seen: Set<string>, subagents: SessionSummary[]
  ): HomeChild[] => {
    const out: HomeChild[] = [];
    const kids = index.kidsByParent.get(fullId) ?? [];
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      const kidKey = fullSessionKey(kid);
      if (seen.has(kidKey)) continue;
      seen.add(kidKey);
      const kidAgents: SessionSummary[] = [];
      const nested = homeRowsUnder(kidKey, 2, seen, kidAgents);
      out.push(makeSessionChild(kid, level, kidAgents));
      for (let j = 0; j < nested.length; j++) out.push(nested[j]);
    }
    const agents = index.agentsByParent.get(fullId) ?? [];
    for (let i = 0; i < agents.length; i++) {
      const agentKey = fullSessionKey(agents[i]);
      if (seen.has(agentKey)) continue;
      seen.add(agentKey);
      subagents.push(agents[i]);
      const nested = homeRowsUnder(agentKey, level, seen, subagents);
      for (let j = 0; j < nested.length; j++) out.push(nested[j]);
    }
    return out;
  };

  const nodes: HomeNode[] = [];

  // Top-level user sessions.
  byRawId.forEach((summary: SessionSummary, rawId: string): void => {
    if (!isUserOrigin(summary) || isArchived(rawId)) return;
    if (showsBelow(summary)) return;
    const key = fullSessionKey(summary);
    const seen: Set<string> = new Set([key]);
    const subagents: SessionSummary[] = [];
    const children = homeRowsUnder(key, 1, seen, subagents);
    annotatePlaces(children);
    const ownWaits = sessionWaits(summary);
    const ownRuns = sessionWorking(summary);
    const needsYou = ownWaits || subagents.some(sessionWaits) || children.some((c: HomeChild): boolean => c.waits);
    const running = ownRuns || subagents.some(sessionWorking) || children.some((c: HomeChild): boolean => c.running);
    let requests = (ownWaits ? 1 : 0) + subagents.filter(sessionWaits).length;
    for (let i = 0; i < children.length; i++) {
      if (children[i].waits) requests += 1;
    }
    const group: HomeGroupKind = needsYou ? 'needs_you' : running ? 'running' : 'recent';
    const pinnedAt = summary.pinnedAt ?? (summary.pinned === true ? summary.updatedAt : undefined);
    nodes.push({
      id: `${hostId}/${rawId}`,
      hostId,
      hostName: summary.hostName,
      kind: 'session',
      session: summary,
      children,
      subagents,
      createdAt: summary.createdAt ?? summary.updatedAt,
      updatedAt: summary.updatedAt,
      pinnedAt,
      pinScope: summary.pinScope,
      projectPath: summary.projectPath,
      scratch: isSessionScratch(summary),
      needsYou,
      ownWaits,
      running,
      requests,
      failed: summary.phase === 'error',
      opensByItself: children.some((c: HomeChild): boolean => c.running || c.waits),
      group,
    });
  });

  // Workflow task nodes.
  for (let i = 0; i < liveTasks.length; i++) {
    const task = liveTasks[i];
    const seen: Set<string> = new Set();
    const children: HomeChild[] = [];
    const source = task.from ? byRawId.get(stripHostPrefix(hostId, task.from.sessionId)) : undefined;
    const started = startedTaskSteps(task);
    for (let j = 0; j < started.length; j++) {
      const step = started[j];
      const sessionKey = step.sessionId && step.sessionId.length > 0 ? stepSessionKey(hostId, step.sessionId) : undefined;
      const stepSession = sessionKey !== undefined ? index.byFullId.get(sessionKey) : undefined;
      const stepSubagents: SessionSummary[] = [];
      let nested: HomeChild[] = [];
      for (const round of taskStepSessions(step)) {
        const key = stepSessionKey(hostId, round);
        if (seen.has(key)) continue;
        seen.add(key);
        // The row is of the last round, so it has the agents of that one alone.
        nested = nested.concat(homeRowsUnder(key, 2, seen, key === sessionKey ? stepSubagents : []));
      }
      children.push(makeStepChild(hostId, step, stepSession, stepSubagents));
      for (let k = 0; k < nested.length; k++) children.push(nested[k]);
    }
    annotatePlaces(children);
    // A cancelled workflow's steps never put the stopped workflow back into Needs you or Running.
    const activeChildren = task.status === 'cancelled'
      ? children.filter((c: HomeChild): boolean => c.kind !== 'step')
      : children;
    const stepSessionWaits = activeChildren.some((c: HomeChild): boolean => c.kind === 'step' && c.waits);
    const needsYouSteps = task.steps.filter((s: TaskStepSummary): boolean => s.state === 'needs_you' && s.heldByUser === undefined);
    let hasUnloadedNeedsYouStep = false;
    if (needsYouSteps.length === 0) {
      hasUnloadedNeedsYouStep = !activeChildren.some((c: HomeChild): boolean => c.kind === 'step' && c.session !== undefined);
    } else {
      hasUnloadedNeedsYouStep = needsYouSteps.some((step: TaskStepSummary): boolean =>
        !activeChildren.some((c: HomeChild): boolean =>
          c.kind === 'step' && c.step?.id === step.id && c.session !== undefined));
    }
    const failed = hasActiveTaskError(task);
    const ownWaits = hasOwnBlockingTaskNeed(task, stepSessionWaits, hasUnloadedNeedsYouStep) || failed;
    const ownRuns = task.status === 'running' && task.running;
    const needsYou = ownWaits || activeChildren.some((c: HomeChild): boolean => c.waits);
    const running = ownRuns || activeChildren.some((c: HomeChild): boolean => c.running);
    let requests = ownWaits ? 1 : 0;
    for (let j = 0; j < activeChildren.length; j++) {
      const child = activeChildren[j];
      if (child.session !== undefined && sessionWaits(child.session)) requests += 1;
      for (let k = 0; k < child.subagents.length; k++) {
        if (sessionWaits(child.subagents[k])) requests += 1;
      }
    }
    const scratchTask = isScratchWorkflowTask(
      hostId,
      task,
      source,
      byRawId,
      registeredProjectPaths,
      scratchSessionPaths
    );
    const group: HomeGroupKind = needsYou ? 'needs_you' : (running || task.status === 'running') ? 'running' : 'recent';
    nodes.push({
      id: `${hostId}/task/${task.id}`,
      hostId,
      hostName: task.hostName,
      kind: 'task',
      task,
      children,
      subagents: [],
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      pinnedAt: task.pinnedAt,
      pinScope: task.pinScope,
      projectPath: source?.projectPath ?? task.projectPath,
      scratch: scratchTask,
      needsYou,
      ownWaits,
      running,
      requests,
      failed,
      opensByItself: false,
      group,
    });
  }

  return nodes;
}

/**
 * Groups sessions and workflow tasks across connected/cached hosts into Needs you / Running / Recent,
 * replicating Kettu for iOS HomeTree.swift. `others` have no row here, yet a workflow may have come
 * from one: archived conversations and Bot chats.
 */
export function buildHomeGroups(
  sessions: ReadonlyArray<SessionSummary>,
  tasks: ReadonlyArray<TaskSummary>,
  taskSessions: ReadonlyArray<SessionSummary>,
  hostFilterId: string | null,
  projectsByHost?: Record<string, Project[]>,
  others: ReadonlyArray<SessionSummary> = []
): HomeGroups {
  const hostIds: Set<string> = new Set();
  const sessionsByHost: Map<string, SessionSummary[]> = new Map();
  const tasksByHost: Map<string, TaskSummary[]> = new Map();

  const addSession = (s: SessionSummary): void => {
    if (hostFilterId !== null && hostFilterId.length > 0 && s.hostId !== hostFilterId) return;
    hostIds.add(s.hostId);
    const list = sessionsByHost.get(s.hostId) ?? [];
    list.push(s);
    sessionsByHost.set(s.hostId, list);
  };

  for (let i = 0; i < sessions.length; i++) addSession(sessions[i]);
  for (let i = 0; i < taskSessions.length; i++) addSession(taskSessions[i]);

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (hostFilterId !== null && hostFilterId.length > 0 && t.hostId !== hostFilterId) continue;
    hostIds.add(t.hostId);
    const list = tasksByHost.get(t.hostId) ?? [];
    list.push(t);
    tasksByHost.set(t.hostId, list);
  }

  const needsYou: HomeNode[] = [];
  const running: HomeNode[] = [];
  const recent: HomeNode[] = [];
  const sources = new WorkflowSources(sessions, others);
  const index = buildSessionIndex(sessions, taskSessions, tasks, sources);

  hostIds.forEach((hostId: string): void => {
    const nodes = buildHostTree(
      hostId,
      sessionsByHost.get(hostId) ?? [],
      tasksByHost.get(hostId) ?? [],
      projectsByHost !== undefined ? (projectsByHost[hostId] ?? []) : [],
      sources,
      index
    );
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.group === 'needs_you') needsYou.push(node);
      else if (node.group === 'running') running.push(node);
      else recent.push(node);
    }
  });

  needsYou.sort(latestFirst);
  running.sort(latestFirst);
  recent.sort(pinnedFirst);

  let totalNeedsYou = 0;
  for (let i = 0; i < needsYou.length; i++) {
    totalNeedsYou += Math.max(1, needsYou[i].requests);
  }

  return { needsYou, running, recent, totalNeedsYou };
}

/** Display title for a HomeNode (session title or workflow task title). */
export function homeNodeTitle(node: HomeNode): string {
  if (node.session !== undefined) return node.session.title;
  if (node.task !== undefined) return node.task.title;
  return '';
}

/** Raw parent id without host prefix, matching desktop `sessionOrder` entries. */
export function homeNodeParentId(node: HomeNode): string {
  if (node.kind === 'task' && node.task !== undefined) {
    return node.task.id;
  }
  const prefix = node.hostId + '/';
  return node.id.startsWith(prefix) ? node.id.substring(prefix.length) : node.id;
}

/** The waiting session directly responsible for a node's prompt (self, subagent, or child). */
export function homeNodeAskingSession(node: HomeNode): SessionSummary | undefined {
  if (node.session !== undefined && (node.session.phase === 'needs_you' || node.session.pendingRequestCount > 0)) {
    return node.session;
  }
  for (let i = 0; i < node.subagents.length; i++) {
    const a = node.subagents[i];
    if (a.phase === 'needs_you' || a.pendingRequestCount > 0) return a;
  }
  const skipSteps = node.kind === 'task' && node.task?.status === 'cancelled';
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (skipSteps && child.kind === 'step') continue;
    if (!child.waits) continue;
    if (child.session !== undefined && (child.session.phase === 'needs_you' || child.session.pendingRequestCount > 0)) {
      return child.session;
    }
    for (let j = 0; j < child.subagents.length; j++) {
      const sa = child.subagents[j];
      if (sa.phase === 'needs_you' || sa.pendingRequestCount > 0) return sa;
    }
  }
  return undefined;
}

/** The title of what waits for the user under a node: the parent itself, else the asking child. */
export function homeNodeWaitingTitle(node: HomeNode): string {
  if (node.ownWaits) return homeNodeTitle(node);
  const asking = homeNodeAskingSession(node);
  return asking !== undefined && asking.title.length > 0 ? asking.title : homeNodeTitle(node);
}

/** The session whose turn is running under a node: its own, else its first running child's. */
export function homeNodeRunningSession(node: HomeNode): SessionSummary | undefined {
  if (node.session !== undefined && node.session.phase === 'running') return node.session;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child.running && child.session !== undefined) return child.session;
  }
  return node.session;
}

/** True when a parent session or task has completed work the user has not seen yet. */
export function homeNodeUnseen(node: HomeNode): boolean {
  if (node.session !== undefined && node.session.unread) return true;
  if (node.task !== undefined && node.task.unread) return true;
  return false;
}
