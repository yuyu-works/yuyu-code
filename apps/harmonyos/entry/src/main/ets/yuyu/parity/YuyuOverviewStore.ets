import {
  wordedText, yuyuActivityTitle, yuyuPermissionBody,
  buildHomeGroups, compareOverviewWork, followTaskState, inboxWaitingKey, isActiveBotWork, isBotRequestWorking, isRunFailed, isSessionAtWork, OverviewAwayTracker,
  OverviewBucket, overviewWaitingKey, rawSessionIdOf, routineRowStatus, stepSessionHost, uniqueOverviewWaitingKeys,
} from '@yuyu/kit';
import type {
  AgentInboxItem, BotRequest, BotView, FollowTaskWaitingRow, HomeNode, HostSummary, InboxSenderThread, OverviewKind,
  OverviewWorkOrder, Routine, SessionSummary, TaskStepSummary, TaskSummary,
} from '@yuyu/kit';
import { buildUnifiedReviewItems } from '../../components/OverviewReviewTypes';
import type { AppStore } from '../../state/AppStore';
import type { NeedItem } from '../../state/RequestStore';
import type { AppLanguage } from '../../theme/Strings';
import { overviewWords } from './YuyuOverviewText';
import type { OverviewWords } from './YuyuOverviewText';

export interface OverviewWorkItem extends OverviewWorkOrder {
  hostId: string;
  hostName: string;
  online: boolean;
  projectPath: string;
  projectName: string;
  kind: OverviewKind;
  title: string;
  activity: string;
  unread: boolean;
  canStop: boolean;
  canArchive: boolean;
  canResume: boolean;
  task?: TaskSummary;
  session?: SessionSummary;
  routine?: Routine;
  handOff?: AgentInboxItem;
  request?: NeedItem;
  children: SessionSummary[];
  botName?: string;
  botHostId?: string;
  botId?: string;
  botCreatedAt?: number;
  dispatch?: BotRequest;
}

export interface OverviewProjectGroup {
  id: string;
  name: string;
  waiting: number;
  running: number;
  items: OverviewWorkItem[];
}

export interface OverviewProjection {
  active: OverviewWorkItem[];
  idle: OverviewWorkItem[];
  groups: OverviewProjectGroup[];
  quietProjects: number;
  offline: HostSummary[];
  failed: boolean;
  loading: boolean;
  summaries: InboxSenderThread[];
  permissions: NeedItem[];
  waitingIds: string[];
  awayKey: string;
}

export function emptyOverview(): OverviewProjection {
  return {
    active: [], idle: [], groups: [], quietProjects: 0, offline: [], failed: false, loading: false,
    summaries: [], permissions: [], waitingIds: [], awayKey: '',
  };
}

export function overviewKindName(kind: OverviewKind, w: OverviewWords): string {
  if (kind === 'session') return w.session;
  if (kind === 'workflow') return w.workflow;
  if (kind === 'routine') return w.routine;
  if (kind === 'bot') return w.bot;
  return w.all;
}

export function overviewStepName(step: TaskStepSummary): string {
  return step.displayName || step.generatedTitle || step.name || step.id;
}

export function overviewStepState(step: TaskStepSummary, w: OverviewWords): string {
  if (step.state === 'needs_you') return w.waiting;
  if (step.state === 'running') return w.running;
  if (step.state === 'done') return w.finished;
  if (step.state === 'error') return w.failed;
  if (step.state === 'waiting') return w.pending;
  return w.notReached;
}

export function overviewStatus(item: OverviewWorkItem, w: OverviewWords): string {
  if (!item.online) return w.offline;
  if (item.bucket === OverviewBucket.waiting) return w.waiting;
  if (item.dispatch && !item.session && item.dispatch.status !== 'running') return w.queued;
  if (item.bucket === OverviewBucket.running) return w.running;
  if (item.bucket === OverviewBucket.stopped) {
    if (item.session?.interrupted) return w.interrupted;
    if (item.task?.error || item.session?.phase === 'error' || item.routine) return w.failed;
    return w.stopped;
  }
  return item.bucket === OverviewBucket.idle ? w.quiet : w.finished;
}

