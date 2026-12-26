import type { InstalledYuyuPlugin } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { ParsedSkillUpdateInfo } from '../../../../../../yuyu_kit/src/main/ets/model/MarketplaceRedesign';
import type { ArtifactSummary, HostSummary, SessionSummary } from '../../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import type { MarketplaceInstalledItem, MarketplaceInstalledSummary } from '../../../../../../yuyu_kit/src/main/ets/model/MarketplaceModels';
import { startedTaskSteps, workflowLocaleName, workflowStepName } from '../../../../../../yuyu_kit/src/main/ets/model/WorkflowModels';
import type { PullRequestRef, TaskNeedSummary, TaskSummary, TaskViewSummary } from '../../../../../../yuyu_kit/src/main/ets/model/WorkflowModels';

export type LibraryArea = 'tasks' | 'artifacts' | 'market';
export type LibraryLoad = 'loading' | 'failed' | 'ready' | 'unsupported';
export type LibraryState = 'loading' | 'failed' | 'offline' | 'empty' | 'results' | 'hidden';
export type TaskStand = 'needsYou' | 'running' | 'stopped' | 'finished';

export interface LibraryScope {
  hostId?: string;
  project?: string;
}

export interface LibraryProject {
  hostId: string;
  path: string;
  name: string;
}

// List contents alone cannot distinguish an empty answer from one still on the way.
export interface LibraryRead {
  hostId: string;
  artifacts?: LibraryLoad;
  tasks?: LibraryLoad;
  taskRows?: TaskSummary[];
  market?: LibraryLoad;
  installed?: MarketplaceInstalledSummary;
  // Only updates eligible for the existing Marketplace batch action.
  updates?: MarketplaceInstalledItem[];
  updating?: boolean;
  retryStep?: boolean;
}

export interface LibraryInput {
  hosts: HostSummary[];
  projects: LibraryProject[];
  reads: LibraryRead[];
  artifacts: ArtifactSummary[];
  tasks: TaskSummary[];
  views: TaskViewSummary[];
  taskSessions: SessionSummary[];
  language: string;
  allowMarket: boolean;
  unreadable?: boolean;
  loading?: boolean;
  now?: number;
}

export interface LibraryNotice {
  hostId: string;
  name: string;
  state: LibraryState;
}

export interface LibrarySection<T> {
  rows: T[];
  total: number;
  state: LibraryState;
  notices: LibraryNotice[];
}

export interface LibraryTask {
  task: TaskSummary;
  stand: TaskStand;
  host: string;
  online: boolean;
  workflow: string;
  step: string;
  stop?: TaskNeedSummary;
  retryStep?: string;
  pr?: PullRequestRef;
}

export interface LibraryGroup {
  stand: TaskStand;
  total: number;
  rows: LibraryTask[];
}

export interface LibraryItem {
  hostId: string;
  host: string;
  item: MarketplaceInstalledItem;
}

export interface LibraryDisplay {
  state: LibraryState;
  name: string;
  scope: LibraryScope;
  projects: LibraryProject[];
  artifacts: LibrarySection<ArtifactSummary>;
  tasks: LibrarySection<LibraryTask>;
  groups: LibraryGroup[];
  live: number;
  market: LibrarySection<LibraryItem>;
  updates: LibraryItem[];
  updating: boolean;
}

// SearchMarketplace keeps the batch predicate private. The route test runs both against the same list.
export function libraryUpdates(installed: MarketplaceInstalledSummary, plugins: InstalledYuyuPlugin[],
  skills: Record<string, ParsedSkillUpdateInfo>): MarketplaceInstalledItem[] {
  return installed.items.filter(item => {
    if (item.builtIn || item.external) return false;
    if (item.kind === 'plugin') {
      return item.availableUpdateRevision !== undefined && plugins.some(p => p.id === item.id &&
        p.held === undefined && p.availableUpdate?.revision === item.availableUpdateRevision);
    }
    return item.hasUpdate === true || item.status === 'update_available' ||
      (item.kind === 'skill' && skills[item.id]?.hasUpdate === true);
  });
}

