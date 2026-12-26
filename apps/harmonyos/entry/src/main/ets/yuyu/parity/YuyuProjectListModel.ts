import {
  buildHomeGroups, computeDateBucket, homeNodeMatchesQuery, homeNodeTitle, homeNodeUnseen, orderProjectTreeNodes,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { BotView, HomeNode, SessionSummary } from '../../../../../../yuyu_kit/src/main/ets/index';
import { isProjectListed } from './YuyuHomeModel';
import type { HomeInput, HomeLine } from './YuyuHomeModel';

export type ListPhase = 'reading' | 'failed' | 'offline' | 'ready';
export type ListState = ListPhase | 'empty';
export type ListAction = 'archive' | 'confirmDelete' | 'pin' | 'unpin' | 'read' | 'unread' | 'restore';
export type ProjectPanel = 'files' | 'changes' | 'terminal' | 'routines';
export type GroupKind = 'main' | 'waiting' | 'running' | 'today' | 'yesterday' | 'this_week' | 'month' | 'project';

export interface ListSource {
  hostId: string;
  hostName: string;
  phase: ListPhase;
  missing?: string[];
}

export interface ProjectListInput extends ListSource {
  path: string | null;
  name: string;
  branch?: string;
  home: HomeInput;
  archivedCount?: number;
  waitingElsewhere?: number;
  canUseTerminal?: boolean;
  defaultAgent?: string;
}

export interface ListRow extends HomeLine {
  id: string;
  kind: 'task' | 'session' | 'batch' | 'chat';
  activity?: string;
  main?: boolean;
  chatBotId?: string;
  project?: string;
}

export interface ListGroup {
  key: string;
  kind: GroupKind;
  monthYear?: number;
  monthIndex?: number;
  project?: string;
  foldable: boolean;
  count: number;
  rows: ListRow[];
}

export interface ListView {
  groups: ListGroup[];
  state: ListState;
  total: number;
}

export function listCan(source: ListSource, method: string): boolean {
  return source.phase === 'ready' && !(source.missing ?? []).includes(method);
}

export function listArchiveCount(count?: number, missing?: string[]): number {
  return missing?.includes('sessions.list') || missing?.includes('sessions.archived') ? 0 : count ?? 0;
}

function inProject(input: ProjectListInput, hostId: string, path: string, scratch?: boolean): boolean {
  return input.hostId === hostId && (input.path === null ? !!scratch || !path : !scratch && path === input.path);
}

export function projectPanels(input: ProjectListInput): ProjectPanel[] {
  const panels: ProjectPanel[] = [];
  if (input.path !== null) {
    if (input.home.sessions.some(s => inProject(input, s.hostId, s.projectPath, s.scratch) &&
      !s.archivedAt && s.origin !== 'bot_main' && s.origin !== 'bot_work')) {
      if (listCan(input, 'files.list')) panels.push('files');
      if (listCan(input, 'git.status') && listCan(input, 'git.changes')) panels.push('changes');
    }
    if (input.canUseTerminal && listCan(input, 'terminals.list')) panels.push('terminal');
  }
  if (listCan(input, 'routines.list')) panels.push('routines');
  return panels;
}

export function sessionActions(source: ListSource, row: ListRow): ListAction[] {
  if (row.kind === 'batch' || row.kind === 'chat' || row.hostId !== source.hostId) return [];
  const actions: ListAction[] = [];
  const task = row.kind === 'task';
  if (listCan(source, task ? 'tasks.update' : 'sessions.markUnread')) actions.push(row.fresh ? 'read' : 'unread');
  if (!row.session?.parentId && listCan(source, task ? 'tasks.update' : 'sessions.pin')) {
    actions.push(row.session?.pinned || row.node?.pinnedAt !== undefined ? 'unpin' : 'pin');
  }
  if (listCan(source, task ? 'tasks.delete' : 'sessions.delete')) actions.push('confirmDelete');
  if (!row.session?.parentId && (task ? listCan(source, 'tasks.update') :
    listCan(source, 'sessions.archive') && listCan(source, 'sessions.unarchive'))) actions.push('archive');
  return actions;
}

function nodeRow(node: HomeNode, home: HomeInput): ListRow {
  const session = node.session;
  return {
    key: node.id, hostId: node.hostId, id: node.task?.id ?? node.id, kind: node.kind, node, session,
    activity: session ? home.detailBySession?.[session.id] : undefined,
    members: session ? home.swarmBySession?.[session.id] : undefined,
    title: homeNodeTitle(node), updatedAt: node.updatedAt, agentId: session?.agentId ?? node.task?.agents[0] ?? '',
    fresh: homeNodeUnseen(node), failed: node.failed, waiting: node.needsYou ? Math.max(1, node.requests) : 0,
    running: !node.needsYou && node.running ? 1 : 0,
  };
}

// HomeTree normally skips Bot roots. Supply a tree-only root for the
// descendants of an already selected conversation. Keep the original summary
// for display and routing. No visibility decisions are made on these roots.
function treeRoot(s: SessionSummary): SessionSummary {
  return {
    id: s.id, hostId: s.hostId, hostName: s.hostName, title: s.title, projectName: s.projectName,
    projectPath: s.projectPath, scratch: s.scratch, agentId: s.agentId, agentName: s.agentName, model: s.model,
    effort: s.effort, permissionMode: s.permissionMode, phase: s.phase, pendingRequestCount: s.pendingRequestCount,
    contextPercent: s.contextPercent, updatedAt: s.updatedAt, unread: s.unread,
  };
}

export function attachListChildren(rows: ListRow[], home: HomeInput): void {
  const parents = new Map<string, ListRow>();
  for (const row of rows) {
    if (!row.session || row.node || row.chat?.archived) continue;
    parents.set(row.session.id, row);
  }
  if (!parents.size) return;
  const hidden = new Set<string>(home.dustHiddenSessionIds ?? []);
  const sessions = home.sessions.concat(home.subSessions ?? []).filter(s =>
    !!s.parentId && !hidden.has(s.id) && s.archivedAt === undefined);
  if (!sessions.length && !home.swarmBySession) return;
  parents.forEach((row: ListRow): void => {
    if (row.session) sessions.push(treeRoot(row.session));
  });
  const tree = buildHomeGroups(sessions, [], [], null);
  for (const node of tree.needsYou.concat(tree.running, tree.recent)) {
    const row = parents.get(node.id);
    if (!row) continue;
    node.session = row.session;
    row.node = node;
    row.members = home.swarmBySession?.[node.id];
    row.waiting = Math.max(row.waiting, node.requests);
    row.running = !row.waiting && (node.running || row.running) ? 1 : 0;
  }
}

export function workRow(session: SessionSummary, home: HomeInput): ListRow {
  const waiting = Math.max(session.pendingRequestCount, session.phase === 'needs_you' ? 1 : 0);
  return {
    key: session.id, hostId: session.hostId, id: session.id, kind: 'session', title: session.title,
    updatedAt: session.updatedAt, agentId: session.agentId, session, fresh: session.unread,
    activity: home.detailBySession?.[session.id],
    failed: session.phase === 'error', waiting,
    running: !waiting && session.phase === 'running' ? 1 : 0,
  };
}

// HomeTree excludes Bot work. Both a project and its single-Bot drill-down
// must include the same live exceptions to the Bot's display preference.
export function projectWork(home: HomeInput, hostId: string, path: string): SessionSummary[] {
  return projectWorkSnapshot(home, hostId, path).sessions;
}

interface ProjectWorkSnapshot {
  sessions: SessionSummary[];
  listed: number;
}

function projectWorkSnapshot(home: HomeInput, hostId: string, path: string): ProjectWorkSnapshot {
  const hidden = new Set<string>(home.dustHiddenSessionIds ?? []);
  const byId = new Map<string, SessionSummary>();
  const shown = new Set<string>(home.shownBotIds ?? []);
  // Older settings used a bare Bot id. Only expand it for an unambiguous owner.
  for (const id of home.shownBotIds ?? []) {
    const owners = home.bots.filter(bot => bot.id === id);
    if (owners.length === 1) shown.add(owners[0].hostId + '/' + id);
  }
  // Live work is visible in the list even when it does not contribute to Home's project count.
  let listed = 0;
  for (const s of home.botSessions ?? []) {
    if (s.hostId !== hostId || s.origin !== 'bot_work' || !s.bot || s.archivedAt !== undefined ||
      s.scratch || s.projectPath !== path || hidden.has(s.id)) continue;
    const visible = isProjectListed(s, home.visibilityBySession?.[s.id], shown.has((s.bot.homeHostId || hostId) + '/' + s.bot.botId));
    if (visible && !byId.has(s.id)) listed++;
    if (visible || s.phase === 'running' || s.phase === 'needs_you' || s.pendingRequestCount > 0) {
      byId.set(s.id, s);
    }
  }
  return { sessions: Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt), listed };
}

