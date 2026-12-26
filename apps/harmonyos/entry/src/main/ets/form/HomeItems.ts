import type { BotView, Project, SessionSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import type { CardStatus } from './SessionSnapshot';
import { validCardId } from './SessionSnapshot';
import type { HomeRow, ProjectRow } from './HomeSnapshot';

// Projects have paths instead of IDs. Use a stable local lookup key, keeping paths in memory only.
export function cardKey(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    first = Math.imul(first ^ value.charCodeAt(i), 0x01000193);
    second = Math.imul(second ^ value.charCodeAt(value.length - i - 1), 0x01000193);
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

export function projectOrder(a: ProjectRow, b: ProjectRow): number {
  return Number(b.needs > 0) - Number(a.needs > 0) || b.working - a.working ||
    Number(b.unread > 0) - Number(a.unread > 0) || b.updatedAt - a.updatedAt;
}

export function projectItems(host: string, folders: Project[], sessions: SessionSummary[], details: boolean,
  paths: Map<string, string>, statusOf: (session: SessionSummary) => CardStatus): ProjectRow[] {
  const indexed: Map<string, ProjectRow> = new Map();
  for (const folder of folders) {
    if (folder.missing || folder.archivedAt !== undefined) continue;
    const id = host + '/' + cardKey(folder.path);
    paths.set(id, folder.path);
    indexed.set(folder.path, { id, title: details ? folder.name.slice(0, 120) : '', needs: 0,
      working: 0, unread: 0, updatedAt: folder.lastOpenedAt, rows: [] });
  }
  const order = ['waiting', 'running', 'done'];
  for (const session of sessions) {
    if (session.hostId !== host || session.parentId || session.scratch || session.origin === 'bot_main' ||
      session.origin === 'bot_work' || session.origin === 'subagent') continue;
    const item = indexed.get(session.projectPath);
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
    item.rows.sort((a: HomeRow, b: HomeRow): number =>
      order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
    if (item.rows.length > 6) item.rows.pop();
  }
  return Array.from(indexed.values());
}

export function botItems(bots: BotView[], sessions: SessionSummary[], details: boolean,
  statusOf: (session: SessionSummary) => CardStatus): HomeRow[] {
  const result: HomeRow[] = [];
  const jobs: Map<string, SessionSummary> = new Map();
  const failed: Set<string> = new Set();
  for (const session of sessions) {
    if (!session.bot) continue;
    const key = (session.bot.homeHostId || session.hostId) + '/' + session.bot.botId;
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
  return result.sort((a: HomeRow, b: HomeRow): number =>
    order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
}