function taskBucket(task: TaskSummary, waiting: boolean): OverviewBucket {
  if (task.status === 'cancelled') return OverviewBucket.stopped;
  if (task.status === 'done' || task.status === 'dropped') return task.unread ? OverviewBucket.doneUnread : OverviewBucket.idle;
  if (task.needsYou || waiting) return OverviewBucket.waiting;
  if (task.error) return OverviewBucket.stopped;
  if (task.running || task.status === 'running') return OverviewBucket.running;
  return task.unread ? OverviewBucket.doneUnread : OverviewBucket.idle;
}

function taskActivity(task: TaskSummary, w: OverviewWords): string {
  if (task.status === 'cancelled') return w.stopped;
  if (task.status === 'dropped' || task.end === 'dropped') return w.dropped;
  if (task.status === 'done') return w.finished;
  const step = task.steps.find(s => s.state === 'needs_you') ?? task.steps.find(s => s.state === 'running');
  if (step) return step.question || overviewStepName(step);
  return task.error ? w.failed : task.workflowShortName || task.workflowName;
}

function sessionBucket(s: SessionSummary, node: HomeNode | undefined, unread: boolean): OverviewBucket {
  const waiting = s.phase === 'needs_you' || s.pendingRequestCount > 0;
  // Bot work normally delegates permissions to its Bot. Only escalated requests block the user.
  if (node?.needsYou || (s.origin !== 'bot_work' && waiting)) return OverviewBucket.waiting;
  if (s.interrupted || s.phase === 'error' || s.status === 'failed' || s.attention === 'error') return OverviewBucket.stopped;
  if (node?.running || isSessionAtWork(s) || (s.origin === 'bot_work' && waiting)) return OverviewBucket.running;
  const ending = s.lastTurn?.reason ?? s.lastTurnReason;
  if (s.lastTurn?.limit || ending === 'failed' || ending === 'cancelled') return OverviewBucket.stopped;
  return unread ? OverviewBucket.doneUnread : OverviewBucket.idle;
}

function sessionActivity(s: SessionSummary, bucket: OverviewBucket, w: OverviewWords, language: AppLanguage): string {
  if (bucket === OverviewBucket.waiting && s.pendingRequestCount === 0 && s.phase !== 'needs_you' && !s.bot) return w.childWaiting;
  if (bucket === OverviewBucket.stopped) return s.lastTurn?.error || (s.interrupted ? w.interrupted : w.stopped);
  if (bucket === OverviewBucket.running || bucket === OverviewBucket.waiting) {
    return s.activity?.detail || s.plan?.current?.text || yuyuActivityTitle(s.activity, language === 'zh-CN') || s.agentName;
  }
  return s.lastTurn?.summary || s.plan?.lastCompleted?.text || s.branch || s.agentName;
}

// A request belongs to the dispatching computer, while its session belongs to the worker.
// Re-check both when tapping, since either can change while the inspector stays open.
export function overviewBotTarget(store: AppStore, item: OverviewWorkItem): BotView | undefined {
  if (!item.botHostId || !item.botId || !store.hasPairedHost(item.botHostId)) return undefined;
  if (item.session) {
    const session = store.findSession(item.session.id);
    if (!session || session.hostId !== item.hostId || session.createdAt !== item.session.createdAt ||
      session.bot?.botId !== item.botId || store.resolveBotHomeHost(session.hostId, session.bot) !== item.botHostId) return undefined;
  } else if (!item.dispatch || !store.botRequests.some(r => r.id === item.dispatch?.id &&
    r.hostId === item.botHostId && r.botId === item.botId && r.createdAt === item.dispatch?.createdAt &&
    (r.targetHostId || r.hostId) === item.hostId)) return undefined;
  const bot = store.botById(item.botHostId, item.botId);
  return bot?.createdAt === item.botCreatedAt ? bot : undefined;
}

function sessionKey(host: string, id: string): string {
  return overviewWaitingKey(host, 'session', rawSessionIdOf(id));
}

