// Desktop-ordered project session grouping, Home project aggregation, and local Home Bot ordering,
// ported 1:1 from Kettu for iOS ProjectSessionOrder.swift, HomeProjects.swift, and HomeBotsSection.swift.

import type { BotView } from './BotModels';
import type { HostSummary, NoProject, Project, SessionSort, SessionSummary } from './DomainModels';
import type { HomeNode } from './HomeTree';
import {
  homeNodeParentId,
  homeNodeRunningSession,
  homeNodeTitle,
  homeNodeUnseen,
  normalizeProjectPathKey,
} from './HomeTree';
import type { ContainerPinScope } from './PinModels';
import { effectiveContainerPinScope, effectiveSessionPinScope } from './PinModels';
import type { TaskSummary } from './WorkflowModels';
import { WorkflowPairs, workflowSourceId } from './WorkflowReturn';

export type ProjectSessionGroupKind = 'pinned' | 'today' | 'yesterday' | 'this_week' | 'month' | 'all';

export interface ProjectSessionGroup {
  key: string;
  kind: ProjectSessionGroupKind;
  monthYear?: number;
  monthIndex?: number;
  nodes: HomeNode[];
}

export type UnlistedOrderPlacement = 'top' | 'bottom';

export interface DateBucketResult {
  kind: 'today' | 'yesterday' | 'this_week' | 'month';
  key: string;
  monthYear?: number;
  monthIndex?: number;
}

/** Computes Today / Yesterday / Earlier this week / Month bucket for an epoch-ms timestamp. */
export function computeDateBucket(ms: number, nowMs: number = Date.now(), weekStartsOn: number = 0): DateBucketResult {
  const date = new Date(ms);
  const now = new Date(nowMs);
  const nowDayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dateDayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (dateDayStart >= nowDayStart) {
    return { kind: 'today', key: 'today' };
  }
  const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (dateDayStart === yesterdayStart) {
    return { kind: 'yesterday', key: 'yesterday' };
  }
  const normalizedWeekStart = ((weekStartsOn % 7) + 7) % 7;
  const daysSinceWeekStart = ((now.getDay() - normalizedWeekStart) + 7) % 7;
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceWeekStart).getTime();
  if (dateDayStart >= weekStart) {
    return { kind: 'this_week', key: 'this_week' };
  }
  const year = date.getFullYear();
  const month = date.getMonth();
  return { kind: 'month', key: `month:${year}-${month}`, monthYear: year, monthIndex: month };
}

function compareLatest(a: HomeNode, b: HomeNode): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  const pa = homeNodeParentId(a);
  const pb = homeNodeParentId(b);
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

function compareNewest(a: HomeNode, b: HomeNode): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  const pa = homeNodeParentId(a);
  const pb = homeNodeParentId(b);
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

