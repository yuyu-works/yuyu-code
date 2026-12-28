// Home tree grouping ported from Kettu for iOS HomeTree.swift & TreeRows.swift:
// folds each workflow task's origin conversation and started steps (and any user sub-sessions)
// under one collapsible parent node, with precomputed TreePlace connector geometry.

import type { SessionSummary } from './DomainModels';
import type { TaskStepSummary, TaskSummary } from './WorkflowModels';
import { startedTaskSteps } from './WorkflowModels';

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
  /** True for the conversation whose suggestion card started the task ("Started here"). */
  startedHere: boolean;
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

function fullSessionId(hostId: string, rawId: string): string {
  const prefix = hostId + '/';
  return rawId.startsWith(prefix) ? rawId : prefix + rawId;
}

function sessionWaits(s: SessionSummary): boolean {
  return s.phase === 'needs_you' || s.pendingRequestCount > 0;
}

function sessionWorking(s: SessionSummary): boolean {
  return s.phase === 'running';
}

function isUserOrigin(s: SessionSummary): boolean {
  return s.origin === undefined || s.origin === 'user';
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
  subagents: SessionSummary[],
  startedHere: boolean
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
    startedHere,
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
  const running = step.state === 'running' || subagents.some(sessionWorking);
  const sid = step.sessionId !== undefined && step.sessionId.length > 0
    ? fullSessionId(hostId, step.sessionId)
    : undefined;
  return {
    kind: 'step',
    id: `step/${step.id}`,
    level: 1,
    session,
    step,
    sessionId: sid,
    subagents,
    startedHere: false,
    waits,
    running,
    agentId: step.agentId ?? session?.agentId,
    placeFirst: false,
    placeLast: false,
    placeOuterLast: true,
  };
}

