import {
  canPinSessionSummary, allBotChats, botWorkGroupKey, openChatCount, orderBotChats, hasOpenTurn, isBotDefaultChat, isBotChatDefaultCandidate, resumeCommandOf, buildHomeGroups, buildHomeProjectsSnapshot, homeHostFoldKey, homeNodeTitle,
  homeNodeParentId, homeNodeUnseen, homeProjectFoldKey, homeTreeProjectMeta, isSubSessionWaiting, orderBotsWithPersonalFirst, orderHomeBots,
  activeProjectOwnerByPath, orderProjectTreeNodes, projectGroupPath, resolveHomeTreeOpenStates, stepSessionKey, stripHostPrefix, WorkflowPairs, WorkflowSources, yuyuActivityTitle,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotChannelView, BotChat, BotChatOrder, BotView, HomeChild, HomeNode, HomeTreeProjectMeta, HomeProjectLayout, HomeProjectRowModel, HomeProjectSort,
  HomeProjectStyle, HostSummary, NoProject, PlanProgress, Project, SessionSort, SessionSummary, TaskStepSummary, TaskSummary,
} from '../../../../../../yuyu_kit/src/main/ets/index';

import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import { homeListPlan } from './YuyuHomeListPlan';
import type { HomeListItem, HomeListStack } from './YuyuHomeListPlan';
import { workflowRecords } from '../YuyuWorkflowRecord';
import type { RecordedWorkflow } from '../YuyuWorkflowRecord';

export type HomeState = 'reading' | 'failed' | 'offline' | 'empty' | 'ready';

export interface HomeReading {
  hostId: string;
  phase: 'reading' | 'failed' | 'ready';
  missing?: string[];
  offlineSince?: number;
  updateRequired?: boolean;
  directOnlyUnreachable?: boolean;
  personalBotId?: string;
  mutedSessions?: string[];
  noForkAgents?: string[];
}

export type HomeWorkVisibility = 'project' | 'bot_private';

// A missing policy is private. A matching folder by itself never grants project visibility.
export function isProjectListed(session: SessionSummary, visibility?: HomeWorkVisibility,
  showWorkInProjects: boolean = false): boolean {
  if (session.origin === 'user' || session.origin === undefined) return true;
  if (session.origin !== 'bot_work' || session.scratch || !session.bot) return false;
  return visibility === undefined ? showWorkInProjects : visibility === 'project';
}

export class HomeInputBox {
  current: HomeInput;

  constructor(input?: HomeInput) {
    this.current = input ?? { hosts: [], readings: [], sessions: [], projectsByHost: {}, bots: [] };
  }
}

export interface HomeInput {
  hosts: HostSummary[];
  hostsUnread?: boolean;
  isPhone?: boolean;
  readings: HomeReading[];
  sessions: SessionSummary[];
  subSessions?: SessionSummary[];
  /** Conversations in the archive, which may have started workflows that still run. */
  archivedSessions?: SessionSummary[];
  /** Conversations that wait for nothing but whether a workflow they suggest should start. */
  workflowAsks?: string[];
  tasks?: TaskSummary[];
  taskSessions?: SessionSummary[];
  projectsByHost: Record<string, Project[]>;
  noProjectByHost?: Record<string, NoProject>;
  // AppStore.bots has already passed through BotChatsOrder at the transport boundary.
  bots: BotView[];
  homeBotOrder?: string;
  keptBotOrders?: Map<string, string[]>;
  botChatOrders?: Record<string, BotChatOrder>;
  pinnedBotKeys?: string[];
  botSessions?: SessionSummary[];
  // Localized request labels or current activity, keyed by the full session ID.
  detailBySession?: Record<string, string>;
  visibilityBySession?: Record<string, HomeWorkVisibility>;
  shownBotIds?: string[];
  channels?: BotChannelView[];
  swarmBySession?: Record<string, SwarmSidebarMember[]>;
  dustHiddenSessionIds?: string[];
  dustHiddenTaskIds?: string[];
  layout?: HomeProjectLayout;
  style?: HomeProjectStyle;
  sort?: HomeProjectSort;
  flatOrder?: string[];
  flatPinnedProjects?: Record<string, Project>;
  showEmpty?: boolean;
  showBots?: boolean;
}

export interface HomeLine {
  key: string;
  /** Cross-platform id used in sessionOrder (bare session id, task id, or bot-work:botId:path). */
  orderId?: string;
  hostId: string;
  title: string;
  agentId: string;
  updatedAt: number;
  createdAt?: number;
  session?: SessionSummary;
  node?: HomeNode;
  chat?: BotChat;
  bot?: BotView;
  channel?: BotChannelView;
  members?: SwarmSidebarMember[];
  dispatchedBy?: BotView;
  ownerPending?: boolean;
  pinnedProjectName?: string;
  batch?: number;
  batchItems?: HomeLine[];
  waiting: number;
  running: number;
  fresh: boolean;
  failed: boolean;
}

export interface HomeBlock {
  /** The project's workflows that were stopped or gave their result back, the last first. */
  record?: RecordedWorkflow[];
  key: string;
  kind: 'project' | 'bot' | 'pinned';
  host: HostSummary;
  reading?: HomeReading;
  project?: HomeProjectRowModel;
  bot?: BotView;
  lines: HomeLine[];
  total: number;
  unplaced?: HomeLine[];
  sentTotal?: number;
  sessionSort?: SessionSort;
  sessionOrder?: string[];
  manualOrder?: boolean;
  pinnedBot?: boolean;
  running: number;
  waiting: number;
  open: boolean;
  drilldown: boolean;
}

export type HomeSectionKind = 'host' | 'bots' | 'projects' | 'pinned' | 'notice';

export interface HomeSection {
  key: string;
  kind: HomeSectionKind;
  host?: HostSummary;
  reading?: HomeReading;
  state: HomeState;
  blocks: HomeBlock[];
  running: number;
  waiting: number;
  hidden: number;
}

export interface HomeView {
  sections: HomeSection[];
  empty: boolean;
  pair: boolean;
  failedPairing: boolean;
}