function comparePinOrder(a: HomeNode, b: HomeNode): number {
  const x = a.pinnedAt ?? 0;
  const y = b.pinnedAt ?? 0;
  if (x !== y) return x - y;
  const pa = homeNodeParentId(a);
  const pb = homeNodeParentId(b);
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

function compareByName(a: HomeNode, b: HomeNode): number {
  const ta = homeNodeTitle(a);
  const tb = homeNodeTitle(b);
  const cmp = ta.localeCompare(tb, undefined, { sensitivity: 'base', numeric: true });
  if (cmp !== 0) return cmp;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  const pa = homeNodeParentId(a);
  const pb = homeNodeParentId(b);
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

/** Sorts a list of HomeNodes according to desktop's SessionSort + optional custom order. */
export function sortProjectNodes(
  nodes: ReadonlyArray<HomeNode>,
  sort: SessionSort,
  order: ReadonlyArray<string> | undefined,
  unlisted: UnlistedOrderPlacement,
): HomeNode[] {
  const copy = nodes.slice();
  if (sort === 'activity') {
    copy.sort(compareLatest);
    return copy;
  }
  if (sort === 'created') {
    copy.sort(compareNewest);
    return copy;
  }
  if (sort === 'pin') {
    copy.sort(comparePinOrder);
    return copy;
  }
  if (sort === 'name') {
    copy.sort(compareByName);
    return copy;
  }
  // custom order
  const rank = new Map<string, number>();
  if (order !== undefined) {
    for (let i = 0; i < order.length; i++) {
      if (!rank.has(order[i])) {
        rank.set(order[i], i);
      }
    }
  }
  copy.sort((a: HomeNode, b: HomeNode): number => {
    const rx = rank.get(homeNodeParentId(a));
    const ry = rank.get(homeNodeParentId(b));
    if (rx !== undefined && ry !== undefined) return rx - ry;
    if (rx !== undefined && ry === undefined) return unlisted === 'bottom' ? -1 : 1;
    if (rx === undefined && ry !== undefined) return unlisted === 'top' ? -1 : 1;
    return unlisted === 'top' ? compareNewest(a, b) : comparePinOrder(a, b);
  });
  return copy;
}

/**
 * Which workflows go below their conversation: not one the user pinned away from it, nor one in an
 * order the user set by hand.
 */
function workflowPairs(
  nodes: ReadonlyArray<HomeNode>,
  sort: SessionSort,
  pinnedSort: SessionSort,
): WorkflowPairs<HomeNode> {
  const pinned: Set<string> = new Set();
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].session !== undefined && effectiveSessionPinScope(nodes[i].pinnedAt, nodes[i].pinScope) === 'project') pinned.add(nodes[i].session!.id);
  }
  return new WorkflowPairs<HomeNode>(
    nodes,
    (node: HomeNode): TaskSummary | undefined => {
      if (node.task === undefined) return undefined;
      if (effectiveSessionPinScope(node.pinnedAt, node.pinScope) !== 'project') return sort === 'custom' ? undefined : node.task;
      return pinnedSort !== 'custom' && pinned.has(workflowSourceId(node.task) ?? '') ? node.task : undefined;
    },
    (node: HomeNode): string | undefined => node.session?.id,
  );
}

/**
 * Groups a project's sessions and tasks in exact desktop sidebar order:
 * pinned rows first (in Pinned group's order), then the rest grouped by day/month for
 * `activity` / `created`, or as a single `all` group for `name` / `custom`.
 */
export function groupProjectSessions(
  nodes: ReadonlyArray<HomeNode>,
  sort: SessionSort,
  order: ReadonlyArray<string> | undefined,
  pinnedSort: SessionSort,
  pinnedOrder: ReadonlyArray<string> | undefined,
  nowMs: number = Date.now(),
  weekStartsOn: number = 0,
): ProjectSessionGroup[] {
  const pairs = workflowPairs(nodes, sort, pinnedSort);
  const pinned: HomeNode[] = [];
  const rest: HomeNode[] = [];
  for (let i = 0; i < pairs.rest.length; i++) {
    if (effectiveSessionPinScope(pairs.rest[i].pinnedAt, pairs.rest[i].pinScope) === 'project') {
      pinned.push(pairs.rest[i]);
    } else {
      rest.push(pairs.rest[i]);
    }
  }
  const groups: ProjectSessionGroup[] = [];
  if (pinned.length > 0) {
    groups.push({
      key: 'pinned',
      kind: 'pinned',
      nodes: sortProjectNodes(pinned, pinnedSort, pinnedOrder, 'bottom'),
    });
  }
  const ordered = sortProjectNodes(rest, sort, order, 'top');
  if (sort === 'activity' || sort === 'created') {
    for (let i = 0; i < ordered.length; i++) {
      const node = ordered[i];
      const at = sort === 'created' ? node.createdAt : node.updatedAt;
      const bucket = computeDateBucket(at, nowMs, weekStartsOn);
      const last = groups.length > 0 ? groups[groups.length - 1] : undefined;
      if (last !== undefined && last.key === bucket.key) {
        last.nodes.push(node);
      } else {
        groups.push({
          key: bucket.key,
          kind: bucket.kind,
          monthYear: bucket.monthYear,
          monthIndex: bucket.monthIndex,
          nodes: [node],
        });
      }
    }
  } else if (ordered.length > 0) {
    groups.push({
      key: 'all',
      kind: 'all',
      nodes: ordered,
    });
  }
  for (let i = 0; i < groups.length; i++) groups[i].nodes = pairs.place(groups[i].nodes);
  return groups;
}