function buildHostTree(
  hostId: string,
  hostSessions: SessionSummary[],
  hostTasks: TaskSummary[]
): HomeNode[] {
  const byRawId: Map<string, SessionSummary> = new Map();
  for (let i = 0; i < hostSessions.length; i++) {
    const s = hostSessions[i];
    if (s.origin === 'bot_main' || s.origin === 'bot_work') continue;
    byRawId.set(rawSessionId(s), s);
  }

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

  const kidsMap: Map<string, SessionSummary[]> = new Map();
  const agentsMap: Map<string, SessionSummary[]> = new Map();

  byRawId.forEach((s: SessionSummary): void => {
    if (s.archivedAt !== undefined) return;
    const pId = rawParentId(s);
    if (pId === undefined) return;
    if (isUserOrigin(s)) {
      const list = kidsMap.get(pId) ?? [];
      list.push(s);
      kidsMap.set(pId, list);
    } else if (s.origin === 'subagent') {
      const list = agentsMap.get(pId) ?? [];
      list.push(s);
      agentsMap.set(pId, list);
    }
  });

  kidsMap.forEach((list: SessionSummary[]): void => { list.sort(oldestFirst); });
  agentsMap.forEach((list: SessionSummary[]): void => { list.sort(oldestFirst); });

  const liveTasks: TaskSummary[] = [];
  const stepSessions: Set<string> = new Set();
  for (let i = 0; i < hostTasks.length; i++) {
    const t = hostTasks[i];
    for (let j = 0; j < t.steps.length; j++) {
      const sid = t.steps[j].sessionId;
      if (sid !== undefined && sid.length > 0) {
        stepSessions.add(stripHostPrefix(hostId, sid));
      }
    }
    if (t.archivedAt === undefined) {
      liveTasks.push(t);
    }
  }

  // A task started from a top-level conversation claims its row and hangs it first as "Started here".
  const sortedTasksDesc = liveTasks.slice().sort((a: TaskSummary, b: TaskSummary): number => b.createdAt - a.createdAt);
  const startedFrom: Map<string, string> = new Map();
  const origins: Map<string, string> = new Map();
  for (let i = 0; i < sortedTasksDesc.length; i++) {
    const task = sortedTasksDesc[i];
    const originId = task.from?.sessionId;
    if (originId === undefined || originId.length === 0) continue;
    if (startedFrom.has(originId)) continue;
    const summary = byRawId.get(originId);
    if (summary === undefined || !isUserOrigin(summary)) continue;
    if (summary.parentId !== undefined && summary.parentId.length > 0) continue;
    if (isArchived(originId)) continue;
    startedFrom.set(originId, task.id);
    origins.set(task.id, originId);
  }

  // Each session or step owns its agents, including agents they dispatch in turn.
  const homeRowsUnder = (
    rawId: string, level: number, seen: Set<string>, subagents: SessionSummary[]
  ): HomeChild[] => {
    const out: HomeChild[] = [];
    const kids = kidsMap.get(rawId) ?? [];
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      const kidRaw = rawSessionId(kid);
      if (seen.has(kidRaw)) continue;
      seen.add(kidRaw);
      const kidAgents: SessionSummary[] = [];
      const nested = homeRowsUnder(kidRaw, 2, seen, kidAgents);
      out.push(makeSessionChild(kid, level, kidAgents, false));
      for (let j = 0; j < nested.length; j++) out.push(nested[j]);
    }
    const agents = agentsMap.get(rawId) ?? [];
    for (let i = 0; i < agents.length; i++) {
      const agentRaw = rawSessionId(agents[i]);
      if (seen.has(agentRaw)) continue;
      seen.add(agentRaw);
      subagents.push(agents[i]);
      const nested = homeRowsUnder(agentRaw, level, seen, subagents);
      for (let j = 0; j < nested.length; j++) out.push(nested[j]);
    }
    return out;
  };

  const nodes: HomeNode[] = [];

  // Top-level user sessions.
  byRawId.forEach((summary: SessionSummary, rawId: string): void => {
    if (!isUserOrigin(summary) || isArchived(rawId)) return;
    const pId = rawParentId(summary);
    if (pId !== undefined && (byRawId.has(pId) || stepSessions.has(pId))) {
      return;
    }
    if (startedFrom.has(rawId)) return;
    const seen: Set<string> = new Set([rawId]);
    const subagents: SessionSummary[] = [];
    const children = homeRowsUnder(rawId, 1, seen, subagents);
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
      projectPath: summary.projectPath,
      scratch: summary.scratch === true || summary.projectName.length === 0,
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
    let originUpdatedAt = 0;
    const originId = origins.get(task.id);
    if (originId !== undefined) {
      const origin = byRawId.get(originId);
      if (origin !== undefined) {
        seen.add(originId);
        originUpdatedAt = origin.updatedAt;
        const originAgents: SessionSummary[] = [];
        const nested = homeRowsUnder(originId, 2, seen, originAgents);
        children.push(makeSessionChild(origin, 1, originAgents, true));
        for (let j = 0; j < nested.length; j++) children.push(nested[j]);
      }
    }
    const started = startedTaskSteps(task);
    for (let j = 0; j < started.length; j++) {
      const step = started[j];
      const sessionId = step.sessionId ? stripHostPrefix(hostId, step.sessionId) : undefined;
      const stepSession = sessionId ? byRawId.get(sessionId) : undefined;
      const stepSubagents: SessionSummary[] = [];
      let nested: HomeChild[] = [];
      if (sessionId && !seen.has(sessionId)) {
        seen.add(sessionId);
        nested = homeRowsUnder(sessionId, 2, seen, stepSubagents);
      }
      children.push(makeStepChild(hostId, step, stepSession, stepSubagents));
      for (let k = 0; k < nested.length; k++) children.push(nested[k]);
    }
    annotatePlaces(children);
    const ownWaits = task.status === 'running' && task.needsYou;
    const ownRuns = task.status === 'running' && task.running;
    const needsYou = ownWaits || children.some((c: HomeChild): boolean => c.waits);
    const running = ownRuns || children.some((c: HomeChild): boolean => c.running);
    let requests = 0;
    for (let j = 0; j < children.length; j++) {
      const child = children[j];
      if (child.kind === 'step') {
        const ownSessionWaits = child.session !== undefined && sessionWaits(child.session);
        if (!ownSessionWaits && child.waits) requests += 1;
      } else if (child.waits) {
        requests += 1;
      }
    }
    if (ownWaits) {
      let stepNeedsCount = 0;
      for (let j = 0; j < task.steps.length; j++) {
        if (task.steps[j].state === 'needs_you') stepNeedsCount += 1;
      }
      requests += Math.max(1, stepNeedsCount);
    }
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
      updatedAt: Math.max(task.updatedAt, originUpdatedAt),
      pinnedAt: task.pinnedAt,
      projectPath: task.projectPath,
      scratch: false,
      needsYou,
      ownWaits,
      running,
      requests,
      failed: task.status === 'running' && task.error,
      opensByItself: false,
      group,
    });
  }

  return nodes;
}

/**
 * Groups sessions and workflow tasks across connected/cached hosts into Needs you / Running / Recent,
 * replicating Kettu for iOS HomeTree.swift.
 */
export function buildHomeGroups(
  sessions: ReadonlyArray<SessionSummary>,
  tasks: ReadonlyArray<TaskSummary>,
  taskSessions: ReadonlyArray<SessionSummary>,
  hostFilterId: string | null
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

  hostIds.forEach((hostId: string): void => {
    const nodes = buildHostTree(
      hostId,
      sessionsByHost.get(hostId) ?? [],
      tasksByHost.get(hostId) ?? []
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
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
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
