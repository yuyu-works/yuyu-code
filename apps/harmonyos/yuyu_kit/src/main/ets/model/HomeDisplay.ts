
import type { HostSummary, NoProject, Project } from './DomainModels';
import type { HomeNode } from './HomeTree';
import type { HomeProjectRowModel } from './ProjectSessionOrder';
import { buildHomeProjectsForHost, isProjectRowPinned } from './ProjectSessionOrder';

export type HomeProjectStyle = 'drilldown' | 'tree';

export type HomeProjectLayout = 'computer' | 'flat';

export type HomeProjectSort = 'custom' | 'recent' | 'name';

export interface HomeDisplayStorageKeySet {
  readonly hostOrder: string;
  readonly projectStyle: string;
  readonly projectLayout: string;
  readonly projectSort: string;
  readonly showEmptyProjects: string;
  readonly showBots: string;
  readonly flatProjectOrder: string;
}

export const HOME_DISPLAY_STORAGE_KEYS: HomeDisplayStorageKeySet = {
  hostOrder: 'homeHostOrder',
  projectStyle: 'homeProjectStyle',
  projectLayout: 'homeProjectLayout',
  projectSort: 'homeProjectSort',
  showEmptyProjects: 'homeShowEmptyProjects',
  showBots: 'homeShowBots',
  flatProjectOrder: 'homeFlatProjectOrder',
};

/** Local persistence key for whether the Home Bots strip is collapsed. */
export const HOME_BOTS_COLLAPSED_KEY: string = 'homeBotsCollapsed';

export function resolveHomeShowBots(preference: boolean | null, hasBots: boolean): boolean {
  return preference !== null ? preference : hasBots;
}

export function shouldShowHomeBotsSection(
  preference: boolean | null,
  hasBots: boolean,
  hasOnlineHost: boolean,
): boolean {
  return resolveHomeShowBots(preference, hasBots) && (hasBots || hasOnlineHost);
}

export function parseHomeProjectStyle(raw: string): HomeProjectStyle {
  return raw === 'tree' ? 'tree' : 'drilldown';
}

export function parseHomeProjectLayout(raw: string): HomeProjectLayout {
  return raw === 'flat' ? 'flat' : 'computer';
}

export function parseHomeProjectSort(raw: string): HomeProjectSort {
  if (raw === 'recent') return 'recent';
  if (raw === 'name') return 'name';
  return 'custom';
}

export function homeHostFoldKey(hostId: string): string {
  return `host:${hostId}`;
}

export function homeProjectFoldKey(hostId: string, projectPath: string | null): string {
  return `project:${hostId}/${projectPath ?? ':none'}`;
}

export interface HomeTreeProjectMeta {
  id: string;
  isEmpty: boolean;
  hasActiveAttention: boolean;
}

export const HOME_TREE_DEFAULT_OPEN_IDLE_COUNT: number = 2;

export const HOME_TREE_ROWS_SHOWN: number = 5;

export function homeTreeProjectMeta(row: HomeProjectRowModel): HomeTreeProjectMeta {
  const projectPath: string | null = row.project !== undefined ? row.project.path : null;
  return {
    id: homeProjectFoldKey(row.hostId, projectPath),
    isEmpty: row.nodes.length === 0,
    hasActiveAttention: row.nodes.some((node: HomeNode): boolean => node.needsYou || node.group === 'running'),
  };
}

export function resolveHomeTreeOpenStates(
  projects: ReadonlyArray<HomeTreeProjectMeta>,
  savedFolds: Record<string, boolean>,
): Record<string, boolean> {
  let anyActive = false;
  for (let i = 0; i < projects.length; i++) {
    const p = projects[i];
    if (!p.isEmpty && p.hasActiveAttention) {
      anyActive = true;
      break;
    }
  }
  const result: Record<string, boolean> = {};
  let nonEmptyIndex = 0;
  for (let i = 0; i < projects.length; i++) {
    const p = projects[i];
    if (p.isEmpty) {
      result[p.id] = false;
      continue;
    }
    const saved = savedFolds[p.id];
    if (saved !== undefined) {
      result[p.id] = saved;
    } else if (anyActive) {
      result[p.id] = p.hasActiveAttention;
    } else {
      result[p.id] = nonEmptyIndex < HOME_TREE_DEFAULT_OPEN_IDLE_COUNT;
    }
    nonEmptyIndex++;
  }
  return result;
}