function workRows(input: ProjectListInput, sessions: SessionSummary[], query: string): ListRow[] {
  if (input.path === null) return [];
  const bots = new Map<string, BotView>();
  for (const bot of input.home.bots) bots.set(JSON.stringify([bot.hostId, bot.id]), bot);
  const result: ListRow[] = [];
  const batches = new Map<string, ListRow>();
  // Resolve descendant activity while each dispatched session still has its own row.
  const rows = sessions.map(session => workRow(session, input.home));
  attachListChildren(rows, input.home);
  for (const row of rows) {
    const session = row.session;
    if (!session) continue;
    const key = JSON.stringify([session.bot?.homeHostId || input.hostId, session.bot?.botId]);
    const bot = bots.get(key);
    row.dispatchedBy = bot;
    // A search opens the individual match, even if it normally sits inside a batch.
    if (!bot || query.trim()) {
      if (listMatches(row, query)) result.push(row);
      continue;
    }
    const batch = batches.get(key);
    if (!batch) {
      batches.set(key, row);
      result.push(row);
      continue;
    }
    if (!batch.batch) {
      batch.kind = 'batch';
      batch.key = 'work:' + key;
      batch.id = bot.id;
      batch.title = bot.name;
      batch.session = undefined;
      batch.node = undefined;
      batch.members = undefined;
      batch.activity = undefined;
      batch.agentId = bot.agentId;
      batch.waiting = batch.waiting > 0 ? 1 : 0;
      batch.failed = false;
    }
    batch.batch = (batch.batch ?? 1) + 1;
    batch.waiting += row.waiting ? 1 : 0;
    batch.running += row.running;
    batch.fresh = batch.fresh || row.fresh;
  }
  return result;
}