export function orderProjectTreeNodes(
  nodes: ReadonlyArray<HomeNode>,
  sort: SessionSort,
  order: ReadonlyArray<string> | undefined,
  pinnedSort: SessionSort = 'pin',
  pinnedOrder: ReadonlyArray<string> | undefined = undefined,
): HomeNode[] {
  const pairs = workflowPairs(nodes, sort, pinnedSort);
  const pinned: HomeNode[] = [];
  const rest: HomeNode[] = [];
  for (let i = 0; i < pairs.rest.length; i++) {
    if (effectiveSessionPinScope(pairs.rest[i].pinnedAt, pairs.rest[i].pinScope) === 'project') {
      pinned.push(pairs.rest[i]);
    } else {
      rest.push(pairs.rest[i]);
    }
  }
  const sortedPinned = pinned.length > 0 ? sortProjectNodes(pinned, pinnedSort, pinnedOrder, 'bottom') : [];
  const sortedRest = rest.length > 0 ? sortProjectNodes(rest, sort, order, 'top') : [];
  return pairs.place(sortedPinned.concat(sortedRest));
}

/** Returns true when a HomeNode's title, branch, or any child session matches `query`. */
export function homeNodeMatchesQuery(node: HomeNode, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  if (homeNodeTitle(node).toLowerCase().includes(needle)) return true;
  if (node.session !== undefined && node.session.branch !== undefined &&
    node.session.branch.toLowerCase().includes(needle)) {
    return true;
  }
  if (node.task !== undefined && node.task.branch !== undefined &&
    node.task.branch.toLowerCase().includes(needle)) {
    return true;
  }
  for (let i = 0; i < node.children.length; i++) {
    const s = node.children[i].session;
    if (s === undefined) continue;
    if (s.title.toLowerCase().includes(needle)) return true;
    if (s.branch !== undefined && s.branch.toLowerCase().includes(needle)) return true;
  }
  return false;
}

// MARK: - Home Projects aggregation & priority line

export type HomeProjectLineKind = 'waiting' | 'running' | 'stopped' | 'unread' | 'latest' | 'empty';

export interface HomeProjectLine {
  kind: HomeProjectLineKind;
  nodes: HomeNode[];
  stoppedSummary?: SessionSummary;
  stoppedKind?: 'limit' | 'failed';
}

export interface HomeProjectRowModel {
  id: string;
  hostId: string;
  hostName: string;
  project?: Project;
  noProjectPinnedAt?: number;
  noProjectPinScope?: 'sidebar';
  nodes: HomeNode[];
  updatedAt: number;
  line: HomeProjectLine;
  runningSession?: SessionSummary;
  unreadSessions: SessionSummary[];
  unreadTasks: TaskSummary[];
  hasUnread: boolean;
  panelSession?: SessionSummary;
}

function isLimitOrFailedSummary(summary: SessionSummary): 'limit' | 'failed' | undefined {
  const reason = summary.lastTurn?.reason ?? summary.lastTurnReason;
  if (reason === 'limit') return 'limit';
  if (reason === 'failed' || summary.phase === 'error' || summary.status === 'failed') return 'failed';
  return undefined;
}

/** Computes the priority second line of a Home project row: waiting -> running -> stopped -> unread -> latest -> empty. */
export function computeHomeProjectLine(nodes: ReadonlyArray<HomeNode>): HomeProjectLine {
  const waiting: HomeNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].needsYou) waiting.push(nodes[i]);
  }
  if (waiting.length > 0) {
    return { kind: 'waiting', nodes: waiting };
  }
  const running: HomeNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].group === 'running' && !nodes[i].stale) running.push(nodes[i]);
  }
  if (running.length > 0) {
    return { kind: 'running', nodes: running };
  }
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.session === undefined) continue;
    const stopKind = isLimitOrFailedSummary(node.session);
    if (stopKind !== undefined && (i === 0 || (node.session.attention !== undefined && node.session.attention !== 'none') || node.session.unread)) {
      return { kind: 'stopped', nodes: [node], stoppedSummary: node.session, stoppedKind: stopKind };
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    if (homeNodeUnseen(nodes[i])) {
      return { kind: 'unread', nodes: [nodes[i]] };
    }
  }
  if (nodes.length > 0) {
    return { kind: 'latest', nodes: [nodes[0]] };
  }
  return { kind: 'empty', nodes: [] };
}