const order: TaskStand[] = ['needsYou', 'running', 'stopped', 'finished'];

function connection(host: HostSummary): LibraryState {
  const signal = host.signal ?? (host.connection === 'offline' ? 'offline' : 'connected');
  if (signal === 'connected') return 'results';
  return signal === 'connecting' || signal === 'reconnecting' ? 'loading' : 'offline';
}

function stateOf(host: HostSummary, load?: LibraryLoad): LibraryState {
  if (load === 'unsupported') return 'hidden';
  const status = connection(host);
  if (status !== 'results') return status;
  return load === 'ready' ? 'results' : load ?? 'loading';
}

function section<T>(hosts: HostSummary[], state: (host: HostSummary) => LibraryState,
  rows: T[], total: number, unreadable: boolean): LibrarySection<T> {
  const notices: LibraryNotice[] = [];
  let visible = false;
  for (const host of hosts) {
    const status = state(host);
    if (status === 'hidden') continue;
    visible = true;
    if (status !== 'results') notices.push({ hostId: host.id, name: host.name, state: status });
  }
  let status: LibraryState = 'empty';
  if (!visible) status = 'hidden';
  else if (total > 0) status = 'results';
  else if (unreadable || notices.some(n => n.state === 'failed')) status = 'failed';
  else if (notices.some(n => n.state === 'loading')) status = 'loading';
  else if (notices.length) status = 'offline';
  return { rows, total, state: status, notices };
}

function rowKey(hostId: string, id: string): string {
  return JSON.stringify([hostId, id]);
}

function taskLine(host: HostSummary, task: TaskSummary, view: TaskViewSummary | undefined,
  sessions: Map<string, SessionSummary>, read: LibraryRead | undefined, language: string, now: number): LibraryTask {
  const online = connection(host) === 'results';
  const stop = view?.needs.find(n => n.kind === 'stuck' || n.kind === 'blocked' || n.kind === 'end_merge');
  const failed = task.error ? task.steps.find(s => s.state === 'error') : undefined;
  const step = task.steps.find(s => s.id === stop?.stepId) ?? failed ??
    task.steps.find(s => s.state === 'running' || s.state === 'needs_you') ?? task.steps.find(s => s.state === 'waiting');
  const stand: TaskStand = task.status !== 'running' ? 'finished' :
    stop || failed ? 'stopped' : task.needsYou ? 'needsYou' : 'running';
  const reason = stop?.blockedReason;
  // TaskDock offers a retry for blocked and stuck steps. Merge problems open the task.
  const blocked = stop?.kind === 'blocked' && (reason?.kind !== 'limit' ||
    (reason.resetsAt !== undefined && reason.resetsAt <= now));
  const retry = online && read?.retryStep === true && read.tasks === 'ready' && stand === 'stopped' &&
    (stop?.kind === 'stuck' || blocked);
  let pr: PullRequestRef | undefined;
  if (task.status === 'done') {
    for (const started of startedTaskSteps(task).slice().reverse()) {
      if (started.sessionId) pr = sessions.get(host.id + '/' + started.sessionId)?.pr;
      if (pr) break;
    }
  }
  return { task, stand, host: host.name, online, stop, pr, retryStep: retry ? stop?.stepId : undefined,
    workflow: workflowLocaleName(view, task, language), step: step ? workflowStepName(view, step, language) : '' };
}

function taskGroups(rows: LibraryTask[], expanded: boolean): LibraryGroup[] {
  const groups: LibraryGroup[] = [];
  for (const stand of order) {
    const items = rows.filter(row => row.stand === stand);
    if (items.length === 0) continue;
    groups.push({ stand, total: items.length, rows: stand === 'finished' && !expanded ? items.slice(0, 9) : items });
  }
  return groups;
}

// An old button may outlive its task view. Never apply it to a newer step.
export function currentRetryStep(page: LibraryDisplay, row: LibraryTask): string | undefined {
  const previous = row.task;
  const stopped = page.groups.find(group => group.stand === 'stopped');
  const current = stopped?.rows.find(line => line.task.hostId === previous.hostId &&
    line.task.id === previous.id && line.task.updatedAt === previous.updatedAt);
  return current?.retryStep === row.stop?.stepId ? current?.retryStep : undefined;
}