export function homeProgress(plan?: PlanProgress): string {
  if (!plan || plan.total <= 0 || plan.done >= plan.total) return '';
  const step = (plan.current?.index ?? plan.total - 1) + 1;
  return Math.min(plan.total, Math.max(1, step)) + '/' + plan.total;
}

// Only skip a single path and an unquoted separator. Never search through a
// different shell command for a later separator.
function afterDirectoryChange(text: string, start: number): number {
  if (!text.startsWith('cd', start) || !/[ \t]/.test(text.charAt(start + 2))) return start;
  let i = start + 3;
  while (/[ \t]/.test(text.charAt(i))) i++;
  if (text.startsWith('--', i) && /[ \t]/.test(text.charAt(i + 2))) {
    i += 3;
    while (/[ \t]/.test(text.charAt(i))) i++;
  }
  const path = i;
  let quote = '';
  for (; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '\\' && quote !== "'") i++;
    else if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (/[\s;&|()<>`]/.test(ch)) break;
  }
  if (i === path || quote) return start;
  while (/[ \t]/.test(text.charAt(i))) i++;
  if (text.startsWith('&&', i)) i += 2;
  else if (text.charAt(i) === ';') i++;
  else return start;
  while (/\s/.test(text.charAt(i))) i++;
  return i < text.length ? i : start;
}

export function homeCommandPreview(raw: string): string {
  const text = raw.trim();
  let start = 0;
  let next = afterDirectoryChange(text, start);
  while (next > start) {
    start = next;
    next = afterDirectoryChange(text, start);
  }
  return text.slice(start).replace(/\s+/g, ' ');
}

export interface HomeRun {
  text: string;
  preview: string;
  progress: string;
}

export function homeRun(session: SessionSummary | undefined, fallback: string, language: string): HomeRun {
  const text = yuyuActivityTitle(session?.activity, language === 'zh-CN') || session?.plan?.current?.text || fallback;
  return { text, preview: homeCommandPreview(text), progress: homeProgress(session?.plan) };
}

export function homeOnline(host: HostSummary): boolean {
  return host.connection !== 'offline' && (host.signal === undefined || host.signal === 'connected');
}

/** Out of reach, rather than being connected to. */
export function homeAway(host: HostSummary): boolean {
  return !homeOnline(host) && host.signal !== 'connecting' && host.signal !== 'reconnecting';
}

export function homeCan(host: HostSummary, reading: HomeReading | undefined, method: string): boolean {
  return host.connectionReason !== 'update_host' && homeOnline(host) && reading?.phase === 'ready' && !reading.updateRequired &&
    !(reading.missing ?? []).includes(method);
}

function priority(line: HomeLine): number {
  return line.waiting > 0 ? 0 : line.running > 0 ? 1 : line.fresh ? 2 : 3;
}

/** The rows with each running workflow right below the conversation it came from. */
export function workflowPairs<T extends HomeLine>(lines: T[]): WorkflowPairs<T> {
  return new WorkflowPairs<T>(lines, (line: T): TaskSummary | undefined => line.node?.task,
    (line: T): string | undefined => line.session?.id);
}

/** How pressing a row is. A conversation is as pressing as the workflows below it. */
function pressing(line: HomeLine, pairs: WorkflowPairs<HomeLine>): number {
  return Math.min(priority(line), ...pairs.runs(line).map(priority));
}

function byActivity(a: HomeLine, b: HomeLine): number {
  return priority(a) - priority(b);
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

export function attachListChildren(rows: HomeLine[], home: HomeInput): void {
  const parents = new Map<string, HomeLine>();
  for (const row of rows) {
    if (!row.session || row.node || row.chat?.archived) continue;
    parents.set(row.session.id, row);
  }
  if (!parents.size) return;
  const hidden = new Set<string>(home.dustHiddenSessionIds ?? []);
  const sessions = home.sessions.concat(home.subSessions ?? []).filter(s =>
    !!s.parentId && !hidden.has(s.id) && s.archivedAt === undefined);
  if (!sessions.length && !home.swarmBySession) return;
  parents.forEach((row: HomeLine): void => {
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

function sessionLine(node: HomeNode, input: HomeInput): HomeLine {
  const s = node.session;
  const waiting = node.needsYou ? Math.max(1, node.requests) : 0;
  return {
    members: s ? input.swarmBySession?.[s.id] : undefined,
    key: node.id, orderId: homeNodeParentId(node), hostId: node.hostId, node, session: s, title: homeNodeTitle(node),
    agentId: s?.agentId ?? node.task?.agents[0] ?? '', updatedAt: node.updatedAt, createdAt: node.createdAt,
    waiting, running: !waiting && node.running ? 1 : 0,
    fresh: homeNodeUnseen(node), failed: node.failed,
  };
}

// A single session can have several requests. A batch already counts sessions.
function waitingSessions(line: HomeLine): number {
  return line.batch ? line.waiting : line.waiting > 0 ? 1 : 0;
}

function runningSessions(line: HomeLine): number {
  return line.node?.stale ? 0 : line.running;
}

function summarize(block: HomeBlock): HomeBlock {
  for (const line of block.lines.concat(block.unplaced ?? [])) {
    block.running += runningSessions(line);
    block.waiting += waitingSessions(line);
  }
  return block;
}

interface BotOrderedEntry {
  id: string;
  createdAt: number;
  line: HomeLine;
}

function botBlock(host: HostSummary, reading: HomeReading | undefined, bot: BotView,
  sessions: Map<string, SessionSummary>, channels: BotChannelView[], unplaced: HomeLine[],
  savedOrder?: BotChatOrder, pinnedBot: boolean = false): HomeBlock {
  const chats = allBotChats(bot).filter((chat: BotChat): boolean => !chat.archived);
  const lines = chats.map((chat: BotChat): HomeLine => {
    const id = chat.sessionId ?? '';
    const session = id ? sessions.get(id.startsWith(host.id + '/') ? id : host.id + '/' + id) : undefined;
    const waiting = Math.max(session?.pendingRequestCount ?? 0, session?.phase === 'needs_you' ? 1 : 0);
    const channel = chat.channel ? channels.find((c: BotChannelView): boolean =>
      c.hostId === host.id && c.channelKey === chat.channel?.channelKey) : undefined;
    return {
      key: chat.id, orderId: chat.id, hostId: host.id, bot, chat, channel, session,
      title: chat.title || session?.title || '',
      agentId: session?.agentId || bot.agentId, updatedAt: session?.updatedAt ?? chat.updatedAt,
      createdAt: chat.createdAt,
      waiting, running: !waiting && session?.phase === 'running' ? 1 : 0, fresh: session?.unread ?? false,
      failed: session?.phase === 'error',
    };
  });
  let ordered: HomeLine[];
  if (savedOrder !== undefined) {
    // Manual Bot chat order: keep main first and follow saved order without activity grouping.
    const mainId = lines.length > 0 ? lines[0].key : null;
    const entries: BotOrderedEntry[] = lines.map((line: HomeLine): BotOrderedEntry => ({
      id: line.key,
      createdAt: line.chat?.createdAt ?? line.updatedAt,
      line,
    }));
    ordered = orderBotChats(entries, mainId, savedOrder, (entry: BotOrderedEntry): number => entry.line.updatedAt)
      .map((entry: BotOrderedEntry): HomeLine => entry.line);
  } else {
    // allBotChats puts the current default first, even if the original main chat was archived.
    ordered = lines.slice(0, 1).concat(lines.slice(1).sort((a: HomeLine, b: HomeLine): number =>
      byActivity(a, b) || b.updatedAt - a.updatedAt));
  }
  return summarize({ key: 'bot:' + host.id + '/' + bot.id, kind: 'bot', host, reading, bot,
    lines: ordered, total: openChatCount(bot), unplaced, manualOrder: savedOrder !== undefined, pinnedBot,
    waiting: 0, running: 0, open: true, drilldown: false });
}

function section(key: string, kind: HomeSectionKind, blocks: HomeBlock[], hidden: number = 0,
  host?: HostSummary, reading?: HomeReading): HomeSection {
  let state: HomeState = blocks.length > 0 ? 'ready' : 'empty';
  if (host) {
    if (!homeOnline(host)) state = 'offline';
    else if (reading?.phase !== 'ready') state = reading?.phase === 'failed' ? 'failed' : 'reading';
  }
  let waiting = 0;
  let running = 0;
  for (const block of blocks) {
    running += block.running;
    waiting += block.waiting;
  }
  return { key, kind, host, reading, state, blocks, hidden, running, waiting };
}

export type HomeTab = 'chats' | 'sent' | 'archived';

export interface HomeMore {
  kind: 'project' | 'chats';
  total: number;
  more: number;
  all: boolean;
  canShorten: boolean;
  shortened: boolean;
  running: number;
  waiting: number;
  fresh: number;
}

export interface HomeSentRow {
  total: number;
  running: number;
  waiting: number;
  fresh: number;
}

export function homeMore(block: HomeBlock, choice: HomeSelection): HomeMore | undefined {
  if (block.kind === 'pinned' || block.drilldown ||
    choice.mode === 'closed' || choice.mode === 'closedShort') return undefined;
  if (choice.more <= 0 && !choice.all && !choice.canShorten) return undefined;
  return {
    kind: block.bot ? 'chats' : 'project',
    total: block.total,
    more: choice.more,
    all: choice.all,
    canShorten: choice.canShorten,
    shortened: choice.mode === 'short',
    running: choice.stack?.running ?? 0,
    waiting: choice.stack?.waiting ?? 0,
    fresh: choice.stack?.fresh ?? 0,
  };
}

export function homeSentRow(block: HomeBlock, choice: HomeSelection): HomeSentRow | undefined {
  const unplaced = block.unplaced ?? [];
  if (block.kind !== 'bot' || !unplaced.length ||
    choice.mode === 'closed' || choice.mode === 'closedShort') return undefined;
  let running = 0;
  let waiting = 0;
  let fresh = 0;
  for (const line of unplaced) {
    running += line.running;
    if (line.waiting) waiting += waitingSessions(line);
    else if (!line.running && line.fresh) fresh++;
  }
  return { total: block.sentTotal ?? unplaced.length, running, waiting, fresh };
}

function workLine(s: SessionSummary): HomeLine {
  const waiting = Math.max(s.pendingRequestCount, s.phase === 'needs_you' ? 1 : 0);
  return { key: s.id, orderId: stripHostPrefix(s.hostId, s.id), hostId: s.hostId, session: s, title: s.title,
    agentId: s.agentId, updatedAt: s.updatedAt, createdAt: s.createdAt ?? s.updatedAt,
    waiting, running: !waiting && s.phase === 'running' ? 1 : 0, fresh: s.unread, failed: s.phase === 'error' };
}

// The dispatch list includes project work too, even though only work outside
// projects makes Home show a separate tail when all chats fit.
export function dispatchedByBot(sessions: SessionSummary[], hidden: Set<string>): Map<string, SessionSummary[]> {
  const unique = new Map<string, SessionSummary>();
  for (const s of sessions) {
    if (s.origin === 'bot_work' && s.bot && s.archivedAt === undefined && !hidden.has(s.id)) unique.set(s.id, s);
  }
  const byBot = new Map<string, SessionSummary[]>();
  unique.forEach((s: SessionSummary): void => {
    if (!s.bot) return;
    const key = (s.bot.homeHostId || s.hostId) + '/' + s.bot.botId;
    const list = byBot.get(key) ?? [];
    list.push(s);
    byBot.set(key, list);
  });
  return byBot;
}

interface HomeWork {
  sent: Map<string, SessionSummary[]>;
  placed: Map<string, HomeLine[]>;
  unplaced: Map<string, HomeLine[]>;
  batchedChildren: Set<string>;
}

function homeWork(input: HomeInput, hidden: Set<string>): HomeWork {
  const work: HomeWork = {
    sent: dispatchedByBot(input.botSessions ?? [], hidden),
    placed: new Map<string, HomeLine[]>(), unplaced: new Map<string, HomeLine[]>(), batchedChildren: new Set<string>(),
  };
  const batches = new Map<string, HomeLine[]>();
  const bots = new Map<string, BotView>();
  const paths = new Set<string>();
  const shown = new Set<string>(input.shownBotIds ?? []);
  const owners = new Map<string, string>();
  for (const bot of input.bots) {
    const key = bot.hostId + '/' + bot.id;
    bots.set(key, bot);
    owners.set(bot.id, owners.has(bot.id) ? '' : key);
  }
  for (const host of input.hosts) {
    for (const project of input.projectsByHost[host.id] ?? []) {
      if (project.archivedAt === undefined) paths.add(homeProjectFoldKey(host.id, project.path));
    }
  }
  work.sent.forEach((sessions: SessionSummary[], key: string): void => {
    for (const s of sessions) {
      if (!s.bot) continue;
      const line = workLine(s);
      line.dispatchedBy = bots.get(key);
      line.ownerPending = !line.dispatchedBy;
      const projectKey = homeProjectFoldKey(s.hostId, s.projectPath);
      const listed = isProjectListed(s, input.visibilityBySession?.[s.id],
        shown.has(key) || (owners.get(s.bot.botId) === key && shown.has(s.bot.botId)));
      if (!listed || !paths.has(projectKey)) {
        const loose = work.unplaced.get(key) ?? [];
        loose.push(line);
        work.unplaced.set(key, loose);
      } else {
        const batchKey = JSON.stringify([projectKey, key]);
        const lines = batches.get(batchKey) ?? [];
        lines.push(line);
        batches.set(batchKey, lines);
      }
    }
  });
  // Resolve all batches in one tree while each session still has its own row.
  const members: HomeLine[] = [];
  batches.forEach((lines: HomeLine[]): void => {
    if (lines.length > 1 && lines[0].dispatchedBy) {
      for (const line of lines) members.push(line);
    }
  });
  attachListChildren(members, input);
  batches.forEach((lines: HomeLine[], key: string): void => {
    const first = lines[0];
    const project = homeProjectFoldKey(first.hostId, first.session?.projectPath ?? null);
    const placed = work.placed.get(project) ?? [];
    const bot = first.dispatchedBy;
    if (lines.length === 1 || !bot) {
      for (const line of lines) placed.push(line);
    } else {
      const projectPath = first.session?.projectPath ?? '';
      const sortedItems = lines.slice().sort((a: HomeLine, b: HomeLine): number =>
        byActivity(a, b) || b.updatedAt - a.updatedAt);
      const batch: HomeLine = {
        key: 'work:' + key,
        orderId: botWorkGroupKey(bot.id, projectPath),
        hostId: first.hostId,
        title: bot.name,
        agentId: bot.agentId,
        dispatchedBy: bot,
        batch: lines.length,
        batchItems: sortedItems,
        updatedAt: 0,
        createdAt: 0,
        waiting: 0,
        running: 0,
        fresh: false,
        failed: false,
      };
      for (const item of lines) {
        // HomeTree omits Bot parents, so an attached child could also appear as a root.
        for (const child of item.node?.children ?? []) {
          if (child.sessionId) work.batchedChildren.add(child.sessionId);
        }
        batch.running += item.running;
        if (item.waiting) batch.waiting++;
        batch.fresh = batch.fresh || item.fresh;
        batch.updatedAt = Math.max(item.updatedAt, batch.updatedAt);
        batch.createdAt = Math.max(item.createdAt ?? item.updatedAt, batch.createdAt ?? 0);
      }
      placed.push(batch);
    }
    work.placed.set(project, placed);
  });
  return work;
}

function projectMeta(row: HomeProjectRowModel, work: HomeWork): HomeTreeProjectMeta {
  const meta = homeTreeProjectMeta(row);
  const placed = work.placed.get(meta.id) ?? [];
  const regular = row.nodes.filter((node: HomeNode): boolean => node.pinnedAt === undefined);
  meta.isEmpty = regular.length === 0 && placed.length === 0;
  meta.hasActiveAttention = regular.some((node: HomeNode): boolean => node.needsYou || node.running) ||
    placed.some((line: HomeLine): boolean => line.waiting > 0 || line.running > 0);
  return meta;
}

// HomeTree omits Bot parents. Filter its resulting roots, after it has
// already grouped descendants under their host-qualified parent.
export function projectRoots(input: HomeInput, nodes: HomeNode[]): HomeNode[] {
  const botRoots = new Set<string>((input.botSessions ?? []).map(s => s.id));
  if (!botRoots.size) return nodes;
  return nodes.filter((node: HomeNode): boolean => {
    const parent = node.session?.parentId;
    if (!parent) return true;
    const prefix = node.hostId + '/';
    return !botRoots.has(parent.startsWith(prefix) ? parent : prefix + parent);
  });
}

export function homeView(input: HomeInput): HomeView {
  const layout = input.layout ?? 'computer';
  const hiddenSessions = new Set<string>(input.dustHiddenSessionIds ?? []);
  const work = homeWork(input, hiddenSessions);
  const hiddenTasks = new Set<string>(input.dustHiddenTaskIds ?? []);
  const sessions = input.sessions.concat(input.subSessions ?? []).filter((s: SessionSummary): boolean =>
    !hiddenSessions.has(s.id) && !work.batchedChildren.has(s.id) && !s.archivedAt && s.bot?.role !== 'main');
  const tasks = (input.tasks ?? []).filter((task: TaskSummary): boolean =>
    !task.archivedAt && !hiddenTasks.has(task.hostId + '/task/' + task.id));
  // Those without a row of their own still say what became of the workflows they started.
  const others = input.sessions.concat(input.subSessions ?? [], input.botSessions ?? [], input.archivedSessions ?? []);
  const records = workflowRecords(input.tasks ?? [], new WorkflowSources(sessions, others));
  const tree = buildHomeGroups(sessions, tasks, input.taskSessions ?? [], null, input.projectsByHost, others);
  const nodes = projectRoots(input, tree.needsYou.concat(tree.running, tree.recent));
  const pinsByHost = new Map<string, HomeNode[]>();
  const away = new Set<string>(input.hosts.filter(homeAway).map((host: HostSummary): string => host.id));
  // The tree owns these nodes. Swarm activity is supplied separately from session snapshots.
  for (const node of nodes) {
    // A pin can arrive before its project list, so collect it independently of the folder rows.
    if (node.pinnedAt !== undefined) {
      const pins = pinsByHost.get(node.hostId) ?? [];
      pins.push(node);
      pinsByHost.set(node.hostId, pins);
    }
    node.stale = node.task !== undefined && away.has(node.hostId);
    if (!node.session) continue;
    const members = input.swarmBySession?.[node.session.id] ?? [];
    if (members.some((member: SwarmSidebarMember): boolean => member.working)) node.running = true;
    const waiting = members.filter((member: SwarmSidebarMember): boolean => member.needsYou).length;
    if (waiting) {
      node.needsYou = true;
      node.requests = Math.max(node.requests, waiting);
    }
  }
  // Request separate pin sections so detached pins below are not also counted in each project row.
  const snap = buildHomeProjectsSnapshot(input.hosts, input.projectsByHost, nodes,
    true, layout, input.sort ?? 'custom', true, input.flatOrder ?? [], input.noProjectByHost, {});
  const byId = new Map<string, SessionSummary>();
  for (const s of input.sessions.concat(input.botSessions ?? [])) byId.set(s.id, s);
  const sections: HomeSection[] = [];
  const pinned: HomeBlock[] = [];
  const bots: HomeBlock[] = [];
  const byHost = new Map<string, HomeBlock[]>();
  if (input.showBots !== false) {
    const hosts = new Map<string, HostSummary>();
    const supported = new Set<string>();
    const personal = new Map<string, string | null>();
    for (const host of input.hosts) {
      hosts.set(host.id, host);
      if (host.personalAgentSupported) supported.add(host.id);
    }
    for (const read of input.readings) personal.set(read.hostId, read.personalBotId ?? null);
    const ordered = orderHomeBots(input.bots, input.homeBotOrder ?? '', input.keptBotOrders);
    // Group a copy for the computer layout. The flat list keeps the user's mixed order.
    for (const bot of orderBotsWithPersonalFirst(ordered, personal, supported)) {
      const host = hosts.get(bot.hostId);
      const read = input.readings.find((it: HomeReading): boolean => it.hostId === bot.hostId);
      if (!host || read?.missing?.includes('bots.list')) continue;
      const botKey = host.id + '/' + bot.id;
      const block = botBlock(host, read, bot, byId, input.channels ?? [],
        work.unplaced.get(botKey) ?? [], input.botChatOrders?.[botKey],
        input.pinnedBotKeys?.includes(botKey) ?? false);
      block.sentTotal = work.sent.get(host.id + '/' + bot.id)?.length ?? 0;
      bots.push(block);
      const own = byHost.get(host.id) ?? [];
      own.push(block);
      byHost.set(host.id, own);
    }
  }
  const projects = new Map<string, HomeBlock>();
  let hiddenTotal = 0;
  const defaults = resolveHomeTreeOpenStates(snap.allDisplayedItems.map((row: HomeProjectRowModel): HomeTreeProjectMeta =>
    projectMeta(row, work)), {});
  for (const group of snap.groups) {
    const host = group.host;
    const reading = input.readings.find((read: HomeReading): boolean => read.hostId === host.id);
    const blocks = byHost.get(host.id) ?? [];
    const prefs = input.noProjectByHost?.[host.id];
    const pinnedNodes = pinsByHost.get(host.id) ?? [];
    const detachedPins = new Map<string, number>();
    if (pinnedNodes.length) {
      const owners = activeProjectOwnerByPath(input.projectsByHost[host.id] ?? []);
      for (const node of pinnedNodes) {
        // Project pins remain in row.nodes. Computer and sidebar pins have been moved out.
        if (node.pinScope === 'project') continue;
        const key = homeProjectFoldKey(host.id, projectGroupPath(owners, node.projectPath, node.scratch));
        detachedPins.set(key, (detachedPins.get(key) ?? 0) + 1);
      }
    }
    let hidden = 0;
    for (const row of group.items) {
      // The flat snapshot keeps projects in one lane. Menus and moves need their actual pin state.
      const pinnedProject = input.flatPinnedProjects?.[row.id];
      if (pinnedProject) row.project = pinnedProject;
      const path = row.project?.path ?? null;
      const key = homeProjectFoldKey(host.id, path);
      const order = row.project ?? prefs;
      const ordered = orderProjectTreeNodes(row.nodes, order?.sessionSort ?? 'activity', order?.sessionOrder,
        prefs?.pinnedSessionSort, prefs?.pinnedSessionOrder);
      const lines: HomeLine[] = [];
      for (const node of ordered) {
        if (node.pinnedAt === undefined) lines.push(sessionLine(node, input));
      }
      // Pinned nodes are shown separately but still belong to this project's total.
      let total = row.nodes.length + (detachedPins.get(key) ?? 0);
      for (const line of work.placed.get(key) ?? []) {
        lines.push(line);
        total += line.batch ?? 1;
      }
      const record = records.get(key);
      if (!lines.length && !input.showEmpty && !record) {
        if (!total) hidden++;
        continue;
      }
      const sessionSort = order?.sessionSort;
      const sessionOrder = order?.sessionOrder;
      if (sessionSort === 'custom') {
        const rank = new Map<string, number>();
        if (sessionOrder !== undefined) {
          for (let i = 0; i < sessionOrder.length; i++) {
            if (!rank.has(sessionOrder[i])) rank.set(sessionOrder[i], i);
          }
        }
        lines.sort((a: HomeLine, b: HomeLine): number => {
          const idA = a.orderId ?? a.key;
          const idB = b.orderId ?? b.key;
          const rx = rank.get(idA);
          const ry = rank.get(idB);
          if (rx !== undefined && ry !== undefined) return rx - ry;
          if (rx !== undefined) return 1;
          if (ry !== undefined) return -1;
          const ca = a.createdAt ?? a.updatedAt;
          const cb = b.createdAt ?? b.updatedAt;
          if (ca !== cb) return cb - ca;
          if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
          return idA < idB ? -1 : idA > idB ? 1 : 0;
        });
      } else if (sessionSort === undefined || sessionSort === 'activity') {
        lines.sort((a: HomeLine, b: HomeLine): number => b.updatedAt - a.updatedAt);
      } else if (sessionSort === 'created') {
        lines.sort((a: HomeLine, b: HomeLine): number => (b.createdAt ?? b.updatedAt) - (a.createdAt ?? a.updatedAt));
      } else if (sessionSort === 'name') {
        lines.sort((a: HomeLine, b: HomeLine): number =>
          a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) ||
          b.updatedAt - a.updatedAt);
      }
      const drilldown = input.style === 'drilldown' || !lines.length;
      let orderedLines: HomeLine[];
      if (sessionSort === 'custom') {
        orderedLines = lines;
      } else {
        const pairs = workflowPairs(lines);
        pairs.rest.sort((a: HomeLine, b: HomeLine): number => pressing(a, pairs) - pressing(b, pairs));
        orderedLines = pairs.place(pairs.rest);
      }
      const block = summarize({ kind: 'project', key, host, reading, project: row, total, record,
        sessionSort, sessionOrder, manualOrder: sessionSort === 'custom',
        lines: orderedLines,
        running: 0, waiting: 0, open: !drilldown && defaults[key], drilldown });
      blocks.push(block);
      projects.set(row.id, block);
    }
    hiddenTotal += hidden;
    const current = section(homeHostFoldKey(host.id), 'host', blocks, hidden, host, reading);
    const pins: HomeLine[] = [];
    if (pinnedNodes.length) {
      const byPath = new Map<string, Project>();
      for (const project of input.projectsByHost[host.id] ?? []) byPath.set(project.path, project);
      for (const node of orderProjectTreeNodes(pinnedNodes, 'activity', undefined, prefs?.pinnedSessionSort,
        prefs?.pinnedSessionOrder)) {
        const project = byPath.get(node.projectPath);
        if (project?.archivedAt !== undefined && !node.scratch) continue;
        const line = sessionLine(node, input);
        line.pinnedProjectName = project?.name || node.session?.projectName || node.task?.projectName;
        pins.push(line);
      }
    }
    if (pins.length > 0) {
      const pinBlock = summarize({ key: 'pinned:' + host.id, kind: 'pinned', host, reading, lines: pins, total: pins.length,
        waiting: 0, running: 0, open: true, drilldown: false });
      pinned.push(pinBlock);
      current.running += pinBlock.running;
      current.waiting += pinBlock.waiting;
      if (current.state === 'empty') current.state = 'ready';
    }
    if (layout === 'computer') sections.push(current);
    else if (current.state !== 'ready' && current.state !== 'empty' || reading?.updateRequired || host.connectionReason === 'update_host') {
      current.blocks = [];
      current.kind = 'notice';
      sections.push(current);
    }
  }
  if (pinned.length) sections.unshift(section('pinned', 'pinned', pinned));
  if (layout === 'flat') {
    if (bots.length) sections.push(section('bots', 'bots', bots));
    const flat: HomeBlock[] = [];
    for (const row of snap.flatItems) {
      const block = projects.get(row.id);
      if (block) flat.push(block);
    }
    if (flat.length || hiddenTotal) sections.push(section('projects', 'projects', flat, hiddenTotal));
  }
  return { sections, failedPairing: !!input.hostsUnread, pair: !input.hostsUnread && !input.hosts.length,
    empty: !input.hostsUnread && input.hosts.length > 0 && sections.length === 0 };
}

export type HomeMode = 'closed' | 'closedShort' | 'short' | 'full';

export function toggleHomeMode(mode: HomeMode): HomeMode {
  if (mode === 'closedShort') return 'short';
  if (mode === 'closed') return 'full';
  return mode === 'short' ? 'closedShort' : 'closed';
}

export interface HomeSelection {
  mode: HomeMode;
  visible: HomeLine[];
  hidden: HomeLine[];
  canShorten: boolean;
  all: boolean;
  more: number;
  stack?: HomeListStack | null;
}

export function homeSelection(block: HomeBlock, saved: HomeMode | undefined,
  max: number, short: number, showAll: boolean = false): HomeSelection {
  if (block.kind === 'pinned' || block.drilldown) {
    return { mode: block.drilldown ? 'closed' : 'full', visible: block.drilldown ? [] : block.lines,
      hidden: [], canShorten: false, all: false, more: 0 };
  }
  // A conversation shows or hides together with the workflows below it.
  const pairs = workflowPairs(block.lines);
  const result = homeListPlan(block.kind, pairs.rest.map((line: HomeLine): HomeListItem => {
    const item: HomeListItem = { id: line.key, running: runningSessions(line), waitingSessions: waitingSessions(line),
      state: line.waiting ? 'wait' : line.running ? 'run' : line.fresh ? 'new' : 'read' };
    for (const run of pairs.runs(line)) {
      item.running += runningSessions(run);
      item.waitingSessions = (item.waitingSessions ?? 0) + waitingSessions(run);
      if (run.waiting) item.state = 'wait';
      else if (run.running && item.state !== 'wait') item.state = 'run';
    }
    return item;
  }), max, short, block.kind === 'bot' ? block.total : undefined);
  const mode = saved ?? ((result.opensByItself ?? block.open) ? 'full' : 'closed');
  if (mode === 'closed' || mode === 'closedShort') {
    return { mode, visible: [], hidden: [], canShorten: false, all: false, more: 0 };
  }
  if (showAll && mode === 'full' && result.fullStack !== null) {
    const unloaded = block.kind === 'bot' ? Math.max(0, block.total - pairs.rest.length) : 0;
    return { mode, visible: block.lines, hidden: [], canShorten: false, all: true, more: unloaded, stack: null };
  }
  const shortened = mode === 'short' && result.canShorten && result.short !== null;
  const ids = shortened && result.short ? result.short : result.full;
  const listed = new Set<string>(ids);
  for (const line of pairs.rest) {
    if (listed.has(line.key)) for (const run of pairs.runs(line)) listed.add(run.key);
  }
  const visible = block.lines.filter((line: HomeLine): boolean => listed.has(line.key));
  const hidden = block.lines.filter((line: HomeLine): boolean => !listed.has(line.key));
  const stack = shortened ? result.shortStack : result.fullStack;
  return { mode, visible, hidden, canShorten: result.canShorten, all: false, more: stack?.more ?? 0, stack };
}

// Preserve ties during live updates. The first pass still follows the project's configured order.
export function retainHomeOrder(block: HomeBlock, previous: string[]): void {
  if (block.kind === 'pinned' || !previous.length || block.manualOrder === true ||
    (block.sessionSort ?? block.project?.project?.sessionSort ?? 'activity') !== 'activity') return;
  const rank = new Map<string, number>();
  previous.forEach((id: string, index: number): void => { rank.set(id, index); });
  const main = block.bot ? block.lines[0]?.key : undefined;
  const pairs = workflowPairs(block.lines);
  pairs.rest.sort((a: HomeLine, b: HomeLine): number => {
    if (a.key === b.key) return 0;
    if (a.key === main) return -1;
    if (b.key === main) return 1;
    const left = pressing(a, pairs);
    const right = pressing(b, pairs);
    // Idle rows follow the fresh snapshot, including the configured project sort.
    if (left === 3 && right === 3) return 0;
    return left - right || (rank.get(a.key) ?? previous.length) - (rank.get(b.key) ?? previous.length);
  });
  block.lines = pairs.place(pairs.rest);
}

export interface HomeNested {
  key: string;
  title: string;
  level: number;
  agentId: string;
  sessionId?: string;
  session?: SessionSummary;
  member?: SwarmSidebarMember;
  step?: TaskStepSummary;
  running: boolean;
  waiting: boolean;
  done: boolean;
}

function memberRow(member: SwarmSidebarMember, index: number): HomeNested {
  return {
    key: 'member:' + index + ':' + member.name, title: member.name, member, level: 1,
    session: member.summary ?? undefined, sessionId: member.sessionId ?? undefined, agentId: '',
    waiting: member.needsYou, running: member.working, done: !member.needsYou && !member.working,
  };
}

function childRow(child: HomeChild): HomeNested {
  // HomeTree includes subagent activity in the child totals. Each has its own row here.
  const waiting = !!child.session && isSubSessionWaiting(child.session);
  return {
    key: child.id, title: child.session?.title ?? '', level: Math.min(2, child.level),
    session: child.session, agentId: child.agentId ?? '', sessionId: child.sessionId,
    waiting, running: !waiting && child.session?.phase === 'running', done: false,
  };
}

function stepRow(step: TaskStepSummary, hostId: string, child?: HomeChild): HomeNested {
  const id = step.sessionId;
  const waiting = step.state === 'needs_you' || (!!child?.session && isSubSessionWaiting(child.session));
  return {
    key: 'step:' + step.id, step, title: step.name, level: 1, session: child?.session,
    agentId: child?.agentId ?? step.agentId ?? '',
    sessionId: child?.sessionId ?? (id && id.length > 0 ? stepSessionKey(hostId, id) : undefined),
    waiting, running: !waiting && step.state === 'running', done: step.state === 'done',
  };
}

export const BATCH_INLINE_INITIAL: number = 5;

export function batchNested(line: HomeLine, showAll: boolean = false): HomeNested[] {
  const items = line.batchItems;
  if (!line.batch || !items || items.length === 0) return [];
  const shown = showAll || items.length <= BATCH_INLINE_INITIAL ? items : items.slice(0, BATCH_INLINE_INITIAL);
  return shown.map((item: HomeLine): HomeNested => ({
    key: 'batch:' + item.key,
    title: item.title,
    level: 1,
    agentId: item.agentId,
    sessionId: item.session?.id,
    session: item.session,
    waiting: item.waiting > 0,
    running: !item.waiting && item.running > 0,
    done: !item.waiting && !item.running && !item.failed && !!item.session?.lastTurn,
  }));
}

export function homeNested(line: HomeLine): HomeNested[] {
  const node = line.node;
  if (!node || (!node.task && !node.children.length && !node.subagents.length && !line.members?.length)) return [];
  const result: HomeNested[] = [];
  // HomeTree already flattened the descendants. Keep session and swarm targets ahead of duplicate agents.
  const seen = new Set<string>([node.id]);
  for (const child of node.children) {
    if (child.sessionId) seen.add(child.sessionId);
  }
  for (const member of line.members ?? []) {
    if (member.sessionId) seen.add(member.sessionId);
  }
  const rootId = node.session ? homeNodeParentId(node) : undefined;
  const addAgents = (rows: HomeNested[], agents: SessionSummary[]): void => {
    for (const agent of agents) {
      if (seen.has(agent.id)) continue;
      seen.add(agent.id);
      const waiting = isSubSessionWaiting(agent);
      const level = rootId && (agent.parentId === node.id || agent.parentId === rootId) ? 1 : 2;
      rows.push({ key: 'agent:' + agent.id, title: agent.title, level,
        session: agent, sessionId: agent.id, agentId: agent.agentId, waiting,
        running: !waiting && agent.phase === 'running', done: !waiting && agent.phase === 'idle' });
    }
  };
  const addChild = (rows: HomeNested[], child: HomeChild): void => {
    rows.push(childRow(child));
    addAgents(rows, child.subagents);
  };
  if (node.task) {
    const children = new Map<string, HomeChild>();
    const nested = new Map<string, HomeNested[]>();
    let current = '';
    for (const child of node.children) {
      if (child.step) {
        current = child.step.id;
        children.set(current, child);
      } else if (current) {
        const rows = nested.get(current) ?? [];
        addChild(rows, child);
        nested.set(current, rows);
      } else addChild(result, child);
    }
    for (const step of node.task.steps) {
      const child = children.get(step.id);
      result.push(stepRow(step, node.hostId, child));
      if (child) addAgents(result, child.subagents);
      for (const row of nested.get(step.id) ?? []) result.push(row);
    }
  } else {
    for (const child of node.children) addChild(result, child);
    addAgents(result, node.subagents);
    (line.members ?? []).forEach((member: SwarmSidebarMember, index: number): void => {
      result.push(memberRow(member, index));
    });
  }
  return result;
}

export type HomeAction =
  'onlyHost' | 'computerSettings' | 'reorder' | 'display' | 'retry' | 'newBot' | 'bots' | 'idleBots' |
  'openBot' | 'newChat' | 'botTasks' | 'botSettings' | 'personal' | 'unsetPersonal' | 'pause' | 'resume' |
  'openProject' | 'newSession' | 'allRead' | 'pinProject' | 'unpinProject' | 'editProject' | 'worktree' |
  'archived' | 'import' | 'files' | 'changes' | 'artifacts' | 'archiveProject' | 'removeProject' |
  'stop' | 'pin' | 'unpin' | 'read' | 'unread' | 'rename' | 'mute' | 'unmute' | 'fork' | 'subSession' |
  'pullRequest' | 'copyResume' | 'archive' | 'archiveAll' | 'archiveOnly' | 'delete' | 'mainChat' |
  'moveUp' | 'moveDown';

export interface HomeTarget {
  hostId: string;
  noProject?: boolean;
  path: string | null;
  botId?: string;
  chatId?: string;
  sessionId?: string;
  taskId?: string;
}

export function homeTarget(block: HomeBlock, line?: HomeLine): HomeTarget {
  return { hostId: block.host.id, path: block.project?.project?.path ?? null, botId: block.bot?.id,
    noProject: block.kind === 'project' && !block.project?.project,
    chatId: line?.chat?.id, sessionId: line?.session?.id, taskId: line?.node?.task?.id };
}

function supportsArchiveList(reading?: HomeReading): boolean {
  return !reading?.missing?.includes('sessions.list') && !reading?.missing?.includes('sessions.archived');
}

export function hostActions(host: HostSummary, reading?: HomeReading): HomeAction[] {
  const actions: HomeAction[] = ['onlyHost', 'computerSettings', 'reorder', 'display'];
  if (!homeOnline(host)) actions.push('retry');
  if (!reading?.missing?.includes('bots.list')) {
    actions.push('bots');
    if (homeCan(host, reading, 'bots.create')) actions.push('newBot');
    if (homeCan(host, reading, 'bots.dismissIdle')) actions.push('idleBots');
  }
  if (supportsArchiveList(reading)) actions.push('archived');
  return actions;
}

export function blockActions(block: HomeBlock): HomeAction[] {
  const can = (method: string): boolean => homeCan(block.host, block.reading, method);
  const actions: HomeAction[] = [];
  const bot = block.bot;
  if (bot) {
    if (can('bots.get')) actions.push('openBot', 'botTasks');
    if (can('bots.newChat') && !bot.paused) actions.push('newChat');
    if (can('bots.setPersonal') && block.host.personalAgentSupported) {
      actions.push(block.reading?.personalBotId === bot.id ? 'unsetPersonal' : 'personal');
    }
    if (can('bots.setPaused')) actions.push(bot.paused ? 'resume' : 'pause');
    if (can('bots.update')) actions.push('botSettings');
    if (can('bots.setOrder') && !(block.host.personalAgentSupported && block.reading?.personalBotId === bot.id)) {
      actions.push('reorder');
    }
    if (can('bots.create')) actions.push('newBot');
    if (can('bots.dismissIdle')) actions.push('idleBots');
    actions.push('bots');
    return actions;
  }
  const project = block.project?.project;
  actions.push('openProject');
  if (can('sessions.create')) actions.push('newSession');
  if (block.project?.hasUnread && can('sessions.markUnread')) actions.push('allRead');
  if (project) {
    if (can('projects.pin')) actions.push(project.pinnedAt !== undefined ? 'unpinProject' : 'pinProject');
    if (can('projects.update')) actions.push('editProject');
    if (can('projects.worktreeSettings')) actions.push('worktree');
    if (can('sessions.import')) actions.push('import');
    if (can('files.list')) actions.push('files');
    if (can('git.changes')) actions.push('changes');
    if (can('artifacts.list')) actions.push('artifacts');
    if (can('projects.move')) actions.push('reorder');
    if (can('projects.archive')) actions.push('archiveProject');
    if (can('projects.remove')) actions.push('removeProject');
  }
  if (supportsArchiveList(block.reading)) actions.push('archived');
  actions.push('display');
  return actions;
}

export function lineActions(block: HomeBlock, line: HomeLine): HomeAction[] {
  const can = (method: string): boolean => homeCan(block.host, block.reading, method);
  const s = line.session;
  const actions: HomeAction[] = [];
  if (line.batch) return actions;
  if (line.bot && line.chat) {
    if (can('bots.renameChat')) actions.push('rename');
    if (can('bots.setDefaultChat') && !isBotDefaultChat(line.bot, line.chat) &&
      isBotChatDefaultCandidate(line.chat)) actions.push('mainChat');
    if (s && can('sessions.markUnread')) actions.push(line.fresh ? 'read' : 'unread');
    if (can('bots.archiveChat') && can('bots.restoreChat')) actions.push('archive');
    if (can('bots.deleteChat')) actions.push('delete');
    return actions;
  }
  if (s && hasOpenTurn(s) && can('sessions.cancel')) actions.push('stop');
  const task = line.node?.task;
  if ((task || canPinSessionSummary(s)) && can(task ? 'tasks.update' : 'sessions.pin')) {
    actions.push(line.node?.pinnedAt !== undefined || s?.pinned ? 'unpin' : 'pin');
  }
  if (can(task ? 'tasks.update' : 'sessions.markUnread')) actions.push(line.fresh ? 'read' : 'unread');
  if (s) {
    if (can('sessions.rename')) actions.push('rename');
    const muted = block.reading?.mutedSessions;
    if (muted && can('notifications.set')) actions.push(muted.includes(s.id) ? 'unmute' : 'mute');
    if (can('sessions.fork') && !block.reading?.noForkAgents?.includes(s.agentId)) actions.push('fork');
    if (can('sessions.create')) actions.push('subSession');
    if (s.pr?.url || s.prs?.[0]?.url) actions.push('pullRequest');
    if (resumeCommandOf(s)) actions.push('copyResume');
  }
  if (!s?.parentId && (task ? can('tasks.update') : can('sessions.archive') && can('sessions.unarchive'))) {
    if (s && line.node?.children.length) actions.push('archiveAll', 'archiveOnly');
    else actions.push('archive');
  }
  if (can(task ? 'tasks.delete' : 'sessions.delete')) actions.push('delete');
  return actions;
}
