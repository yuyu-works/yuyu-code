import { activeProjectOwnerByPath, buildHomeProjectRowModel, homeBotOrderId, orderBotsWithPersonalFirst, orderedBySequence, projectGroupPath, stepSessionKey, taskStepSessions } from '@yuyu/kit';
import type { BotChatOrder, BotHomeHostSnapshot, BotView, HomeNode, HomeProjectRowModel, HostSummary, NoProject, Project, SessionSummary, TaskSummary } from '@yuyu/kit';
import { openRequestHeadline } from '../../components/RequestCopy';
import type { AppLanguage } from '../../theme/Strings';
import { accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { withSessionChanges } from '../../state/SessionUpdates';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import { asksToStart } from '../YuyuWorkflowSuggestion';
import { homeOnline } from './YuyuHomeModel';
import type { HomeInput, HomeReading, HomeWorkVisibility } from './YuyuHomeModel';
import { workNode } from './YuyuListActions';
import { projectWork } from './YuyuProjectListModel';
import type { ListSource } from './YuyuProjectListModel';

export function emptyHome(): HomeInput {
  return { hosts: [], readings: [], sessions: [], projectsByHost: {}, bots: [] };
}

function reading(store: AppStore, host: HostSummary): HomeReading {
  const id = host.id;
  const missing: string[] = [];
  const reads = store.homeListReads;
  const lists = ['projects', 'tasks', 'bots'].map(list => reads[id + '/' + list]);
  const failed = store.failedListHosts.includes(id) || lists.includes('failed');
  const ready = store.demoOnly || (store.sessionCardListReady(id) && !lists.includes('reading'));
  if (reads[id + '/bots'] === 'unsupported') missing.push('bots.list', 'bots.create', 'bots.dismissIdle');
  if (reads[id + '/tasks'] === 'unsupported') missing.push('tasks.list', 'tasks.update', 'tasks.delete');
  if (reads[id + '/routines'] === 'unsupported') missing.push('routines.list');
  if (reads[id + '/projects'] === 'unsupported' || (store.projectsLoadedHosts[id] && !store.hostProjectsByHost[id])) {
    missing.push('projects.update', 'projects.pin', 'projects.archive', 'projects.move', 'projects.setPinnedOrder', 'projects.setSessionSort', 'projects.worktreeSettings',
      'projects.remove', 'sessions.import');
  }
  if (store.botOrderByHost[id] === null) missing.push('bots.setOrder');
  if (host.terminalAllowed !== true) missing.push('terminals.list');
  if (!store.hostSupportsPersonalAgent(id)) missing.push('bots.setPersonal');
  return {
    hostId: id, phase: failed ? 'failed' : ready ? 'ready' : 'reading',
    offlineSince: store.hostOfflineSince[id], updateRequired: host.connectionReason === 'update_host',
    directOnlyUnreachable: store.isDirectOnlyUnreachableHost(id),
    missing, personalBotId: store.personalBotIdForHost(id) ?? undefined,
    mutedSessions: store.mutedSessionsByHost[id]?.map(raw => id + '/' + raw),
    noForkAgents: (store.hostAgentsByHost[id] ?? []).filter(a => a.forkSession === false).map(a => a.id),
  };
}

export function listSource(input: HomeInput, id: string): ListSource {
  const host = input.hosts.find(h => h.id === id);
  const read = input.readings.find(r => r.hostId === id);
  return {
    hostId: id, hostName: host?.name ?? '', missing: read?.missing,
    phase: !host || !read || read.updateRequired ? 'failed' : !homeOnline(host) ? 'offline' : read.phase,
  };
}

// Workflow steps can be opened before their individual summaries arrive.
export function listSessionExists(store: AppStore, id: string, session: string): boolean {
  const slash = session.indexOf('/');
  if (slash <= 0 || slash + 1 >= session.length) return false;
  const sessionHost = session.slice(0, slash);
  if (!store.hostById(id) || !store.hostById(sessionHost)) return false;
  if (sessionHost === id) {
    const live = store.findSession(session);
    if (live) return live.hostId === id;
    const raw = session.slice(slash + 1);
    return store.tasks.some(t => t.hostId === id && t.archivedAt === undefined &&
      t.steps.some(step => step.sessionId === raw || step.sessionId === session));
  }
  if (store.tasks.some(t => t.hostId === id && t.archivedAt === undefined &&
    t.steps.some(step => step.sessionId === session))) return true;
  const stepSessions = new Set<string>();
  for (const t of store.tasks) {
    if (t.hostId !== id || t.archivedAt !== undefined) continue;
    for (const step of t.steps) {
      for (const sid of taskStepSessions(step)) {
        if (sid.startsWith(sessionHost + '/')) stepSessions.add(sid);
      }
    }
  }
  if (stepSessions.size === 0) return false;
  const seen = new Set<string>();
  let current = store.findSession(session);
  while (current !== undefined && current.hostId === sessionHost && !seen.has(current.id)) {
    seen.add(current.id);
    if (stepSessions.has(current.id)) return true;
    const parent = current.parentId;
    if (!parent) break;
    const fullParent = stepSessionKey(sessionHost, parent);
    if (stepSessions.has(fullParent)) return true;
    current = store.findSession(fullParent);
  }
  return false;
}

// Resolve against the real records even when the old list hides an otherwise
// empty project, or moves all of its nodes to a separate pin section.
export function cardProject(store: AppStore, home: HomeInput, id: string, path: string | null,
  nodes: HomeNode[]): HomeProjectRowModel | undefined {
  const host = store.hostById(id);
  const projects = store.hostProjectsByHost[id] ?? [];
  const project = projects.find(p => p.path === path && p.archivedAt === undefined);
  if (!host || (path && !project)) return undefined;
  const owners = activeProjectOwnerByPath(projects);
  const own = nodes.filter(n => n.hostId === id && projectGroupPath(owners, n.projectPath, n.scratch) === path);
  if (path) {
    const ids = new Set<string>(own.map(n => n.id));
    for (const s of projectWork(home, id, path)) {
      if (!ids.has(s.id)) own.push(workNode(s));
    }
  }
  return buildHomeProjectRowModel(host, project, own, store.noProjectByHost[id]);
}

export function openListMember(store: AppStore, coordinator: string, member: SwarmSidebarMember,
  open: (id: string, session: string) => void): void {
  const owner = store.findSession(coordinator);
  if (!owner) return;
  if (member.sessionId && member.sessionId.includes('/')) {
    if (member.sessionId.startsWith(owner.hostId + '/')) open(owner.hostId, member.sessionId);
    return;
  }
  store.setSwarmFocus(coordinator, member.name);
  open(owner.hostId, coordinator);
}

export function retryHome(store: AppStore, id: string): void {
  const host = store.hostById(id);
  if (!host || host.connectionReason === 'update_host') return;
  if (!store.isHostConnected(id)) {
    void store.reconnect(id);
    return;
  }
  store.retryCardList(id);
  if (store.homeListReads[id + '/tasks'] === 'failed') void store.refreshTasks(id);
  void store.refreshHostProjects(id);
  void store.refreshBots(id);
}

// The worker and the Bot can be on different computers. A path and a bare Bot id
// never resolve an ambiguous callback to the first computer in the list.
export function workOwner(input: HomeInput, worker: string, botId: string, path: string,
  explicit?: string): string | undefined {
  const owners = new Set<string>();
  for (const s of input.botSessions ?? []) {
    if (s.hostId !== worker || s.projectPath !== path || s.scratch || s.archivedAt !== undefined ||
      s.origin !== 'bot_work' || s.bot?.botId !== botId || input.dustHiddenSessionIds?.includes(s.id)) continue;
    const id = s.bot.homeHostId || worker;
    if (input.visibilityBySession?.[s.id] === 'project' || s.phase === 'running' ||
      s.phase === 'needs_you' || s.pendingRequestCount > 0) owners.add(id);
  }
  // The local batch omits the owner. Never redirect an explicit owner to a different Bot.
  const owner = explicit || (owners.has(worker) ? worker : owners.size === 1 ? Array.from(owners)[0] : '');
  return owners.has(owner) && input.bots.some(b => b.hostId === owner && b.id === botId) ? owner : undefined;
}

// The card view reads the regular project rows. Keep pinned containers in the
// corresponding lane instead of letting the snapshot move them outside that lane.
function cardContainers(store: AppStore, input: HomeInput): void {
  const flat = input.layout === 'flat';
  const projects: Record<string, Project[]> = {};
  const scratch: Record<string, NoProject> = {};
  const first: string[] = [];
  const pinned: Record<string, Project> = {};
  for (const host of input.hosts) {
    const id = host.id;
    const none = store.noProjectByHost[id];
    if (none) {
      scratch[id] = none.pinnedAt === undefined ? none :
        withSessionChanges(none, { pinScope: undefined, pinnedAt: flat ? undefined : none.pinnedAt });
      if (flat && none.pinnedAt !== undefined) first.push(id + '/:none');
    }
    projects[id] = (store.hostProjectsByHost[id] ?? []).map((project: Project): Project => {
      if (project.pinnedAt === undefined) return project;
      if (flat) {
        const key = id + '/' + project.path;
        first.push(key);
        pinned[key] = project;
      }
      return withSessionChanges(project, { pinScope: undefined, pinnedAt: flat ? undefined : project.pinnedAt });
    });
  }
  input.projectsByHost = projects;
  if (flat) input.flatPinnedProjects = pinned;
  input.noProjectByHost = scratch;
  if (first.length > 0) {
    const saved = store.homeFlatProjectOrder;
    const pins = orderedBySequence(first, saved, (key: string): string => key);
    const pinnedIds = new Set<string>(pins);
    input.flatOrder = pins.concat(saved.filter(key => !pinnedIds.has(key)));
  }
}

export function homeBots(store: AppStore, hostId: string = ''): BotView[] {
  const bots = store.botsInHomeOrder().filter(bot => !hostId || bot.hostId === hostId);
  const first: BotView[] = [];
  const rest: BotView[] = [];
  for (const bot of bots) {
    if (store.botPinOf(bot.hostId, bot.id)) first.push(bot);
    else rest.push(bot);
  }
  return orderBotsWithPersonalFirst(first.concat(rest), store.personalBotIdMap(), store.personalAgentSupportedHostSet());
}

// Cache by the same immutable list references as HomeSessionsTab. In particular,
// a streaming thread, a toast or a timer tick does not rebuild the session tree.
export class HomeSource {
  private previous: Object[] = [];
  private value: HomeInput = emptyHome();

  read(store: AppStore, selected: string = '', language: AppLanguage = 'en', cards: boolean = false,
    botChatOrders?: Record<string, BotChatOrder>): HomeInput {
    const refs: Object[] = [
      accountScopeKey(), accountSession.sessionGeneration, accountSession.state.status, accountSession.state.error === 'storage',
      store.workflowOwner(),
      store.demoOnly, store.sessionCardHostsReady, selected, language, cards,
      store.hosts, store.hostsUnread, store.unreadableHostIds, store.hostOfflineSince, store.hostUpdatesRevision, store.failedListHosts,
      store.sessionListReads, store.homeListReads, store.projectsLoadedHosts, store.hostProjectsByHost, store.noProjectByHost,
      store.hostAgentsByHost, store.sessions, store.subSessions, store.archivedSessions, store.tasks, store.taskSessions,
      store.botPinsByHost, store.localBotPinnedKeys, store.bots, store.botChannels, store.botSessions, store.homeBotOrder, store.botOrderByHost,
      store.remoteAccessStatusByHost, store.botRequests,
      store.botOrderUnsentHosts, store.personalBotIdByHost, store.personalAgentSupportedByHost,
      store.swarmRevision, store.pendingAsksBySession, store.mutedSessionsByHost, store.dustHiddenSessionIds, store.dustHiddenTaskIds,
      store.homeProjectLayout, store.homeProjectStyle, store.homeProjectSort, store.homeFlatProjectOrder,
      store.homeShowEmptyProjects, store.homeShowBots ?? 'auto',
      botChatOrders ?? '',
    ];
    if (refs.every((value: Object, i: number) => value === this.previous[i])) return this.value;
    const hosts = selected ? store.hosts.filter(h => h.id === selected) : store.hosts;
    // Keep all computers available for work dispatched across hosts. Feed the
    // cards the same order as their menus, including pins and personal agents.
    const bots = cards ? homeBots(store) : store.bots;
    const shown = new Set<string>();
    for (const bot of bots) {
      if (bot.showWorkInProjects === true) shown.add(bot.hostId + '/' + bot.id);
    }
    const owners = new Map<string, Map<string, string>>();
    for (const h of store.hosts) owners.set(h.id, activeProjectOwnerByPath(store.hostProjectsByHost[h.id] ?? []));
    // The drawing models use exact paths. Only the view copies use the owning project's
    // path. All actions resolve the original record by its full id.
    const grouped = (s: SessionSummary): SessionSummary => {
      const path = projectGroupPath(owners.get(s.hostId), s.projectPath, s.scratch);
      return !path || path === s.projectPath ? s : withSessionChanges(s, { projectPath: path });
    };
    const tasks = store.tasks.map((task: TaskSummary): TaskSummary => {
      const path = projectGroupPath(owners.get(task.hostId), task.projectPath);
      return !path || path === task.projectPath ? task : withSessionChanges(task, { projectPath: path });
    });
    const swarm: Record<string, SwarmSidebarMember[]> = {};
    for (const s of store.sessions) {
      const members = store.swarmSidebarMembersFor(s.id);
      if (members.length) swarm[s.id] = members;
    }
    const details: Record<string, string> = {};
    const workflowAsks: string[] = [];
    for (const id of Object.keys(store.pendingAsksBySession)) {
      const requests = store.pendingAsksBySession[id].requests;
      const request = requests[0];
      if (!request) continue;
      if (asksToStart(requests)) workflowAsks.push(id);
      const session = store.findSession(id);
      if (session) details[id] = openRequestHeadline(request, session.projectPath, session.hostName, language);
    }
    const visibility: Record<string, HomeWorkVisibility> = {};
    // Only the view copy carries the resolved host. Keep the device id in the store
    // so a later pairing or request can change the owner of the same work.
    let snapshots: BotHomeHostSnapshot[] | undefined = undefined;
    const botSessions = store.botSessions.map((session: SessionSummary): SessionSummary => {
      const s = grouped(session);
      if (s.origin !== 'bot_work' || !s.bot) return s;
      if (s.bot.homeHostId && !snapshots) snapshots = store.botHomeHostSnapshots();
      const owner = store.resolveBotHomeHost(s.hostId, s.bot, snapshots);
      visibility[s.id] = s.bot.visibility ?? (shown.has(owner + '/' + s.bot.botId) ? 'project' : 'bot_private');
      if (owner === (s.bot.homeHostId || s.hostId)) return s;
      return withSessionChanges(s, { bot: withSessionChanges(s.bot, { homeHostId: owner }) });
    });
    this.value = {
      hosts, hostsUnread: store.hostsUnread || store.unreadableHostIds.length > 0,
      isPhone: store.isPhoneDevice(),
      readings: hosts.map(h => reading(store, h)), sessions: store.sessions.map(grouped),
      subSessions: store.subSessions.map(grouped), archivedSessions: store.archivedSessions.map(grouped), tasks, taskSessions: store.taskSessions,
      workflowAsks,
      projectsByHost: store.hostProjectsByHost, noProjectByHost: store.noProjectByHost,
      bots, homeBotOrder: cards ? bots.map(b => homeBotOrderId(b.hostId, b.id)).join('\n') : store.homeBotOrder,
      keptBotOrders: cards ? undefined : store.keptBotOrders(),
      botChatOrders,
      pinnedBotKeys: bots.filter(b => !!store.botPinOf(b.hostId, b.id)).map(b => homeBotOrderId(b.hostId, b.id)),
      detailBySession: details,
      botSessions, channels: store.botChannels,
      visibilityBySession: visibility, swarmBySession: swarm,
      dustHiddenSessionIds: store.dustHiddenSessionIds, dustHiddenTaskIds: store.dustHiddenTaskIds,
      layout: store.homeProjectLayout, style: store.homeProjectStyle, sort: store.homeProjectSort,
      flatOrder: store.homeFlatProjectOrder, showEmpty: store.homeShowEmptyProjects, showBots: store.homeShowBots !== false,
    };
    if (cards) cardContainers(store, this.value);
    this.previous = refs;
    return this.value;
  }
}