export function libraryModel(data: LibraryInput, scope: LibraryScope, expanded: boolean): LibraryDisplay {
  const selected = data.hosts.find(h => h.id === scope.hostId);
  const hosts = selected ? [selected] : data.hosts;
  const project = selected ? scope.project : undefined;
  const projects = data.projects.filter(p => data.hosts.some(h => h.id === p.hostId));
  const name = project === undefined ? selected?.name ?? '' :
    projects.find(p => p.hostId === selected?.id && p.path === project)?.name ?? project;
  const reads = new Map<string, LibraryRead>();
  for (const read of data.reads) reads.set(read.hostId, read);
  const byId = new Map<string, HostSummary>();
  for (const h of hosts) byId.set(h.id, h);
  const unreadable = data.unreadable === true && !selected;
  const state: LibraryState = hosts.length ? 'results' : unreadable ? 'failed' : data.loading ? 'loading' : 'empty';

  const artifacts = data.artifacts.filter(a => byId.has(a.hostId) && reads.get(a.hostId)?.artifacts !== 'unsupported' &&
    a.deletedAt === undefined && (project === undefined || (!a.scratch && a.project === project)));
  artifacts.sort((a, b) => b.updatedAt - a.updatedAt || rowKey(a.hostId, a.id).localeCompare(rowKey(b.hostId, b.id)));

  const sessions = new Map<string, SessionSummary>();
  for (const session of data.taskSessions) sessions.set(session.id, session);
  const views = new Map<string, TaskViewSummary>();
  for (const view of data.views) views.set(rowKey(view.summary.hostId, view.summary.id), view);
  const lines: LibraryTask[] = [];
  for (const task of data.tasks) {
    const host = byId.get(task.hostId);
    const read = reads.get(task.hostId);
    if (!host || task.archivedAt !== undefined || read?.tasks === 'unsupported' ||
      (project !== undefined && project !== task.projectPath)) continue;
    const view = views.get(rowKey(task.hostId, task.id));
    lines.push(taskLine(host, task, view?.summary.updatedAt === task.updatedAt ? view : undefined,
      sessions, read, data.language, data.now ?? 0));
  }
  lines.sort((a, b) => b.task.updatedAt - a.task.updatedAt ||
    rowKey(a.task.hostId, a.task.id).localeCompare(rowKey(b.task.hostId, b.task.id)));
  const groups = taskGroups(lines, expanded);
  let live: LibraryTask[] = [];
  for (const g of groups) if (g.stand !== 'finished') live = live.concat(g.rows);
  const preview = live.length ? live.slice(0, 4) : lines.slice(0, 2);

  const marketState = (host: HostSummary): LibraryState => {
    if (project !== undefined || !data.allowMarket) return 'hidden';
    const read = reads.get(host.id);
    const value = stateOf(host, read?.market);
    return value === 'results' && !read?.installed ? 'loading' : value;
  };
  const needs: LibraryItem[] = [];
  const updates: LibraryItem[] = [];
  let installed = 0;
  let updating = false;
  for (const host of hosts) {
    const read = reads.get(host.id);
    if (marketState(host) !== 'results' || !read?.installed) continue;
    installed += read.installed.counts.all;
    for (const item of read.installed.items) {
      if (item.isProblem) needs.push({ hostId: host.id, host: host.name, item });
    }
    for (const item of read.updates ?? []) updates.push({ hostId: host.id, host: host.name, item });
    if (read.updating) updating = true;
  }

  return {
    state, name, scope: selected ? scope : {}, projects,
    artifacts: section(hosts, h => stateOf(h, reads.get(h.id)?.artifacts), artifacts.slice(0, 8), artifacts.length, unreadable),
    tasks: section(hosts, h => stateOf(h, reads.get(h.id)?.tasks), preview, lines.length, unreadable),
    groups, live: live.length, updates, updating,
    market: section(hosts, marketState, needs.slice(0, 3), installed, unreadable),
  };
}