export function limitHomeTreeRows<T>(
  items: ReadonlyArray<T>,
  keepInSight: (item: T) => boolean,
  maxShown: number = HOME_TREE_ROWS_SHOWN,
): T[] {
  const limit = maxShown > 0 ? maxShown : 0;
  if (items.length <= limit) {
    return items.slice();
  }
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    if (i < limit || keepInSight(items[i])) {
      out.push(items[i]);
    }
  }
  return out;
}

interface IndexedItem<T> {
  index: number;
  value: T;
}

interface IndexedSortableItem<T> {
  index: number;
  value: T;
  meta: HomeSortableProject;
}

export function orderedBySequence<T>(
  items: ReadonlyArray<T>,
  savedOrder: ReadonlyArray<string>,
  getId: (item: T) => string,
): T[] {
  if (savedOrder.length === 0 || items.length <= 1) {
    return items.slice();
  }
  const rank = new Map<string, number>();
  for (let i = 0; i < savedOrder.length; i++) {
    const key = savedOrder[i];
    if (!rank.has(key)) {
      rank.set(key, i);
    }
  }
  const indexed: IndexedItem<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    indexed.push({ index: i, value: items[i] });
  }
  indexed.sort((lhs: IndexedItem<T>, rhs: IndexedItem<T>): number => {
    const lr = rank.get(getId(lhs.value));
    const rr = rank.get(getId(rhs.value));
    if (lr !== undefined && rr !== undefined) {
      return lr !== rr ? lr - rr : lhs.index - rhs.index;
    }
    if (lr !== undefined) return -1;
    if (rr !== undefined) return 1;
    return lhs.index - rhs.index;
  });
  const out: T[] = [];
  for (let i = 0; i < indexed.length; i++) {
    out.push(indexed[i].value);
  }
  return out;
}

function mergeSequence(
  shownReordered: ReadonlyArray<string>,
  savedOrder: ReadonlyArray<string>,
): string[] {
  const all: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < savedOrder.length; i++) {
    const id = savedOrder[i];
    if (!seen.has(id)) {
      seen.add(id);
      all.push(id);
    }
  }
  for (let i = 0; i < shownReordered.length; i++) {
    const id = shownReordered[i];
    if (!seen.has(id)) {
      seen.add(id);
      all.push(id);
    }
  }
  const shownSet = new Set<string>();
  for (let i = 0; i < shownReordered.length; i++) {
    shownSet.add(shownReordered[i]);
  }
  let cursor = 0;
  for (let i = 0; i < all.length; i++) {
    if (shownSet.has(all[i]) && cursor < shownReordered.length) {
      all[i] = shownReordered[cursor];
      cursor++;
    }
  }
  return all;
}

export function moveSequence(
  fromIndex: number,
  toIndex: number,
  shownIds: ReadonlyArray<string>,
  savedOrder: ReadonlyArray<string>,
): string[] {
  if (shownIds.length === 0) {
    return savedOrder.slice();
  }
  if (fromIndex < 0 || fromIndex >= shownIds.length) {
    return savedOrder.slice();
  }
  const clampedTo = Math.max(0, Math.min(toIndex, shownIds.length - 1));
  if (fromIndex === clampedTo) {
    return savedOrder.slice();
  }
  const reordered = shownIds.slice();
  const moved = reordered.splice(fromIndex, 1)[0];
  reordered.splice(clampedTo, 0, moved);
  return mergeSequence(reordered, savedOrder);
}

export function seedSequence(
  shownIds: ReadonlyArray<string>,
  savedOrder: ReadonlyArray<string>,
): string[] {
  return mergeSequence(shownIds, savedOrder);
}

export function removeFromSequence(
  removedId: string,
  savedOrder: ReadonlyArray<string>,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < savedOrder.length; i++) {
    if (savedOrder[i] !== removedId) {
      out.push(savedOrder[i]);
    }
  }
  return out;
}

export function removePrefixFromSequence(
  prefix: string,
  savedOrder: ReadonlyArray<string>,
): string[] {
  if (prefix.length === 0) {
    return savedOrder.slice();
  }
  const out: string[] = [];
  for (let i = 0; i < savedOrder.length; i++) {
    if (!savedOrder[i].startsWith(prefix)) {
      out.push(savedOrder[i]);
    }
  }
  return out;
}

/** Lightweight metadata descriptor for sorting Home projects. */
export interface HomeSortableProject {
  id: string;
  isNoProject: boolean;
  isPinned?: boolean;
  name: string;
  updatedAt: number;
}

function compareNaturalNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
}

