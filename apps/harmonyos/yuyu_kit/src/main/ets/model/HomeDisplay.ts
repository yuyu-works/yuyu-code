
import type { BotView } from './BotModels';
import type { HostPlatform, HostSummary, NoProject, Project } from './DomainModels';
import type { HomeNode } from './HomeTree';
import { normalizeProjectPathKey } from './HomeTree';
import type { BotPinEntry, ContainerPinScope } from './PinModels';
import {
  effectiveContainerPinScope,
  effectiveSessionPinScope,
  resolveBotPin,
} from './PinModels';
import type { HomeProjectRowModel } from './ProjectSessionOrder';
import {
  activeProjectOwnerByPath,
  buildHomeProjectRowModel,
  isProjectRowPinned,
  projectRowPinnedAt,
} from './ProjectSessionOrder';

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

/** Local persistence key for whether the Home Pinned section is collapsed. */
export const HOME_PINNED_COLLAPSED_KEY: string = 'homePinnedCollapsed';

/**
 * 解析首页展示配置菜单中 `Show Bots` 开关的当前生效态（方案 A1，三端严格对齐）：
 * - 若用户曾显式切换（`preference` 非 `null`），始终遵循用户选择；
 * - 若未手动设置（`preference` 为 `null`），当前视野下有 Bot 时默认开启，0 个 Bot 时默认关闭。
 */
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

/** A Bot shown in Home's Pinned section or under its computer's pinned band. */
export interface HomePinnedBotItem {
  bot: BotView;
  hostName: string;
  hostPlatform: HostPlatform;
  scope: ContainerPinScope;
  pinnedAt: number;
  localOnly: boolean;
  localIndex: number;
}

/** A Project or No project shown in Home's top Pinned section. */
export interface HomePinnedProjectItem {
  row: HomeProjectRowModel;
  scope: ContainerPinScope;
  pinnedAt: number;
}

/** A Session or Task shown in Home's top Pinned section. */
export interface HomePinnedNodeItem {
  node: HomeNode;
  scope: ContainerPinScope;
  pinnedAt: number;
}

/** Top Pinned section of Home: Bots -> Projects -> Sessions & tasks. Empty when nothing belongs here. */
export interface HomePinnedSection {
  bots: HomePinnedBotItem[];
  projects: HomePinnedProjectItem[];
  nodes: HomePinnedNodeItem[];
  totalCount: number;
  waitingCount: number;
  runningCount: number;
}

/**
 * Pass these inputs (even an empty object) for the complete Home layout with
 * separate session and task pin sections. Callers building just the project
 * rows omit them and count every session and task in its original project.
 */
export interface HomePinInputs {
  bots?: ReadonlyArray<BotView>;
  botPinsByHost?: Record<string, Record<string, BotPinEntry>>;
  localBotPinnedKeys?: ReadonlyArray<string>;
}

/** 首页按电脑分组时，单台电脑下整理完毕的展示数据。 */
export interface HomeHostProjectGroup {
  host: HostSummary;
  /** Bots pinned on this computer ('global', including phone-local pins). */
  pinnedBots: HomePinnedBotItem[];
  /** Projects and No project pinned on this computer ('global'). */
  pinnedProjects: HomeProjectRowModel[];
  /** Sessions and tasks pinned on this computer ('global'). */
  pinnedNodes: HomeNode[];
  /** Unpinned No project (if non-empty) and unpinned projects on this computer. */
  unpinnedItems: HomeProjectRowModel[];
  /** All project rows rendered under this computer (pinnedProjects + unpinnedItems). */
  items: HomeProjectRowModel[];
  /** True when this computer has items, all of which are currently in the top Pinned section. */
  allInPinned: boolean;
  /** 因关闭「显示空项目」而被隐藏的空项目数。 */
  hiddenEmptyCount: number;
  /** 该电脑下可见非 `No project` 的项目数量（供组头展示计数，不含已移入顶部置顶分区的项目）。 */
  visibleProjectCount: number;
  /** 该电脑下所有归属此电脑组的项累计待审批数量（供折叠态摘要使用）。 */
  waitingCount: number;
  /** 该电脑下所有归属此电脑组的项累计运行中数量（供折叠态摘要使用）。 */
  runningCount: number;
  latestActivity: number;
}