function compareNodeLatestDesc(a: HomeNode, b: HomeNode): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function buildHomeProjectRowModel(
  host: HostSummary,
  project: Project | undefined,
  nodes: HomeNode[],
  noProject?: NoProject,
): HomeProjectRowModel {
  const sortedNodes = nodes.slice().sort(compareNodeLatestDesc);
  const line = computeHomeProjectLine(sortedNodes);
  let runningSession: SessionSummary | undefined = undefined;
  if (line.kind === 'running' && line.nodes.length === 1) {
    runningSession = homeNodeRunningSession(line.nodes[0]);
  }
  const unreadSessions: SessionSummary[] = [];
  const unreadTasks: TaskSummary[] = [];
  let panelSession: SessionSummary | undefined = undefined;
  let fallbackPanelSession: SessionSummary | undefined = undefined;
  for (let i = 0; i < sortedNodes.length; i++) {
    const node = sortedNodes[i];
    if (node.session !== undefined) {
      if (node.session.unread) unreadSessions.push(node.session);
      if (fallbackPanelSession === undefined) fallbackPanelSession = node.session;
      if (panelSession === undefined && node.session.worktree === undefined) panelSession = node.session;
    }
    if (node.task !== undefined && node.task.unread) {
      unreadTasks.push(node.task);
    }
    for (let j = 0; j < node.children.length; j++) {
      const cs = node.children[j].session;
      if (cs !== undefined && cs.unread) unreadSessions.push(cs);
    }
  }
  const updatedAt = sortedNodes.length > 0 ? sortedNodes[0].updatedAt : (project?.lastOpenedAt ?? 0);
  const row: HomeProjectRowModel = {
    id: `${host.id}/${project !== undefined ? project.path : ':none'}`,
    hostId: host.id,
    hostName: host.name,
    project,
    nodes: sortedNodes,
    updatedAt,
    line,
    runningSession,
    unreadSessions,
    unreadTasks,
    hasUnread: unreadSessions.length > 0 || unreadTasks.length > 0,
    panelSession: panelSession ?? fallbackPanelSession,
  };
  if (project === undefined && noProject !== undefined) {
    if (noProject.pinnedAt !== undefined) row.noProjectPinnedAt = noProject.pinnedAt;
    if (noProject.pinScope !== undefined) row.noProjectPinScope = noProject.pinScope;
  }
  return row;
}

export function projectRowPinnedAt(row: HomeProjectRowModel): number | undefined {
  return row.project !== undefined ? row.project.pinnedAt : row.noProjectPinnedAt;
}

export function projectRowPinScope(row: HomeProjectRowModel): ContainerPinScope | null {
  if (row.project !== undefined) {
    return effectiveContainerPinScope(row.project.pinnedAt, row.project.pinScope);
  }
  return effectiveContainerPinScope(row.noProjectPinnedAt, row.noProjectPinScope);
}

export function isProjectRowPinned(row: HomeProjectRowModel): boolean {
  return projectRowPinnedAt(row) !== undefined;
}

interface IndexedProject {
  index: number;
  project: Project;
}

export function orderPinnedProjects(
  pinned: ReadonlyArray<Project>,
  pinnedOrder: ReadonlyArray<string> | undefined,
): Project[] {
  if (pinned.length <= 1) return pinned.slice();
  const rank = new Map<string, number>();
  if (pinnedOrder !== undefined) {
    for (let i = 0; i < pinnedOrder.length; i++) {
      if (!rank.has(pinnedOrder[i])) rank.set(pinnedOrder[i], i);
    }
  }
  const indexed: IndexedProject[] = [];
  for (let i = 0; i < pinned.length; i++) {
    indexed.push({ index: i, project: pinned[i] });
  }
  indexed.sort((a: IndexedProject, b: IndexedProject): number => {
    const ra = rank.get(a.project.path);
    const rb = rank.get(b.project.path);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    const pa = a.project.pinnedAt ?? 0;
    const pb = b.project.pinnedAt ?? 0;
    if (pa !== pb) return pa - pb;
    return a.index - b.index;
  });
  const out: Project[] = [];
  for (let i = 0; i < indexed.length; i++) {
    out.push(indexed[i].project);
  }
  return out;
}