export function sortHomeProjects<T>(
  items: ReadonlyArray<T>,
  sort: HomeProjectSort,
  keepNoProjectFirstInCustom: boolean,
  descriptor: (item: T) => HomeSortableProject,
): T[] {
  if (items.length <= 1) {
    return items.slice();
  }
  if (sort === 'custom' && !keepNoProjectFirstInCustom) {
    return items.slice();
  }
  const indexed: IndexedSortableItem<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    indexed.push({ index: i, value: items[i], meta: descriptor(items[i]) });
  }
  if (sort === 'custom') {
    indexed.sort((lhs: IndexedSortableItem<T>, rhs: IndexedSortableItem<T>): number => {
      if (lhs.meta.isNoProject !== rhs.meta.isNoProject) {
        return lhs.meta.isNoProject ? -1 : 1;
      }
      const lp = lhs.meta.isPinned === true;
      const rp = rhs.meta.isPinned === true;
      if (lp !== rp) {
        return lp ? -1 : 1;
      }
      return lhs.index - rhs.index;
    });
  } else if (sort === 'recent') {
    indexed.sort((lhs: IndexedSortableItem<T>, rhs: IndexedSortableItem<T>): number => {
      if (lhs.meta.updatedAt !== rhs.meta.updatedAt) {
        return rhs.meta.updatedAt - lhs.meta.updatedAt;
      }
      return lhs.index - rhs.index;
    });
  } else {
    indexed.sort((lhs: IndexedSortableItem<T>, rhs: IndexedSortableItem<T>): number => {
      if (lhs.meta.isNoProject !== rhs.meta.isNoProject) {
        return lhs.meta.isNoProject ? -1 : 1;
      }
      const cmp = compareNaturalNames(lhs.meta.name, rhs.meta.name);
      if (cmp !== 0) return cmp;
      return lhs.index - rhs.index;
    });
  }
  const out: T[] = [];
  for (let i = 0; i < indexed.length; i++) {
    out.push(indexed[i].value);
  }
  return out;
}

export function sortHomeHosts<T>(
  hosts: ReadonlyArray<T>,
  sort: HomeProjectSort,
  getName: (host: T) => string,
  getLatestActivity: (host: T) => number,
): T[] {
  if (hosts.length <= 1 || sort === 'custom') {
    return hosts.slice();
  }
  const indexed: IndexedItem<T>[] = [];
  for (let i = 0; i < hosts.length; i++) {
    indexed.push({ index: i, value: hosts[i] });
  }
  if (sort === 'recent') {
    indexed.sort((lhs: IndexedItem<T>, rhs: IndexedItem<T>): number => {
      const la = getLatestActivity(lhs.value);
      const ra = getLatestActivity(rhs.value);
      if (la !== ra) return ra - la;
      return lhs.index - rhs.index;
    });
  } else {
    indexed.sort((lhs: IndexedItem<T>, rhs: IndexedItem<T>): number => {
      const cmp = compareNaturalNames(getName(lhs.value), getName(rhs.value));
      if (cmp !== 0) return cmp;
      return lhs.index - rhs.index;
    });
  }
  const out: T[] = [];
  for (let i = 0; i < indexed.length; i++) {
    out.push(indexed[i].value);
  }
  return out;
}

export function homeProjectIsEmpty(row: HomeProjectRowModel): boolean {
  return row.project !== undefined && row.nodes.length === 0;
}

export function homeProjectWaitingCount(row: HomeProjectRowModel): number {
  if (row.line.kind !== 'waiting') return 0;
  let total = 0;
  for (let i = 0; i < row.line.nodes.length; i++) {
    const req = row.line.nodes[i].requests;
    total += req > 1 ? req : 1;
  }
  return total;
}

export function homeProjectRunningCount(row: HomeProjectRowModel): number {
  return row.line.kind === 'running' ? row.line.nodes.length : 0;
}

export function homeProjectSortable(row: HomeProjectRowModel): HomeSortableProject {
  return {
    id: row.id,
    isNoProject: row.project === undefined,
    isPinned: isProjectRowPinned(row),
    name: row.project !== undefined ? row.project.name : '',
    updatedAt: row.updatedAt,
  };
}

export interface HomeHostProjectGroup {
  host: HostSummary;
  items: HomeProjectRowModel[];
  hiddenEmptyCount: number;
  visibleProjectCount: number;
  waitingCount: number;
  runningCount: number;
  latestActivity: number;
}