function needKey(item: NeedItem, parents: Map<string, string>): string {
  if (item.task) return overviewWaitingKey(item.hostId, 'task', item.task.id);
  if (item.routine) return overviewWaitingKey(item.hostId, 'routine', item.routine.id);
  if (item.sessionId) {
    const key = sessionKey(item.hostId, item.sessionId);
    return parents.get(key) ?? key;
  }
  return item.id;
}

function nodeKey(node: HomeNode): string {
  return node.task ? overviewWaitingKey(node.hostId, 'task', node.task.id) : sessionKey(node.hostId, node.id);
}

function parentsBySession(nodes: HomeNode[]): Map<string, string> {
  const parents = new Map<string, string>();
  for (const node of nodes) {
    const owner = nodeKey(node);
    for (const agent of node.subagents) parents.set(sessionKey(agent.hostId || node.hostId, agent.id), owner);
    for (const child of node.children) {
      const id = child.sessionId || child.session?.id;
      const childHost = child.session?.hostId || (id ? stepSessionHost(node.hostId, id) : node.hostId);
      if (id) parents.set(sessionKey(childHost, id), owner);
      for (const sub of child.subagents) parents.set(sessionKey(sub.hostId || stepSessionHost(childHost, sub.id), sub.id), owner);
    }
  }
  return parents;
}

function groups(active: OverviewWorkItem[], kind: OverviewKind): OverviewProjectGroup[] {
  const map = new Map<string, OverviewProjectGroup>();
  for (const item of active) {
    if (kind !== 'all' && item.kind !== kind) continue;
    const key = item.projectPath ? item.projectName : '';
    let group = map.get(key);
    if (!group) {
      group = { id: key, name: item.projectName, waiting: 0, running: 0, items: [] };
      map.set(key, group);
    }
    if (item.bucket === OverviewBucket.waiting) group.waiting++;
    if (item.bucket === OverviewBucket.running) group.running++;
    group.items.push(item);
  }
  const result = Array.from(map.values());
  for (const group of result) {
    group.items.sort(compareOverviewWork);
  }
  return result.sort((a, b) => {
    if (!!a.id !== !!b.id) return a.id ? -1 : 1;
    if (!!a.waiting !== !!b.waiting) return a.waiting ? -1 : 1;
    return b.items[0].updatedAt - a.items[0].updatedAt || a.name.localeCompare(b.name);
  });
}