/**
 * Maps normalized project primary paths, secondary folders, and repositories of active projects
 * back to each owning project's canonical `project.path`.
 */
export function activeProjectOwnerByPath(hostProjects: ReadonlyArray<Project>): Map<string, string> {
  const ownerByPath = new Map<string, string>();
  for (let i = 0; i < hostProjects.length; i++) {
    const project = hostProjects[i];
    if (project.archivedAt !== undefined) continue;
    const primary = normalizeProjectPathKey(project.path);
    if (primary.length > 0 && !ownerByPath.has(primary)) ownerByPath.set(primary, project.path);
  }
  // A linked folder or repository must not claim another active project's primary path.
  for (let i = 0; i < hostProjects.length; i++) {
    const project = hostProjects[i];
    if (project.archivedAt !== undefined) continue;
    const folders = project.folders;
    if (folders !== undefined) {
      for (let j = 0; j < folders.length; j++) {
        const key = normalizeProjectPathKey(folders[j]);
        if (key.length > 0 && !ownerByPath.has(key)) ownerByPath.set(key, project.path);
      }
    }
    const repositories = project.repositories;
    if (repositories !== undefined) {
      for (let j = 0; j < repositories.length; j++) {
        const key = normalizeProjectPathKey(repositories[j].path);
        if (key.length > 0 && !ownerByPath.has(key)) ownerByPath.set(key, project.path);
      }
    }
  }
  return ownerByPath;
}

/** Keep raw paths on the session. Only the grouping key follows an active project. */
export function projectGroupPath(
  owners: Map<string, string> | undefined, path: string, scratch?: boolean,
): string | null {
  if (scratch === true || path.length === 0) return null;
  return owners?.get(normalizeProjectPathKey(path)) ?? path;
}

/**
 * Builds Home project rows for one host: No project first (when scratch sessions exist),
 * then pinned projects in pinnedProjectOrder (or pinnedAt order), then unpinned projects in host order.
 */
export function buildHomeProjectsForHost(
  host: HostSummary,
  hostProjects: ReadonlyArray<Project>,
  hostNodes: ReadonlyArray<HomeNode>,
  pinnedProjectOrder?: ReadonlyArray<string>,
  noProject?: NoProject,
): HomeProjectRowModel[] {
  const ownerByPath = activeProjectOwnerByPath(hostProjects);
  const byPath = new Map<string, HomeNode[]>();
  const scratch: HomeNode[] = [];
  for (let j = 0; j < hostNodes.length; j++) {
    const node = hostNodes[j];
    if (node.scratch) {
      scratch.push(node);
    } else {
      const normalized = normalizeProjectPathKey(node.projectPath);
      const ownerPath = ownerByPath.get(normalized) ?? node.projectPath;
      const bucket = byPath.get(ownerPath) ?? [];
      bucket.push(node);
      byPath.set(ownerPath, bucket);
    }
  }
  const out: HomeProjectRowModel[] = [];
  if (scratch.length > 0) {
    out.push(buildHomeProjectRowModel(host, undefined, scratch, noProject));
  }
  const pinned: Project[] = [];
  const unpinned: Project[] = [];
  for (let j = 0; j < hostProjects.length; j++) {
    const project = hostProjects[j];
    if (project.archivedAt !== undefined) continue;
    if (project.pinnedAt !== undefined) {
      pinned.push(project);
    } else {
      unpinned.push(project);
    }
  }
  const orderedPinned = orderPinnedProjects(pinned, pinnedProjectOrder);
  for (let j = 0; j < orderedPinned.length; j++) {
    const project = orderedPinned[j];
    out.push(buildHomeProjectRowModel(host, project, byPath.get(project.path) ?? []));
  }
  for (let j = 0; j < unpinned.length; j++) {
    const project = unpinned[j];
    out.push(buildHomeProjectRowModel(host, project, byPath.get(project.path) ?? []));
  }
  return out;
}

/**
 * Builds Home's desktop-ordered Projects rows: No project first (for each host with scratch
 * sessions), then each host's unarchived projects in pinned-then-host order.
 */