export function listRowAnchor(row: ListRow): string {
  return 'list-row-' + JSON.stringify([row.hostId, row.kind, row.key]);
}

export function listMatches(row: ListRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (row.node && homeNodeMatchesQuery(row.node, needle)) return true;
  return [row.title, row.session?.title ?? '', row.session?.branch ?? '', row.project ?? ''].some(text => text.toLowerCase().includes(needle));
}

function groupRank(kind: GroupKind): number {
  return ['main', 'waiting', 'running', 'today', 'yesterday', 'this_week', 'month', 'project'].indexOf(kind);
}

export function listGroups(rows: ListRow[], nowMs: number, byProject: boolean = false,
  byCreated: boolean = false): ListGroup[] {
  const groups = new Map<string, ListGroup>();
  for (const row of rows) {
    const bucket = computeDateBucket(byCreated ? row.node?.createdAt ?? row.updatedAt : row.updatedAt, nowMs);
    const kind: GroupKind = row.main ? 'main' : row.waiting ? 'waiting' : row.running ? 'running' :
      byProject && bucket.kind !== 'today' ? 'project' : bucket.kind;
    const key = kind === 'project' ? JSON.stringify(['project', row.hostId, row.session?.scratch ? '' : row.session?.projectPath]) :
      kind === 'month' ? bucket.key : kind;
    let group = groups.get(key);
    if (!group) {
      group = {
        kind, key, count: 0, monthYear: bucket.monthYear, monthIndex: bucket.monthIndex, project: row.project,
        foldable: kind === 'this_week' || kind === 'month' || kind === 'project', rows: [],
      };
      groups.set(key, group);
    }
    group.count += kind === 'waiting' ? (row.batch ? row.waiting : 1) :
      kind === 'running' ? row.running : row.batch ?? 1;
    group.rows.push(row);
  }
  return Array.from(groups.values()).sort((a, b) => groupRank(a.kind) - groupRank(b.kind) ||
    (a.kind === 'month' ? (b.monthYear ?? 0) - (a.monthYear ?? 0) || (b.monthIndex ?? 0) - (a.monthIndex ?? 0) : 0));
}

export function projectListView(input: ProjectListInput, query: string, nowMs: number): ListView {
  const home = input.home;
  const hidden = new Set<string>(home.dustHiddenSessionIds ?? []);
  const hiddenTasks = new Set<string>(home.dustHiddenTaskIds ?? []);
  const sessions = home.sessions.concat(home.subSessions ?? []).filter(s => !hidden.has(s.id) &&
    s.archivedAt === undefined && s.bot?.role !== 'main');
  const tasks = (home.tasks ?? []).filter(task => !task.archivedAt && !hiddenTasks.has(task.hostId + '/task/' + task.id));
  const tree = buildHomeGroups(sessions, tasks, home.taskSessions ?? [], input.hostId);
  // A child of a Bot session would otherwise look like a root because
  // HomeTree leaves out the parent. Keep it under its own card only.
  const botRoots = new Set<string>((home.botSessions ?? []).map(s => s.id));
  const nodes = tree.needsYou.concat(tree.running, tree.recent).filter(node => {
    const parent = node.session?.parentId;
    const prefix = node.hostId + '/';
    if (parent && botRoots.has(parent.startsWith(prefix) ? parent : prefix + parent)) return false;
    return inProject(input, node.hostId, node.projectPath, node.scratch);
  });
  const prefs = home.noProjectByHost?.[input.hostId];
  const order = input.path === null ? prefs : home.projectsByHost[input.hostId]?.find(p => p.path === input.path);
  const sort = order?.sessionSort ?? 'activity';
  const rows = orderProjectTreeNodes(nodes, sort, order?.sessionOrder, prefs?.pinnedSessionSort, prefs?.pinnedSessionOrder)
    .map(node => nodeRow(node, home));
  const sent = input.path === null ? undefined : projectWorkSnapshot(home, input.hostId, input.path);
  const work = workRows(input, sent?.sessions ?? [], query);
  const total = nodes.length + (sent?.listed ?? 0);
  const shown = rows.filter(row => listMatches(row, query)).concat(work);
  if (work.length && sort === 'activity') shown.sort((a, b) => b.updatedAt - a.updatedAt);
  if (work.length && sort === 'name') shown.sort((a, b) => a.title.localeCompare(b.title));
  const groups = listGroups(shown, nowMs, false, sort === 'created');
  const empty = !nodes.length && !sent?.sessions.length;
  return { groups, total, state: input.phase === 'ready' && empty ? 'empty' : input.phase };
}