// Project list data comes from the same immutable summaries as Home. Fetch a session's outputs
// or a task's full workflow only after opening that one item.
export function projectOverview(store: AppStore, language: AppLanguage, kind: OverviewKind,
  away: OverviewAwayTracker, team: string[] = []): OverviewProjection {
  const view = emptyOverview();
  const w = overviewWords(language);
  const hosts = new Map<string, HostSummary>();
  const projects = new Set<string>();
  view.failed = store.hostsUnread || store.unreadableHostIds.length > 0;
  for (const host of store.hosts) {
    hosts.set(host.id, host);
    const reads = ['tasks', 'bots', 'routines'].map(list => store.homeListReads[host.id + '/' + list]);
    if (!store.isHostConnected(host.id)) view.offline.push(host);
    else if (store.failedListHosts.includes(host.id) || reads.includes('failed') ||
      store.routinesErrorByHost[host.id]) view.failed = true;
    else if (!store.demoOnly && (!store.sessionCardListReady(host.id) || reads.includes('reading'))) view.loading = true;
    for (const project of store.hostProjectsByHost[host.id] ?? []) {
      if (project.archivedAt === undefined) projects.add(JSON.stringify([host.id, project.path]));
    }
  }
  const hidden = new Set<string>(store.dustHiddenSessionIds);
  const hiddenTasks = new Set<string>(store.dustHiddenTaskIds);
  const sessions = store.sessions.concat(store.subSessions).filter(s => !s.prepared && !hidden.has(s.id));
  const tasks = store.tasks.filter(t => !hiddenTasks.has(t.hostId + '/task/' + t.id));
  const tree = buildHomeGroups(sessions, tasks, store.taskSessions, null, store.hostProjectsByHost,
    store.botSessions.concat(store.archivedSessions));
  const nodes = tree.needsYou.concat(tree.running, tree.recent);
  const parents = parentsBySession(nodes);
  const threads = store.inboxThreads();
  const handOffs = new Map<string, InboxSenderThread>();
  const needs = new Map<string, NeedItem>();
  const waiting: string[] = team.slice();
  const following: FollowTaskWaitingRow[] = [];
  for (const row of buildUnifiedReviewItems(store, null)) {
    if (row.needItem) {
      const key = needKey(row.needItem, parents);
      if (!needs.has(key)) needs.set(key, row.needItem);
      waiting.push(key);
      const need = row.needItem;
      if ((need.request?.asks ?? need.request)?.kind === 'permission') view.permissions.push(need);
      if (need.task || need.sessionId) {
        following.push({ hostId: need.hostId, isTask: !!need.task, itemId: need.task?.id ?? rawSessionIdOf(need.sessionId ?? ''),
          waits: true, line: need.title });
      }
    } else if (row.kind === 'bot_delivery') waiting.push(row.key);
  }
  for (const thread of threads) {
    const latest = thread.latest;
    if (thread.hasUnread && (store.onPhoneClock(thread.hostId, latest.createdAt) >= (away.awaySinceMs ?? 0) || latest.autoArchiveSummary)) {
      view.summaries.push(thread);
    }
    if (!thread.hasWaitingHandOff) continue;
    const key = inboxWaitingKey(thread.hostId, thread.waitingHandOff ?? latest);
    if (!handOffs.has(key)) handOffs.set(key, thread);
  }
  view.waitingIds = uniqueOverviewWaitingKeys(waiting, Array.from(handOffs.keys()));
  view.awayKey = away.activeBatchKey(view.waitingIds, view.summaries.map(s => s.id)) ?? '';
  view.summaries = view.summaries.slice(0, 3);
  const listed = new Set<string>();
  const append = (item: OverviewWorkItem): void => {
    const host = hosts.get(item.hostId);
    if (!host || listed.has(item.id)) return;
    listed.add(item.id);
    item.hostName = host.name;
    item.updatedAt = store.onPhoneClock(item.dispatch && !item.session ? item.dispatch.hostId : item.hostId, item.updatedAt);
    item.online = store.isHostConnected(item.hostId);
    item.projectName = item.projectPath ? store.projectNameFor(item.hostId, item.projectPath) || item.projectName : w.noProject;
    item.request = needs.get(item.id);
    const thread = handOffs.get(item.id);
    item.handOff = thread?.waitingHandOff ?? thread?.latest;
    if (item.handOff || item.request) {
      item.bucket = OverviewBucket.waiting;
      if (item.kind === 'bot') item.canStop = false;
      item.canArchive = false;
      item.canResume = false;
      item.activity = item.request?.title || item.handOff?.title || item.activity;
    }
    if (item.bucket === OverviewBucket.idle) view.idle.push(item);
    else {
      view.active.push(item);
      projects.delete(JSON.stringify([item.hostId, item.projectPath]));
    }
  };
  const requests = store.botRequests.filter(r => !r.archivedAt && !r.supersededBy &&
    (isBotRequestWorking(r.status) || r.status === 'waiting_host'));
  const bySession = new Map<string, BotRequest>();
  const byId = new Map<string, BotRequest>();
  const shown = new Set<BotRequest>();
  for (const r of requests) {
    const worker = r.targetHostId || r.hostId;
    const key = JSON.stringify([worker, r.hostId, r.botId]);
    byId.set(key + r.id, r);
    if (r.sessionId) bySession.set(key + rawSessionIdOf(r.sessionId), r);
  }
  const addSession = (s: SessionSummary, node?: HomeNode): void => {
    if (s.archivedAt !== undefined || hidden.has(s.id) || s.prepared) return;
    const id = sessionKey(s.hostId, s.id);
    const children: SessionSummary[] = [];
    for (const child of node?.children ?? []) {
      if (child.session && child.session.archivedAt === undefined) children.push(child.session);
    }
    const unread = s.unread || s.attention === 'unread' || children.some(c => c.unread || c.attention === 'unread');
    let bucket = sessionBucket(s, node, unread);
    const bot = s.origin === 'bot_work' || s.origin === 'bot_main';
    const home = s.bot ? store.resolveBotHomeHost(s.hostId, s.bot) : '';
    const botHostId = home && store.hasPairedHost(home) ? home : undefined;
    const owner = s.bot && botHostId ? store.botById(botHostId, s.bot.botId) : undefined;
    const name = owner?.name || s.bot?.botName;
    const key = JSON.stringify([s.hostId, home, s.bot?.botId]);
    const dispatch = s.bot?.requestId ? byId.get(key + s.bot.requestId) : bySession.get(key + rawSessionIdOf(s.id));
    if (dispatch) {
      shown.add(dispatch);
      if (dispatch.status === 'waiting_user' || (home !== s.hostId &&
        (s.phase === 'needs_you' || s.pendingRequestCount > 0 || s.status === 'awaiting_permission'))) {
        bucket = OverviewBucket.waiting;
      } else if (bucket === OverviewBucket.idle) bucket = OverviewBucket.running;
    }
    if (bot && bucket === OverviewBucket.idle && !handOffs.has(id) && !needs.has(id)) return;
    const canStop = (bucket === OverviewBucket.waiting && !bot) ||
      (bucket === OverviewBucket.running && (!bot || isActiveBotWork(s)));
    append({
      id, hostId: s.hostId, hostName: s.hostName, online: false, kind: bot ? 'bot' : 'session',
      projectName: s.projectName, projectPath: s.scratch || node?.scratch ? '' : s.projectPath, bucket,
      title: s.title || s.agentName || w.session, activity: sessionActivity(s, bucket, w, language), unread, children,
      updatedAt: children.reduce((time, child) => Math.max(time, child.updatedAt), s.updatedAt),
      session: s, botName: name, botHostId, botId: s.bot?.botId, botCreatedAt: owner?.createdAt, dispatch, canStop,
      canArchive: !canStop && !dispatch && !isActiveBotWork(s) && s.origin !== 'bot_main' && (!bot || !!owner),
      canResume: !bot && bucket === OverviewBucket.stopped && (!!s.interrupted || (s.lastTurn?.reason ?? s.lastTurnReason) === 'cancelled'),
    });
  };
  const addTask = (task: TaskSummary, node?: HomeNode): void => {
    const id = overviewWaitingKey(task.hostId, 'task', task.id);
    if (task.archivedAt !== undefined || listed.has(id)) return;
    const progress = node ? followTaskState(node, following, name => name + ' · ' + w.waiting) : undefined;
    append({
      id, hostId: task.hostId, hostName: task.hostName,
      online: false, projectPath: node?.scratch ? '' : task.projectPath, projectName: task.projectName,
      title: task.title || task.workflowName || w.workflow, kind: 'workflow', bucket: taskBucket(task, node?.needsYou ?? false),
      activity: progress?.line || taskActivity(task, w), updatedAt: task.updatedAt, unread: task.unread, task, children: [],
      canStop: task.status === 'running', canArchive: task.status !== 'running', canResume: false,
    });
  };
  for (const node of nodes) {
    if (node.task) addTask(node.task, node);
    if (node.session && !parents.has(nodeKey(node))) addSession(node.session, node);
  }
  // Home can fold a workflow into the session it came from. It still belongs in Workflows.
  for (const task of tasks) addTask(task);
  for (const session of store.botSessions.concat(store.sessions)) {
    if (session.origin === 'bot_work' || (session.origin === 'bot_main' &&
      (session.phase === 'needs_you' || session.pendingRequestCount > 0))) addSession(session);
  }
  for (const r of requests) {
    if (shown.has(r)) continue;
    const worker = r.targetHostId || r.hostId;
    const botHostId = store.hasPairedHost(r.hostId) ? r.hostId : undefined;
    const owner = botHostId ? store.botById(botHostId, r.botId) : undefined;
    const name = owner?.name;
    append({
      id: 'dispatch:' + r.hostId + '/' + r.id, hostId: worker, hostName: '', online: false,
      projectPath: r.projectPath || '', projectName: r.projectName, title: r.title || name || r.projectName || w.bot,
      kind: 'bot', bucket: r.status === 'waiting_user' ? OverviewBucket.waiting : OverviewBucket.running,
      activity: wordedText(r.waitingTitleMessage, yuyuPermissionBody(r.waitingTitle ?? '', language === 'zh-CN'),
        language) || r.prompt || r.agentId,
      updatedAt: r.updatedAt, unread: false, children: [],
      dispatch: r, botHostId, botId: r.botId, botName: name, botCreatedAt: owner?.createdAt,
      canStop: false, canArchive: false, canResume: false,
    });
  }
  const failedRuns = new Map<string, InboxSenderThread>();
  for (const thread of threads) {
    if (thread.latest.kind === 'failed' && thread.latest.routineId) {
      failedRuns.set(overviewWaitingKey(thread.hostId, 'routine', thread.latest.routineId), thread);
    }
  }
  for (const r of store.routines) {
    const id = overviewWaitingKey(r.hostId, 'routine', r.id);
    const active = r.activeRun;
    const failed = failedRuns.get(id)?.latest;
    const isFailed = !!failed || r.unseen.failed > 0 || isRunFailed(r.lastRun?.status ?? '');
    const unread = r.unseen.ended > 0 || r.unseen.failed > 0 || !!failed?.unread;
    const running = active?.status === 'running' || active?.status === 'starting';
    const current = active?.sessionId ? store.findSession(r.hostId + '/' + rawSessionIdOf(active.sessionId)) : undefined;
    const waits = routineRowStatus(r).kind === 'waiting' || needs.has(id) || handOffs.has(id) ||
      current?.phase === 'needs_you' || (current?.pendingRequestCount ?? 0) > 0;
    if (!waits && !running && !isFailed && !unread) continue;
    append({
      id, hostId: r.hostId, hostName: '', online: false, projectPath: r.projectPath ?? '', projectName: '',
      kind: 'routine', bucket: waits ? OverviewBucket.waiting : running ? OverviewBucket.running :
        isFailed ? OverviewBucket.stopped : OverviewBucket.doneUnread,
      title: r.name || w.routine, activity: waits ? w.waiting : running ? r.prompt :
        failed?.title || r.lastRun?.error?.message || r.lastRun?.output || (isFailed ? w.failed : w.finished),
      updatedAt: Math.max(active?.startedAt ?? 0, r.lastRun?.endedAt ?? 0, failed?.createdAt ?? 0, r.updatedAt),
      unread, routine: r, children: [], canStop: running, canArchive: false, canResume: false,
    });
  }
  handOffs.forEach((thread: InboxSenderThread, id: string): void => {
    const msg = thread.waitingHandOff ?? thread.latest;
    const sender = thread.sender.kind;
    append({
      id, hostId: thread.hostId, hostName: '', online: false, projectPath: msg.projectPath ?? '', projectName: '',
      kind: sender === 'task' ? 'workflow' : sender, bucket: OverviewBucket.waiting,
      title: msg.taskTitle || msg.agentName || msg.title, activity: msg.title, updatedAt: msg.updatedAt,
      unread: thread.hasUnread, children: [], canStop: false, canArchive: false, canResume: false,
    });
  });
  view.groups = groups(view.active, kind);
  view.idle.sort((a, b) => b.updatedAt - a.updatedAt);
  view.quietProjects = projects.size;
  return view;
}

export function overviewTarget(view: OverviewProjection, host: string, destination: string): OverviewWorkItem | undefined {
  const matches = view.active.concat(view.idle).filter(item => {
    if (host && item.hostId !== host) return false;
    const raw = item.task?.id || item.routine?.id || (item.session ? rawSessionIdOf(item.session.id) : '');
    const type = item.task ? 'task' : item.routine ? 'routine' : 'session';
    return item.id === destination || (!!raw && (raw === destination || type + ':' + raw === destination));
  });
  return matches.length === 1 ? matches[0] : undefined;
}
