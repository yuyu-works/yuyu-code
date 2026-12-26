import {
  allBotChats, buildHomeGroups, buildHomeProjectsSnapshot, homeHostFoldKey, homeNodeTitle,
  homeNodeUnseen, homeProjectFoldKey, homeTreeProjectMeta, orderProjectTreeNodes, resolveHomeTreeOpenStates,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotChannelView, BotChat, BotView, HomeNode, HomeProjectLayout, HomeProjectRowModel, HomeProjectSort,
  HomeProjectStyle, HostSummary, NoProject, Project, SessionSummary, TaskSummary,
} from '../../../../../../yuyu_kit/src/main/ets/index';

import { homeListPlan } from './YuyuHomeListPlan';
import type { HomeListItem, HomeListStack } from './YuyuHomeListPlan';

export type HomeState = 'reading' | 'failed' | 'offline' | 'empty' | 'ready';

export interface HomeReading {
  hostId: string;
  phase: 'reading' | 'failed' | 'ready';
  missing?: string[];
  offlineSince?: number;
  updateRequired?: boolean;
}

export interface HomeInput {
  hosts: HostSummary[];
  hostsUnread?: boolean;
  readings: HomeReading[];
  sessions: SessionSummary[];
  subSessions?: SessionSummary[];
  tasks?: TaskSummary[];
  taskSessions?: SessionSummary[];
  projectsByHost: Record<string, Project[]>;
  noProjectByHost?: Record<string, NoProject>;
  // AppStore.bots has already passed through BotChatsOrder at the transport boundary.
  bots: BotView[];
  botSessions?: SessionSummary[];
  channels?: BotChannelView[];
  dustHiddenSessionIds?: string[];
  dustHiddenTaskIds?: string[];
  layout?: HomeProjectLayout;
  style?: HomeProjectStyle;
  sort?: HomeProjectSort;
  flatOrder?: string[];
  showEmpty?: boolean;
  showBots?: boolean;
}

export interface HomeLine {
  key: string;
  hostId: string;
  title: string;
  agentId: string;
  updatedAt: number;
  session?: SessionSummary;
  node?: HomeNode;
  chat?: BotChat;
  bot?: BotView;
  channel?: BotChannelView;
  waiting: number;
  running: number;
  fresh: boolean;
  failed: boolean;
}