export interface HomeProjectsSnapshot {
  groups: HomeHostProjectGroup[];
  flatItems: HomeProjectRowModel[];
  allFlatEditableItems: HomeProjectRowModel[];
  visibleProjectCount: number;
  hiddenEmptyCount: number;
  allDisplayedItems: HomeProjectRowModel[];
}

export function buildHomeProjectsSnapshot(
  hosts: ReadonlyArray<HostSummary>,
  projectsByHost: Record<string, Project[]>,
  allNodes: ReadonlyArray<HomeNode>,
  several: boolean,
  layout: HomeProjectLayout,
  sort: HomeProjectSort,
  showEmpty: boolean,
  flatOrder: ReadonlyArray<string>,
  noProjectByHost?: Record<string, NoProject>,
): HomeProjectsSnapshot {
  const grouped = several && layout === 'computer';
  const nodesByHost = new Map<string, HomeNode[]>();
  for (let i = 0; i < allNodes.length; i++) {
    const node = allNodes[i];
    const bucket = nodesByHost.get(node.hostId) ?? [];
    bucket.push(node);
    nodesByHost.set(node.hostId, bucket);
  }

  // 1. Assemble per-host groups (No project first, then pinned, then host order; then apply sort)
  const rawGroups: HomeHostProjectGroup[] = [];
  const allRawItems: HomeProjectRowModel[] = [];
  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i];
    const hostRows = buildHomeProjectsForHost(
      host,
      projectsByHost[host.id] ?? [],
      nodesByHost.get(host.id) ?? [],
      noProjectByHost?.[host.id]?.pinnedProjectOrder,
    );
    for (let j = 0; j < hostRows.length; j++) {
      allRawItems.push(hostRows[j]);
    }
    const sortedHostRows = sortHomeProjects(hostRows, sort, true, homeProjectSortable);
    const filtered: HomeProjectRowModel[] = showEmpty
      ? sortedHostRows
      : sortedHostRows.filter((row: HomeProjectRowModel): boolean => !homeProjectIsEmpty(row));
    const hiddenCount = sortedHostRows.length - filtered.length;
    let waiting = 0;
    let running = 0;
    let latest = 0;
    for (let j = 0; j < hostRows.length; j++) {
      waiting += homeProjectWaitingCount(hostRows[j]);
      running += homeProjectRunningCount(hostRows[j]);
      if (hostRows[j].updatedAt > latest) {
        latest = hostRows[j].updatedAt;
      }
    }
    let visibleCountInHost = 0;
    for (let j = 0; j < filtered.length; j++) {
      if (filtered[j].project !== undefined) {
        visibleCountInHost++;
      }
    }
    rawGroups.push({
      host,
      items: filtered,
      hiddenEmptyCount: hiddenCount,
      visibleProjectCount: visibleCountInHost,
      waitingCount: waiting,
      runningCount: running,
      latestActivity: latest,
    });
  }

  const orderedGroups = sortHomeHosts(
    rawGroups,
    sort,
    (g: HomeHostProjectGroup): string => g.host.name,
    (g: HomeHostProjectGroup): number => g.latestActivity,
  );

  // 2. Assemble flat / single-host list: always keep No project first and pinned before unpinned in Custom sort.
  const baseFlatAll: HomeProjectRowModel[] = several
    ? orderedBySequence(allRawItems, flatOrder, (row: HomeProjectRowModel): string => row.id)
    : allRawItems;
  const sortedFlatAll = sortHomeProjects(baseFlatAll, sort, true, homeProjectSortable);
  const flatVisible: HomeProjectRowModel[] = showEmpty
    ? sortedFlatAll
    : sortedFlatAll.filter((row: HomeProjectRowModel): boolean => !homeProjectIsEmpty(row));
  const hiddenEmpty = sortedFlatAll.length - flatVisible.length;

  const displayed: HomeProjectRowModel[] = [];
  if (grouped) {
    for (let i = 0; i < orderedGroups.length; i++) {
      const groupItems = orderedGroups[i].items;
      for (let j = 0; j < groupItems.length; j++) {
        displayed.push(groupItems[j]);
      }
    }
  } else {
    for (let i = 0; i < flatVisible.length; i++) {
      displayed.push(flatVisible[i]);
    }
  }

  let visibleProjectCount = 0;
  if (grouped) {
    for (let i = 0; i < orderedGroups.length; i++) {
      visibleProjectCount += orderedGroups[i].visibleProjectCount;
    }
  } else {
    for (let i = 0; i < flatVisible.length; i++) {
      if (flatVisible[i].project !== undefined) {
        visibleProjectCount++;
      }
    }
  }

  return {
    groups: orderedGroups,
    flatItems: flatVisible,
    allFlatEditableItems: baseFlatAll,
    visibleProjectCount,
    hiddenEmptyCount: hiddenEmpty,
    allDisplayedItems: displayed,
  };
}

