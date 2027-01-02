import type { BotView, Project, SessionSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import { activeProjectOwnerByPath, projectGroupPath } from '../../../../../yuyu_kit/src/main/ets/model/ProjectSessionOrder';
import type { CardStatus } from './SessionSnapshot';
import { validCardId } from './SessionSnapshot';
import { cardKey, homeSnapshot, trimOverview, visibleRow } from './HomeSnapshot';
import type { CardChoice, CardPick, HomeSnapshot, HomeView, ProjectRow, RankedRow, RankedProject } from './HomeSnapshot';

export { cardKey };

export function projectOrder(a: RankedProject, b: RankedProject): number {
  return Number(b.needs > 0) - Number(a.needs > 0) || b.working - a.working ||
    Number(b.unread > 0) - Number(a.unread > 0) || b.updatedAt - a.updatedAt;
}

export function projectItems(host: string, folders: Project[], sessions: SessionSummary[], details: boolean,
  paths: Map<string, string>, statusOf: (session: SessionSummary) => CardStatus): RankedProject[] {
  const owners = activeProjectOwnerByPath(folders);
  const indexed: Map<string, RankedProject> = new Map();
  for (const folder of folders) {
    if (folder.missing || folder.archivedAt !== undefined) continue;
    const id = host + '/' + cardKey(folder.path);
    paths.set(id, folder.path);
    indexed.set(folder.path, { id, title: details ? folder.name.slice(0, 120) : '', needs: 0,
      working: 0, unread: 0, updatedAt: folder.lastOpenedAt, rows: [] });
  }
  const order = ['waiting', 'running', 'done'];
  for (const session of sessions) {
    if (session.hostId !== host || session.parentId || session.origin === 'bot_main' ||
      session.origin === 'bot_work' || session.origin === 'subagent') continue;
    const path = projectGroupPath(owners, session.projectPath, session.scratch);
    if (path === null) continue;
    const item = indexed.get(path);
    if (!item) continue;
    item.updatedAt = Math.max(item.updatedAt, session.updatedAt);
    const status = statusOf(session);
    let state = 'done';
    if (status === 'waiting') {
      item.needs++;
      state = 'waiting';
    } else if (status === 'running') {
      item.working++;
      state = 'running';
    } else if (session.unread || session.attention === 'unread' || session.attention === 'error' || status === 'error') {
      item.unread++;
    } else continue;
    item.rows.push({ id: session.id, title: details ? session.title.slice(0, 120) : '', state, updatedAt: session.updatedAt });
    item.rows.sort((a: RankedRow, b: RankedRow): number =>
      order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
    if (item.rows.length > 6) item.rows.pop();
  }
  return Array.from(indexed.values());
}

export function botItems(bots: BotView[], sessions: SessionSummary[], details: boolean,
  statusOf: (session: SessionSummary) => CardStatus,
  homeHostOf?: (session: SessionSummary) => string): RankedRow[] {
  const result: RankedRow[] = [];
  const jobs: Map<string, SessionSummary> = new Map();
  const failed: Set<string> = new Set();
  for (const session of sessions) {
    if (!session.bot || session.archivedAt !== undefined || session.prepared) continue;
    const rawHome = session.bot.homeHostId?.trim() ?? '';
    const owner = homeHostOf ? homeHostOf(session) : (rawHome.length > 0 ? rawHome : session.hostId);
    const key = owner + '/' + session.bot.botId;
    const status = statusOf(session);
    if (session.origin === 'bot_main' && status === 'error') failed.add(key);
    if (status !== 'waiting' && status !== 'running') continue;
    const previous = jobs.get(key);
    if (!previous || (status === 'waiting' && statusOf(previous) !== 'waiting') ||
      (status === statusOf(previous) && session.updatedAt > previous.updatedAt)) jobs.set(key, session);
  }
  for (const bot of bots) {
    const id = bot.hostId + '/' + bot.id;
    if (!validCardId(id)) continue;
    const job = jobs.get(id);
    const needs = bot.needsYouCount > 0 || bot.status === 'needs_you' || (job && statusOf(job) === 'waiting');
    const state = needs ? 'waiting' : failed.has(id) ? 'error' : job || bot.status === 'running' || bot.activeCount > 0 ?
      'running' : bot.unread ? 'done' : bot.paused || bot.status === 'paused' ? 'paused' : 'idle';
    result.push({ id, title: details ? bot.name.slice(0, 120) : '', state,
      activity: details && job ? job.title.slice(0, 120) : '', updatedAt: Math.max(job?.updatedAt ?? 0, bot.lastActivityAt ?? bot.updatedAt) });
  }
  const order = ['waiting', 'error', 'done', 'running', 'idle', 'paused'];
  return result.sort((a: RankedRow, b: RankedRow): number =>
    order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
}

// Keep all candidates for the unlocked picker in memory. Only the default view and the
// distinct choices currently on the launcher need to survive a cold redraw.
function displayRows(name: string, source: HomeSnapshot, view: HomeView, id: string): void {
  if (name === 'Overview') {
    const prefix = id + '/';
    view.waiting = id ? source.waiting.filter(row => row.id.startsWith(prefix)) : source.waiting;
    view.bots = id ? source.bots.filter(row => row.id.startsWith(prefix)) : source.bots;
    view.limits = id ? source.limits.filter(row => row.host === id) : source.limits;
    trimOverview(view);
    return;
  }
  if (name === 'Bot') {
    const bot = id ? source.bots.find(row => row.id === id) : source.bots[0];
    if (bot) view.bots.push({ id: bot.id, title: bot.title, state: bot.state, activity: bot.activity });
    return;
  }
  if (name === 'Bots') {
    view.bots = source.bots.slice(0, 6).map(visibleRow);
    return;
  }
  const folders = id ? source.projects.filter(row => row.id === id) : source.projects;
  for (const folder of folders.slice(0, name === 'Project' ? 1 : 6)) {
    const project: ProjectRow = { id: folder.id, title: folder.title, needs: folder.needs, working: folder.working,
      unread: folder.unread, rows: name === 'Project' ? folder.rows.slice(0, 6).map(visibleRow) : [] };
    view.projects.push(project);
  }
}

export function widgetRows(name: string, source: HomeSnapshot, choices: CardChoice[]): HomeSnapshot {
  const data = homeSnapshot();
  data.ready = source.ready;
  data.displayMode = source.displayMode;
  displayRows(name, source, data, '');
  const seen: Map<string, CardPick> = new Map();
  const hosts: Set<string> = new Set();
  for (const choice of choices) {
    if (choice.ownerId !== source.ownerId) continue;
    let pick = seen.get(choice.id);
    if (!pick) {
      hosts.add(choice.id.split('/')[0]);
      pick = { id: choice.id, waiting: [], bots: [], limits: [], projects: [], formIds: [] };
      seen.set(choice.id, pick);
      displayRows(name, source, pick, choice.id);
      data.picks.push(pick);
    }
    if (choice.formId) pick.formIds?.push(choice.formId);
  }
  data.hosts = source.hosts.filter(host => hosts.has(host.id));
  return data;
}