export function buildHomeProjects(
  hosts: ReadonlyArray<HostSummary>,
  projectsByHost: Record<string, Project[]>,
  allNodes: ReadonlyArray<HomeNode>,
  noProjectByHost?: Record<string, NoProject>,
): HomeProjectRowModel[] {
  const loose: HomeProjectRowModel[] = [];
  const placed: HomeProjectRowModel[] = [];
  const nodesByHost = new Map<string, HomeNode[]>();
  for (let i = 0; i < allNodes.length; i++) {
    const n = allNodes[i];
    const list = nodesByHost.get(n.hostId) ?? [];
    list.push(n);
    nodesByHost.set(n.hostId, list);
  }
  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i];
    const rows = buildHomeProjectsForHost(
      host,
      projectsByHost[host.id] ?? [],
      nodesByHost.get(host.id) ?? [],
      noProjectByHost?.[host.id]?.pinnedProjectOrder,
    );
    for (let j = 0; j < rows.length; j++) {
      if (rows[j].project === undefined) {
        loose.push(rows[j]);
      } else {
        placed.push(rows[j]);
      }
    }
  }
  return loose.concat(placed);
}

// MARK: - Home Bot ordering (this device's own is persisted as newline-delimited `hostId/botId`)

export function homeBotOrderId(hostId: string, botId: string): string {
  return `${hostId}/${botId}`;
}

/**
 * Orders Home's Bots. Each computer keeps the order of its own, in `kept` by host ID, which every
 * device follows. How several computers' Bots mix is this device's own, from `saved`, as is the
 * whole order of a computer that has none in `kept`.
 */
export function orderHomeBots(
  bots: ReadonlyArray<BotView>,
  saved: string,
  kept?: Map<string, string[]>,
): BotView[] {
  const ids = saved.split('\n').filter((line: string): boolean => line.length > 0);
  const mixed = botsInOrder(bots, ids, (bot: BotView): string => homeBotOrderId(bot.hostId, bot.id));
  if (kept === undefined) return mixed;
  kept.forEach((order: string[], hostId: string): void => {
    if (order.length === 0) return;
    const own = botsInOrder(
      mixed.filter((bot: BotView): boolean => bot.hostId === hostId),
      order,
      (bot: BotView): string => bot.id,
    );
    let next = 0;
    for (let i = 0; i < mixed.length; i++) {
      if (mixed[i].hostId !== hostId) continue;
      mixed[i] = own[next];
      next++;
    }
  });
  return mixed;
}

/** Bots `ids` names first, in its order; the rest follow, oldest first. */
function botsInOrder(
  bots: ReadonlyArray<BotView>,
  ids: ReadonlyArray<string>,
  keyOf: (bot: BotView) => string,
): BotView[] {
  const rank = new Map<string, number>();
  for (let i = 0; i < ids.length; i++) {
    if (!rank.has(ids[i])) rank.set(ids[i], i);
  }
  const copy = bots.slice();
  copy.sort((a: BotView, b: BotView): number => {
    const keyA = keyOf(a);
    const keyB = keyOf(b);
    const rx = rank.get(keyA);
    const ry = rank.get(keyB);
    if (rx !== undefined && ry !== undefined) return rx - ry;
    if (rx !== undefined) return -1;
    if (ry !== undefined) return 1;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  return copy;
}

/**
 * Computes the next persisted order string after moving `movingKey` to `targetKey`'s slot
 * among the currently `shownKeys`, while preserving off-filter computers' Bot positions.
 */
export function moveHomeBotOrder(
  movingKey: string,
  targetKey: string,
  shownKeys: ReadonlyArray<string>,
  saved: string,
): string | undefined {
  const order = shownKeys.slice();
  const from = order.indexOf(movingKey);
  const to = order.indexOf(targetKey);
  if (from < 0 || to < 0 || from === to) return undefined;
  order.splice(from, 1);
  order.splice(to, 0, movingKey);

  const all = saved.split('\n').filter((line: string): boolean => line.length > 0);
  for (let i = 0; i < shownKeys.length; i++) {
    if (!all.includes(shownKeys[i])) all.push(shownKeys[i]);
  }
  const shownSet = new Set<string>(order);
  let nextIdx = 0;
  for (let i = 0; i < all.length; i++) {
    if (shownSet.has(all[i]) && nextIdx < order.length) {
      all[i] = order[nextIdx];
      nextIdx++;
    }
  }
  return all.join('\n');
}