// MARK: - Direct in-place project drag-reorder boundary

export interface HomeProjectReorderNoop {
  kind: 'noop';
}

export interface HomeProjectReorderPinnedOrder {
  kind: 'pinned_order';
  hostId: string;
  order: string[];
}

export interface HomeProjectReorderHostMove {
  kind: 'host_move';
  hostId: string;
  projectPath: string;
  beforePath: string | null;
}

export interface HomeProjectReorderFlatMove {
  kind: 'flat_move';
  nextFlatOrder: string[];
}

export type HomeProjectReorderAction =
  | HomeProjectReorderNoop
  | HomeProjectReorderPinnedOrder
  | HomeProjectReorderHostMove
  | HomeProjectReorderFlatMove;

/**
 * Resolves a direct drag-and-drop reorder (`fromIndex -> toIndex`) in Custom sort:
 * - `No project` rows are fixed first and cannot be moved or crossed.
 * - Pinned projects reorder strictly among pinned projects; unpinned strictly among unpinned.
 * - Within a computer group (or single-computer view), pinned reorders return `pinned_order`
 *   (`projects.setPinnedOrder`) and unpinned reorders return `host_move` (`projects.move`).
 * - In multi-computer flat view, reorders stay phone-local via `flat_move`.
 */
export function computeHomeProjectReorder(
  items: ReadonlyArray<HomeProjectRowModel>,
  fromIndex: number,
  toIndex: number,
  useHostOrder: boolean,
  savedFlatOrder: ReadonlyArray<string>,
): HomeProjectReorderAction {
  if (fromIndex < 0 || fromIndex >= items.length || fromIndex === toIndex) {
    return { kind: 'noop' };
  }
  const moving = items[fromIndex];
  if (moving.project === undefined) {
    return { kind: 'noop' };
  }
  const movingPinned = isProjectRowPinned(moving);

  // Locate the contiguous band of items matching moving's pinned state (excluding No project).
  let bandStart = -1;
  let bandEnd = -1;
  for (let i = 0; i < items.length; i++) {
    const row = items[i];
    if (row.project === undefined) continue;
    if (isProjectRowPinned(row) === movingPinned) {
      if (bandStart < 0) bandStart = i;
      bandEnd = i;
    }
  }
  if (bandStart < 0 || bandEnd <= bandStart) {
    return { kind: 'noop' };
  }
  const clampedTo = Math.max(bandStart, Math.min(bandEnd, toIndex));
  if (clampedTo === fromIndex) {
    return { kind: 'noop' };
  }

  if (!useHostOrder) {
    const shownIds: string[] = [];
    for (let i = 0; i < items.length; i++) {
      shownIds.push(items[i].id);
    }
    const nextFlatOrder = moveSequence(fromIndex, clampedTo, shownIds, savedFlatOrder);
    return { kind: 'flat_move', nextFlatOrder };
  }

  // Host-backed reorder (within a single computer group or single-computer view)
  const bandRows: HomeProjectRowModel[] = [];
  for (let i = bandStart; i <= bandEnd; i++) {
    const row = items[i];
    if (row.project !== undefined && isProjectRowPinned(row) === movingPinned) {
      bandRows.push(row);
    }
  }
  const localFrom = fromIndex - bandStart;
  const localTo = clampedTo - bandStart;
  if (localFrom < 0 || localFrom >= bandRows.length || localTo < 0 || localTo >= bandRows.length || localFrom === localTo) {
    return { kind: 'noop' };
  }

  const reordered = bandRows.slice();
  const movedRow = reordered.splice(localFrom, 1)[0];
  reordered.splice(localTo, 0, movedRow);

  if (movingPinned) {
    const order: string[] = [];
    for (let i = 0; i < reordered.length; i++) {
      const p = reordered[i].project;
      if (p !== undefined) order.push(p.path);
    }
    return { kind: 'pinned_order', hostId: moving.hostId, order };
  }

  if (!moving.project.movable) {
    return { kind: 'noop' };
  }
  const nextPos = reordered.indexOf(movedRow);
  let beforePath: string | null = null;
  for (let i = nextPos + 1; i < reordered.length; i++) {
    const candidate = reordered[i].project;
    if (candidate !== undefined && candidate.movable) {
      beforePath = candidate.path;
      break;
    }
  }
  return {
    kind: 'host_move',
    hostId: moving.hostId,
    projectPath: moving.project.path,
    beforePath,
  };
}