export interface HomeBlock {
  key: string;
  kind: 'project' | 'bot' | 'pinned';
  host: HostSummary;
  reading?: HomeReading;
  project?: HomeProjectRowModel;
  bot?: BotView;
  lines: HomeLine[];
  unplaced?: HomeLine[];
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

export function homeOnline(host: HostSummary): boolean {
  return host.connection !== 'offline' && (host.signal === undefined || host.signal === 'connected');
}

export function homeCan(host: HostSummary, reading: HomeReading | undefined, method: string): boolean {
  return host.connectionReason !== 'update_host' && homeOnline(host) && reading?.phase === 'ready' && !reading.updateRequired &&
    !(reading.missing ?? []).includes(method);
}

function priority(line: HomeLine): number {
  return line.waiting > 0 ? 0 : line.running > 0 ? 1 : line.fresh ? 2 : 3;
}

function byActivity(a: HomeLine, b: HomeLine): number {
  return priority(a) - priority(b);
}

function sessionLine(node: HomeNode): HomeLine {
  const s = node.session;
  return {
    key: node.id, hostId: node.hostId, node, session: s, title: homeNodeTitle(node),
    agentId: s?.agentId ?? node.task?.agents[0] ?? '', updatedAt: node.updatedAt,
    waiting: node.needsYou ? Math.max(1, node.requests) : 0, running: node.running ? 1 : 0,
    fresh: homeNodeUnseen(node), failed: node.failed,
  };
}

function summarize(block: HomeBlock): HomeBlock {
  for (const line of block.lines.concat(block.unplaced ?? [])) {
    block.running += line.running;
    if (line.waiting > 0) block.waiting++;
  }
  return block;
}

function botBlock(host: HostSummary, reading: HomeReading | undefined, bot: BotView,
  sessions: Map<string, SessionSummary>, channels: BotChannelView[], unplaced: HomeLine[]): HomeBlock {
  const chats = allBotChats(bot).filter((chat: BotChat): boolean => !chat.archived);
  const lines = chats.map((chat: BotChat): HomeLine => {
    const id = chat.sessionId ?? '';
    const session = id ? sessions.get(id.startsWith(host.id + '/') ? id : host.id + '/' + id) : undefined;
    const channel = chat.channel ? channels.find((c: BotChannelView): boolean =>
      c.hostId === host.id && c.channelKey === chat.channel?.channelKey) : undefined;
    return {
      key: chat.id, hostId: host.id, bot, chat, channel, session, title: chat.title || session?.title || '',
      agentId: session?.agentId || bot.agentId, updatedAt: session?.updatedAt ?? chat.updatedAt,
      waiting: Math.max(session?.pendingRequestCount ?? 0, session?.phase === 'needs_you' ? 1 : 0),
      running: session?.phase === 'running' ? 1 : 0, fresh: session?.unread ?? false,
      failed: session?.phase === 'error',
    };
  });
  // allBotChats puts the current default first, even if the original main chat was archived.
  const ordered = lines.slice(0, 1).concat(lines.slice(1).sort(byActivity));
  return summarize({ key: 'bot:' + host.id + '/' + bot.id, kind: 'bot', host, reading, bot,
    lines: ordered, unplaced, waiting: 0, running: 0, open: true, drilldown: false });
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

export interface HomeStack {
  kind: 'project' | 'chats' | 'sent';
  total: number;
  running: number;
  waiting: number;
  fresh: number;
  marks: string[];
  names: string[];
}

export function homeStack(block: HomeBlock, choice: HomeSelection): HomeStack | undefined {
  const rest = choice.hidden.concat(block.unplaced ?? []);
  if (!rest.length || choice.mode === 'closed') return undefined;
  const sent = block.kind === 'bot' && !choice.hidden.length;
  const stack: HomeStack = {
    kind: sent ? 'sent' : block.bot ? 'chats' : 'project',
    total: sent ? rest.length : block.lines.length,
    marks: rest.slice(0, 4).map((line: HomeLine): string => line.agentId),
    running: choice.stack?.running ?? 0, waiting: choice.stack?.waiting ?? 0,
    fresh: choice.stack?.fresh ?? 0, names: [],
  };
  for (const line of block.unplaced ?? []) {
    stack.running += line.running;
    if (line.waiting) stack.waiting++;
    else if (line.fresh) stack.fresh++;
  }
  if (!stack.running && !stack.waiting && !stack.fresh) {
    stack.names = rest.slice(0, 3).map((line: HomeLine): string => line.title);
  }
  return stack;
}

function workLine(s: SessionSummary): HomeLine {
  return { key: s.id, hostId: s.hostId, session: s, title: s.title, agentId: s.agentId, updatedAt: s.updatedAt,
    waiting: Math.max(s.pendingRequestCount, s.phase === 'needs_you' ? 1 : 0),
    running: s.phase === 'running' ? 1 : 0, fresh: s.unread, failed: s.phase === 'error' };
}

function unplacedWork(input: HomeInput, hidden: Set<string>): Map<string, HomeLine[]> {
  const result = new Map<string, HomeLine[]>();
  for (const s of input.botSessions ?? []) {
    if (s.origin !== 'bot_work' || !s.bot || s.archivedAt !== undefined || hidden.has(s.id)) continue;
    if (!s.scratch && (input.projectsByHost[s.hostId] ?? []).some((p: Project): boolean =>
      p.path === s.projectPath && p.archivedAt === undefined)) continue;
    const key = (s.bot.homeHostId || s.hostId) + '/' + s.bot.botId;
    const lines = result.get(key) ?? [];
    lines.push(workLine(s));
    result.set(key, lines);
  }
  return result;
}

export function homeView(input: HomeInput): HomeView {
  const layout = input.layout ?? 'computer';
  const hiddenSessions = new Set<string>(input.dustHiddenSessionIds ?? []);
  const work = unplacedWork(input, hiddenSessions);
  const hiddenTasks = new Set<string>(input.dustHiddenTaskIds ?? []);
  const sessions = input.sessions.concat(input.subSessions ?? []).filter((s: SessionSummary): boolean =>
    !hiddenSessions.has(s.id) && !s.archivedAt && s.bot?.role !== 'main');
  const tasks = (input.tasks ?? []).filter((task: TaskSummary): boolean =>
    !task.archivedAt && !hiddenTasks.has(task.hostId + '/task/' + task.id));
  const tree = buildHomeGroups(sessions, tasks, input.taskSessions ?? [], null);
  const nodes = tree.needsYou.concat(tree.running, tree.recent);
  const snap = buildHomeProjectsSnapshot(input.hosts, input.projectsByHost, nodes,
    true, layout, input.sort ?? 'custom', input.showEmpty ?? false, input.flatOrder ?? [], input.noProjectByHost);
  const byId = new Map<string, SessionSummary>();
  for (const s of input.sessions.concat(input.botSessions ?? [])) byId.set(s.id, s);
  const sections: HomeSection[] = [];
  const pinned: HomeBlock[] = [];
  const bots: HomeBlock[] = [];
  const projects = new Map<string, HomeBlock>();
  const defaults = resolveHomeTreeOpenStates(snap.allDisplayedItems.map(homeTreeProjectMeta), {});
  for (const group of snap.groups) {
    const host = group.host;
    const reading = input.readings.find((read: HomeReading): boolean => read.hostId === host.id);
    const blocks: HomeBlock[] = [];
    if (input.showBots !== false && !reading?.missing?.includes('bots.list')) {
      for (const bot of input.bots) {
        if (bot.hostId !== host.id) continue;
        const block = botBlock(host, reading, bot, byId, input.channels ?? [],
          work.get(host.id + '/' + bot.id) ?? []);
        blocks.push(block);
        bots.push(block);
      }
    }
    const prefs = input.noProjectByHost?.[host.id];
    const pins: HomeLine[] = [];
    for (const row of group.items) {
      const path = row.project?.path ?? null;
      const key = homeProjectFoldKey(host.id, path);
      const order = row.project ?? prefs;
      const ordered = orderProjectTreeNodes(row.nodes, order?.sessionSort ?? 'activity', order?.sessionOrder,
        prefs?.pinnedSessionSort, prefs?.pinnedSessionOrder);
      const lines: HomeLine[] = [];
      for (const node of ordered) {
        if (node.pinnedAt !== undefined) pins.push(sessionLine(node));
        else lines.push(sessionLine(node));
      }
      if (!lines.length && !input.showEmpty) continue;
      const drilldown = input.style === 'drilldown' || !lines.length;
      const block = summarize({ kind: 'project', key, host, reading, project: row, lines: lines.sort(byActivity),
        running: 0, waiting: 0, open: !drilldown && defaults[key], drilldown });
      blocks.push(block);
      projects.set(row.id, block);
    }
    const current = section(homeHostFoldKey(host.id), 'host', blocks, group.hiddenEmptyCount, host, reading);
    if (pins.length > 0) {
      const pinBlock = summarize({ key: 'pinned:' + host.id, kind: 'pinned', host, reading, lines: pins,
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
    if (flat.length || snap.hiddenEmptyCount) sections.push(section('projects', 'projects', flat, snap.hiddenEmptyCount));
  }
  return { sections, failedPairing: !!input.hostsUnread, pair: !input.hostsUnread && !input.hosts.length,
    empty: !input.hostsUnread && input.hosts.length > 0 && sections.length === 0 };
}

export type HomeMode = 'closed' | 'short' | 'full';

export interface HomeSelection {
  mode: HomeMode;
  visible: HomeLine[];
  hidden: HomeLine[];
  canShorten: boolean;
  stack?: HomeListStack | null;
}

export function homeSelection(block: HomeBlock, saved: HomeMode | undefined,
  max: number, short: number): HomeSelection {
  if (block.kind === 'pinned' || block.drilldown) {
    return { mode: block.drilldown ? 'closed' : 'full', visible: block.drilldown ? [] : block.lines,
      hidden: [], canShorten: false };
  }
  const result = homeListPlan(block.kind, block.lines.map((line: HomeLine): HomeListItem => {
    return { id: line.key, running: line.running, state: line.waiting ? 'wait' : line.running ? 'run' :
      line.fresh ? 'new' : 'read' };
  }), max, short);
  const mode = saved ?? ((result.opensByItself ?? block.open) ? 'full' : 'closed');
  if (mode === 'closed') return { mode, visible: [], hidden: [], canShorten: false };
  const shortened = mode === 'short' && result.canShorten && result.short !== null;
  const ids = shortened && result.short ? result.short : result.full;
  const listed = new Set<string>(ids);
  const visible = block.lines.filter((line: HomeLine): boolean => listed.has(line.key));
  const hidden = block.lines.filter((line: HomeLine): boolean => !listed.has(line.key));
  return { mode: shortened ? 'short' : 'full', visible, hidden,
    canShorten: result.canShorten, stack: shortened ? result.shortStack : result.fullStack };
}

// Preserve ties during live updates. The first pass still follows the project's configured order.
export function retainHomeOrder(block: HomeBlock, previous: string[]): void {
  if (block.kind === 'pinned' || !previous.length) return;
  const rank = new Map<string, number>();
  previous.forEach((id: string, index: number): void => { rank.set(id, index); });
  const main = block.bot ? block.lines[0]?.key : undefined;
  block.lines.sort((a: HomeLine, b: HomeLine): number => {
    if (a.key === b.key) return 0;
    if (a.key === main) return -1;
    if (b.key === main) return 1;
    return byActivity(a, b) || (rank.get(a.key) ?? previous.length) - (rank.get(b.key) ?? previous.length);
  });
}