/** 首页项目区的完整计算快照，统一支撑顶部置顶分区、按电脑分组、平铺列表与编辑排序。 */
export interface HomeProjectsSnapshot {
  /** 顶部置顶分区（无内容时 totalCount === 0，整块不显示）。 */
  pinned: HomePinnedSection;
  /** 顶部 Bots 条中剩余未置顶的 Bot（已排除顶部置顶与电脑内置顶的 Bot）。 */
  stripBots: BotView[];
  /** 按电脑分组后的列表（多机 + 按电脑分组时渲染）。 */
  groups: HomeHostProjectGroup[];
  /** 平铺或单机视图展示的未置顶项目列表（已排除移入顶部置顶的项目）。 */
  flatItems: HomeProjectRowModel[];
  /** 平铺编辑排序时使用的全量跨机未置顶项目列表。 */
  allFlatEditableItems: HomeProjectRowModel[];
  /** 标题行展示的可见项目数（不含 No project，且不含已移入顶部置顶分区的项目）。 */
  visibleProjectCount: number;
  hiddenEmptyCount: number;
  /** 当前视图内所有正在展示的项目行（含顶部置顶分区内的项目，供展开树状态映射使用）。 */
  allDisplayedItems: HomeProjectRowModel[];
}

export function emptyHomePinnedSection(): HomePinnedSection {
  return {
    bots: [],
    projects: [],
    nodes: [],
    totalCount: 0,
    waitingCount: 0,
    runningCount: 0,
  };
}