// MARK: - New Session v21 smart cross-computer preservation

export interface SmartHostAgentLike {
  id: string;
  harnessId?: string;
}

export interface SmartHostSwitchInput {
  previousProjectPath: string | null;
  previousProjectName: string;
  previousAgentId: string;
  targetProjects: ReadonlyArray<Project>;
  targetAgents: ReadonlyArray<SmartHostAgentLike>;
  defaultAgentId: string;
}

export interface SmartHostSwitchResult {
  projectPath: string | null;
  projectMissing: boolean;
  agentId: string;
  agentMissing: boolean;
}

function pathBasenameLower(rawPath: string): string {
  const normalized = rawPath.replace(/[\\/]+$/, '');
  const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  const base = idx >= 0 ? normalized.slice(idx + 1) : normalized;
  return base.trim().toLowerCase();
}

function agentHarnessOf(agent: SmartHostAgentLike): string {
  if (agent.harnessId !== undefined && agent.harnessId.length > 0) {
    return agent.harnessId.toLowerCase();
  }
  const tilde = agent.id.indexOf('~');
  return (tilde > 0 ? agent.id.slice(0, tilde) : agent.id).toLowerCase();
}

function harnessFromId(agentId: string): string {
  const tilde = agentId.indexOf('~');
  return (tilde > 0 ? agentId.slice(0, tilde) : agentId).toLowerCase();
}

/**
 * Preserves the user's New Session selections when switching computers:
 * - Project: keeps `null` (No project); otherwise matches exact path, then case-insensitive name
 *   or folder basename among unarchived projects; otherwise clears to `null` with `projectMissing: true`.
 * - Agent: matches exact id, then same harness prefix (`claude~pro` -> `claude~max`);
 *   otherwise falls back to `defaultAgentId` (or first target agent) with `agentMissing: true`.
 */
export function smartSwitchComputerSelection(input: SmartHostSwitchInput): SmartHostSwitchResult {
  // 1. Project preservation
  let projectPath: string | null = null;
  let projectMissing = false;
  if (input.previousProjectPath !== null && input.previousProjectPath.length > 0) {
    const prevPath = input.previousProjectPath;
    const prevNameLower = input.previousProjectName.trim().toLowerCase();
    const prevBaseLower = pathBasenameLower(prevPath);
    const activeProjects: Project[] = [];
    for (let i = 0; i < input.targetProjects.length; i++) {
      const p = input.targetProjects[i];
      if (p.archivedAt === undefined) activeProjects.push(p);
    }

    let matched: Project | undefined = activeProjects.find((p: Project): boolean => p.path === prevPath);
    if (matched === undefined && prevNameLower.length > 0) {
      matched = activeProjects.find((p: Project): boolean => p.name.trim().toLowerCase() === prevNameLower);
    }
    if (matched === undefined && prevBaseLower.length > 0) {
      matched = activeProjects.find((p: Project): boolean => pathBasenameLower(p.path) === prevBaseLower);
    }

    if (matched !== undefined) {
      projectPath = matched.path;
    } else {
      projectPath = null;
      projectMissing = true;
    }
  }

  // 2. Agent preservation
  let agentId = '';
  let agentMissing = false;
  const fallbackAgent = (): string => {
    if (input.defaultAgentId.length > 0 &&
      input.targetAgents.some((a: SmartHostAgentLike): boolean => a.id === input.defaultAgentId)) {
      return input.defaultAgentId;
    }
    return input.targetAgents.length > 0 ? input.targetAgents[0].id : '';
  };

  if (input.previousAgentId.length === 0) {
    agentId = fallbackAgent();
  } else {
    const exact = input.targetAgents.find((a: SmartHostAgentLike): boolean => a.id === input.previousAgentId);
    if (exact !== undefined) {
      agentId = exact.id;
    } else {
      const prevHarness = harnessFromId(input.previousAgentId);
      const sameHarness = prevHarness.length > 0
        ? input.targetAgents.find((a: SmartHostAgentLike): boolean => agentHarnessOf(a) === prevHarness)
        : undefined;
      if (sameHarness !== undefined) {
        agentId = sameHarness.id;
      } else {
        agentId = fallbackAgent();
        agentMissing = true;
      }
    }
  }

  return {
    projectPath,
    projectMissing,
    agentId,
    agentMissing,
  };
}