function comparePinnedBots(a: HomePinnedBotItem, b: HomePinnedBotItem): number {
  const tierA = a.scope === 'sidebar' ? 0 : 1;
  const tierB = b.scope === 'sidebar' ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;
  if (a.localOnly !== b.localOnly) return a.localOnly ? 1 : -1;
  if (a.localOnly && b.localOnly) {
    if (a.localIndex !== b.localIndex) return a.localIndex - b.localIndex;
  } else if (a.pinnedAt !== b.pinnedAt) {
    return a.pinnedAt - b.pinnedAt;
  }
  const idA = `${a.bot.hostId}/${a.bot.id}`;
  const idB = `${b.bot.hostId}/${b.bot.id}`;
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

function comparePinnedProjects(a: HomePinnedProjectItem, b: HomePinnedProjectItem): number {
  const tierA = a.scope === 'sidebar' ? 0 : 1;
  const tierB = b.scope === 'sidebar' ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;
  if (a.pinnedAt !== b.pinnedAt) return a.pinnedAt - b.pinnedAt;
  return a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0;
}

function comparePinnedNodes(a: HomePinnedNodeItem, b: HomePinnedNodeItem): number {
  const tierA = a.scope === 'sidebar' ? 0 : 1;
  const tierB = b.scope === 'sidebar' ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;
  if (a.pinnedAt !== b.pinnedAt) return a.pinnedAt - b.pinnedAt;
  return a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0;
}

function compareComputerPinnedNodes(a: HomeNode, b: HomeNode): number {
  const pa = a.pinnedAt ?? 0;
  const pb = b.pinnedAt ?? 0;
  if (pa !== pb) return pa - pb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function orderComputerPinnedProjectRows(
  rows: ReadonlyArray<HomeProjectRowModel>,
  pinnedProjectOrder: ReadonlyArray<string> | undefined,
): HomeProjectRowModel[] {
  if (rows.length <= 1) return rows.slice();
  const rank = new Map<string, number>();
  if (pinnedProjectOrder !== undefined) {
    for (let i = 0; i < pinnedProjectOrder.length; i++) {
      if (!rank.has(pinnedProjectOrder[i])) rank.set(pinnedProjectOrder[i], i);
    }
  }
  const copy = rows.slice();
  copy.sort((a: HomeProjectRowModel, b: HomeProjectRowModel): number => {
    const keyA = a.project !== undefined ? a.project.path : '';
    const keyB = b.project !== undefined ? b.project.path : '';
    const ra = keyA.length > 0 ? rank.get(keyA) : undefined;
    const rb = keyB.length > 0 ? rank.get(keyB) : undefined;
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    const pa = projectRowPinnedAt(a) ?? 0;
    const pb = projectRowPinnedAt(b) ?? 0;
    if (pa !== pb) return pa - pb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return copy;
}

function nodeWaitingCount(node: HomeNode): number {
  if (!node.needsYou) return 0;
  return node.requests > 1 ? node.requests : 1;
}

function nodeRunningCount(node: HomeNode): number {
  return !node.needsYou && (node.running || node.group === 'running') ? 1 : 0;
}

function botWaitingMetric(bot: BotView): number {
  return bot.needsYouCount > 0 ? bot.needsYouCount : (bot.status === 'needs_you' ? 1 : 0);
}

function botRunningMetric(bot: BotView): number {
  if (bot.paused) return 0;
  if (bot.activeCount > 0) return bot.activeCount;
  return bot.status === 'running' ? 1 : 0;
}

/**
 * 根据当前可见主机、项目集合、节点列表、Bot 与置顶状态构建首页完整快照：
 * - 全局置顶（'sidebar'）进入顶部 Pinned 分区（Bot -> 项目 -> 会话与任务，按 pinnedAt 升序后 id）；
 * - 按电脑分组且多台电脑可见时，电脑内置顶（'global'）留在各自电脑分组最前；
 * - 平铺、单台电脑或仅查看一台电脑时，电脑内置顶也进入 Pinned 分区，排在全局置顶之后；
 * - 在 Pinned 分区内的项不重复出现在其余分区，其余分区的数量统计亦不包含它们。
 */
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
  pinInputs?: HomePinInputs,
): HomeProjectsSnapshot {
  const grouped = several && layout === 'computer';
  const hostMap = new Map<string, HostSummary>();
  for (let i = 0; i < hosts.length; i++) {
    hostMap.set(hosts[i].id, hosts[i]);
  }

  const topPinnedBots: HomePinnedBotItem[] = [];
  const topPinnedProjects: HomePinnedProjectItem[] = [];
  const topPinnedNodes: HomePinnedNodeItem[] = [];
  const hostHadTopPinned = new Set<string>();

  // 1. Partition scoped Bots into top Pinned, per-host computer-pinned, and remaining stripBots
  const inputBots: ReadonlyArray<BotView> = pinInputs?.bots ?? [];
  const botPinsByHost: Record<string, Record<string, BotPinEntry>> = pinInputs?.botPinsByHost ?? {};
  const localBotPinnedKeys: ReadonlyArray<string> = pinInputs?.localBotPinnedKeys ?? [];
  const computerPinnedBotsByHost = new Map<string, HomePinnedBotItem[]>();
  const stripBots: BotView[] = [];

  for (let i = 0; i < inputBots.length; i++) {
    const bot = inputBots[i];
    const host = hostMap.get(bot.hostId);
    if (host === undefined) continue;
    const pin = resolveBotPin(bot.hostId, bot.id, botPinsByHost[bot.hostId], localBotPinnedKeys);
    if (pin !== null) {
      const item: HomePinnedBotItem = {
        bot,
        hostName: host.name,
        hostPlatform: host.platform,
        scope: pin.scope,
        pinnedAt: pin.pinnedAt,
        localOnly: pin.localOnly,
        localIndex: pin.localIndex,
      };
      if (pin.scope === 'sidebar' || !grouped) {
        topPinnedBots.push(item);
        hostHadTopPinned.add(host.id);
      } else {
        const list = computerPinnedBotsByHost.get(host.id) ?? [];
        list.push(item);
        computerPinnedBotsByHost.set(host.id, list);
      }
    } else {
      stripBots.push(bot);
    }
  }

  // 2. Partition scoped Sessions & Tasks into top Pinned, per-host computer-pinned, and remaining project nodes
  const computerPinnedNodesByHost = new Map<string, HomeNode[]>();
  const remainingNodesByHost = new Map<string, HomeNode[]>();
  for (let i = 0; i < allNodes.length; i++) {
    const node = allNodes[i];
    if (!hostMap.has(node.hostId)) continue;
    // The project-only signature predates separate pin sections. Its callers
    // present their own pins and still need these nodes for totals and unread state.
    const scope = pinInputs === undefined ? null : effectiveSessionPinScope(node.pinnedAt, node.pinScope);
    if (scope === 'sidebar') {
      topPinnedNodes.push({
        node,
        scope: 'sidebar',
        pinnedAt: node.pinnedAt ?? 0,
      });
      hostHadTopPinned.add(node.hostId);
    } else if (scope === 'global') {
      if (!grouped) {
        topPinnedNodes.push({
          node,
          scope: 'global',
          pinnedAt: node.pinnedAt ?? 0,
        });
        hostHadTopPinned.add(node.hostId);
      } else {
        const list = computerPinnedNodesByHost.get(node.hostId) ?? [];
        list.push(node);
        computerPinnedNodesByHost.set(node.hostId, list);
      }
    } else {
      const bucket = remainingNodesByHost.get(node.hostId) ?? [];
      bucket.push(node);
      remainingNodesByHost.set(node.hostId, bucket);
    }
  }

  // 3. Assemble per-host groups and extract global (and in flat/single mode, computer-pinned) Projects & No project
  const rawGroups: HomeHostProjectGroup[] = [];
  const allUnpinnedFlatRaw: HomeProjectRowModel[] = [];

  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i];
    const noProj = noProjectByHost?.[host.id];
    const hostProjects = projectsByHost[host.id] ?? [];
    const hostRemainingNodes = remainingNodesByHost.get(host.id) ?? [];

    const ownerByPath = activeProjectOwnerByPath(hostProjects);
    const byPath = new Map<string, HomeNode[]>();
    const scratchNodes: HomeNode[] = [];
    for (let j = 0; j < hostRemainingNodes.length; j++) {
      const node = hostRemainingNodes[j];
      if (node.scratch) {
        scratchNodes.push(node);
      } else {
        const normalized = normalizeProjectPathKey(node.projectPath);
        const ownerPath = ownerByPath.get(normalized) ?? node.projectPath;
        const list = byPath.get(ownerPath) ?? [];
        list.push(node);
        byPath.set(ownerPath, list);
      }
    }

    const hostPinnedProjectRows: HomeProjectRowModel[] = [];
    const hostUnpinnedRows: HomeProjectRowModel[] = [];

    // No project: only shown when it has remaining scratch sessions
    if (scratchNodes.length > 0) {
      const noProjRow = buildHomeProjectRowModel(host, undefined, scratchNodes, noProj);
      const noProjScope = effectiveContainerPinScope(noProj?.pinnedAt, noProj?.pinScope);
      if (noProjScope === 'sidebar') {
        topPinnedProjects.push({
          row: noProjRow,
          scope: 'sidebar',
          pinnedAt: noProj?.pinnedAt ?? 0,
        });
        hostHadTopPinned.add(host.id);
      } else if (noProjScope === 'global') {
        if (!grouped) {
          topPinnedProjects.push({
            row: noProjRow,
            scope: 'global',
            pinnedAt: noProj?.pinnedAt ?? 0,
          });
          hostHadTopPinned.add(host.id);
        } else {
          hostPinnedProjectRows.push(noProjRow);
        }
      } else {
        hostUnpinnedRows.push(noProjRow);
      }
    }

    // Regular unarchived projects
    for (let j = 0; j < hostProjects.length; j++) {
      const project = hostProjects[j];
      if (project.archivedAt !== undefined) continue;
      const row = buildHomeProjectRowModel(host, project, byPath.get(project.path) ?? []);
      const scope = effectiveContainerPinScope(project.pinnedAt, project.pinScope);
      if (scope === 'sidebar') {
        topPinnedProjects.push({
          row,
          scope: 'sidebar',
          pinnedAt: project.pinnedAt ?? 0,
        });
        hostHadTopPinned.add(host.id);
      } else if (scope === 'global') {
        if (!grouped) {
          topPinnedProjects.push({
            row,
            scope: 'global',
            pinnedAt: project.pinnedAt ?? 0,
          });
          hostHadTopPinned.add(host.id);
        } else {
          hostPinnedProjectRows.push(row);
        }
      } else {
        hostUnpinnedRows.push(row);
      }
    }

    for (let j = 0; j < hostUnpinnedRows.length; j++) {
      allUnpinnedFlatRaw.push(hostUnpinnedRows[j]);
    }

    const orderedHostPinnedProjects = orderComputerPinnedProjectRows(
      hostPinnedProjectRows,
      noProj?.pinnedProjectOrder,
    );
    const sortedHostUnpinned = sortHomeProjects(hostUnpinnedRows, sort, true, homeProjectSortable);
    const filteredUnpinned: HomeProjectRowModel[] = showEmpty
      ? sortedHostUnpinned
      : sortedHostUnpinned.filter((row: HomeProjectRowModel): boolean => !homeProjectIsEmpty(row));
    const hiddenCount = sortedHostUnpinned.length - filteredUnpinned.length;

    const groupPinnedBots = (computerPinnedBotsByHost.get(host.id) ?? []).slice().sort(comparePinnedBots);
    const groupPinnedNodes = (computerPinnedNodesByHost.get(host.id) ?? []).slice().sort(compareComputerPinnedNodes);
    const combinedItems = orderedHostPinnedProjects.concat(filteredUnpinned);

    let waiting = 0;
    let running = 0;
    let latest = 0;
    for (let j = 0; j < groupPinnedBots.length; j++) {
      const b = groupPinnedBots[j].bot;
      waiting += botWaitingMetric(b);
      running += botRunningMetric(b);
      const bt = b.lastActivityAt ?? b.updatedAt;
      if (bt > latest) latest = bt;
    }
    for (let j = 0; j < groupPinnedNodes.length; j++) {
      const n = groupPinnedNodes[j];
      waiting += nodeWaitingCount(n);
      running += nodeRunningCount(n);
      if (n.updatedAt > latest) latest = n.updatedAt;
    }
    for (let j = 0; j < orderedHostPinnedProjects.length; j++) {
      const r = orderedHostPinnedProjects[j];
      waiting += homeProjectWaitingCount(r);
      running += homeProjectRunningCount(r);
      if (r.updatedAt > latest) latest = r.updatedAt;
    }
    for (let j = 0; j < hostUnpinnedRows.length; j++) {
      const r = hostUnpinnedRows[j];
      waiting += homeProjectWaitingCount(r);
      running += homeProjectRunningCount(r);
      if (r.updatedAt > latest) latest = r.updatedAt;
    }

    let visibleCountInHost = 0;
    for (let j = 0; j < combinedItems.length; j++) {
      if (combinedItems[j].project !== undefined) {
        visibleCountInHost++;
      }
    }

    const allInPinned =
      groupPinnedBots.length === 0 &&
      orderedHostPinnedProjects.length === 0 &&
      groupPinnedNodes.length === 0 &&
      filteredUnpinned.length === 0 &&
      hiddenCount === 0 &&
      hostHadTopPinned.has(host.id);

    rawGroups.push({
      host,
      pinnedBots: groupPinnedBots,
      pinnedProjects: orderedHostPinnedProjects,
      pinnedNodes: groupPinnedNodes,
      unpinnedItems: filteredUnpinned,
      items: combinedItems,
      allInPinned,
      hiddenEmptyCount: hiddenCount,
      visibleProjectCount: visibleCountInHost,
      waitingCount: waiting,
      runningCount: running,
      latestActivity: latest,
    });
  }

  // 4. Sort top Pinned section bands (global first, then computer-pinned; each by pinnedAt asc, then id)
  topPinnedBots.sort(comparePinnedBots);
  topPinnedProjects.sort(comparePinnedProjects);
  topPinnedNodes.sort(comparePinnedNodes);

  let pinnedWaiting = 0;
  let pinnedRunning = 0;
  for (let i = 0; i < topPinnedBots.length; i++) {
    pinnedWaiting += botWaitingMetric(topPinnedBots[i].bot);
    pinnedRunning += botRunningMetric(topPinnedBots[i].bot);
  }
  for (let i = 0; i < topPinnedProjects.length; i++) {
    pinnedWaiting += homeProjectWaitingCount(topPinnedProjects[i].row);
    pinnedRunning += homeProjectRunningCount(topPinnedProjects[i].row);
  }
  for (let i = 0; i < topPinnedNodes.length; i++) {
    pinnedWaiting += nodeWaitingCount(topPinnedNodes[i].node);
    pinnedRunning += nodeRunningCount(topPinnedNodes[i].node);
  }

  const pinnedSection: HomePinnedSection = {
    bots: topPinnedBots,
    projects: topPinnedProjects,
    nodes: topPinnedNodes,
    totalCount: topPinnedBots.length + topPinnedProjects.length + topPinnedNodes.length,
    waitingCount: pinnedWaiting,
    runningCount: pinnedRunning,
  };

  const orderedGroups = sortHomeHosts(
    rawGroups,
    sort,
    (g: HomeHostProjectGroup): string => g.host.name,
    (g: HomeHostProjectGroup): number => g.latestActivity,
  );

  // 5. Assemble flat / single-host unpinned list (pinned items already moved into top Pinned)
  const baseFlatAll: HomeProjectRowModel[] = several
    ? orderedBySequence(allUnpinnedFlatRaw, flatOrder, (row: HomeProjectRowModel): string => row.id)
    : allUnpinnedFlatRaw;
  const sortedFlatAll = sortHomeProjects(baseFlatAll, sort, true, homeProjectSortable);
  const flatVisible: HomeProjectRowModel[] = showEmpty
    ? sortedFlatAll
    : sortedFlatAll.filter((row: HomeProjectRowModel): boolean => !homeProjectIsEmpty(row));
  const hiddenEmpty = sortedFlatAll.length - flatVisible.length;

  const displayed: HomeProjectRowModel[] = [];
  for (let i = 0; i < topPinnedProjects.length; i++) {
    displayed.push(topPinnedProjects[i].row);
  }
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
    pinned: pinnedSection,
    stripBots,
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
  let agentId: string;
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
