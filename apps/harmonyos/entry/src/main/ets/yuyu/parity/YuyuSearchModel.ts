import type { ArtifactSummary, HostSummary, SessionSummary, SessionThread } from '../../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import { allBotChats } from '../../../../../../yuyu_kit/src/main/ets/model/BotModels';
import type { BotAvatar, BotView } from '../../../../../../yuyu_kit/src/main/ets/model/BotModels';
import { harnessSearchAliases } from '../../../../../../yuyu_kit/src/main/ets/model/HarnessSearch';
import { findInLoadedEntries } from '../../../../../../yuyu_kit/src/main/ets/model/SessionMenuModel';
import type { SearchHit, SearchRoutine } from '../../state/LiveSessions';
import { conversationQueryReady, SearchCatalog } from '../../state/SearchCatalog';
import type { ComputerDestination } from './YuyuComputersModel';

export type SearchDestination = ComputerDestination | 'report' | 'host';
export type SearchScope = 'all' | 'bots' | 'sessions' | 'projects' | 'library' | 'settings' |
  'conversations' | 'artifacts' | 'routines';
export type SearchLoad = 'loading' | 'ready' | 'failed' | 'unsupported';
type Pending = 'loading' | 'offline' | 'failed' | 'indexing';
type Outcome = Pending | 'empty' | 'results';

export interface SearchRead {
  hostId: string;
  revision?: number;
  routineRows?: SearchRoutine[];
  botRows?: BotView[];
  sessions?: SearchLoad;
  projects?: SearchLoad;
  bots?: SearchLoad;
  artifacts?: SearchLoad;
  routines?: SearchLoad;
  conversations?: SearchLoad;
  market?: SearchLoad;
  // Optional host pages that this computer actually offers.
  destinations?: string[];
}

export interface SearchReply {
  hostId: string;
  state: Pending | 'ready';
  hits: SearchHit[];
}

export interface SearchProject {
  hostId: string;
  path: string;
  name: string;
}

export interface SearchSetting {
  hostId: string;
  id: string;
  title: string;
  detail: string;
  agentId?: string;
  harnessId?: string;
}

export interface SearchInput {
  hosts: HostSummary[];
  sessions: SessionSummary[];
  bots: BotView[];
  artifacts: ArtifactSummary[];
  routines: SearchRoutine[];
  projects: SearchProject[];
  settings: SearchSetting[];
  reads: SearchRead[];
  unreadable?: boolean;
}

export interface SearchIndex {
  input: SearchInput;
  catalog: SearchCatalog;
  projects: SearchProject[];
  sessions: SessionSummary[];
  bots: BotView[];
}

export interface SearchOptions {
  query: string;
  scope: SearchScope;
  project?: SearchProject;
  replies: SearchReply[];
  opened: string[];
  limit: number;
}

export interface SearchRow {
  revision?: number;
  kind: 'session' | 'bot' | 'project' | 'artifact' | 'routine' | 'setting';
  hostId: string;
  id: string;
  title: string;
  detail?: string;
  time?: number;
  routineStopped?: boolean;
  agentId?: string;
  agentName?: string;
  avatar?: BotAvatar;
  chatId?: string;
  hit?: SearchHit;
}

export interface SearchGroup {
  scope: SearchScope;
  total: number;
  rows: SearchRow[];
}

export interface SearchNotice {
  hostId?: string;
  name: string;
  scope: SearchScope;
  state: Pending;
}

export interface SearchDisplay {
  state: Outcome;
  groups: SearchGroup[];
  chips: SearchGroup[];
  notices: SearchNotice[];
  recent: SearchRow[];
}

export function openKey(item: SearchRow): string {
  if (item.kind === 'setting') return JSON.stringify([item.hostId, item.id, item.agentId, item.title]);
  return JSON.stringify([item.kind, item.hostId, item.id]);
}

export function recentStrings(value: string, limit: number): string[] {
  try {
    const rows = JSON.parse(value) as string[];
    if (Array.isArray(rows)) return rows.filter((row: string) => typeof row === 'string' && row.trim() !== '').slice(0, limit);
  } catch {
    return [];
  }
  return [];
}

export function rememberRecent(value: string, items: string[], limit: number): string {
  return JSON.stringify([value].concat(items.filter((item: string) => item !== value)).slice(0, limit));
}

export function searchIndex(input: SearchInput): SearchIndex {
  const reads = new Map<string, SearchRead>();
  for (const read of input.reads) reads.set(read.hostId, read);
  const hosts = new Set(input.hosts.map(h => h.id));
  const sessions = input.sessions.filter(s => hosts.has(s.hostId) && s.archivedAt === undefined &&
    reads.get(s.hostId)?.sessions !== 'unsupported');
  const bots = input.bots.filter(b => hosts.has(b.hostId) && reads.get(b.hostId)?.bots !== 'unsupported');
  const artifacts = input.artifacts.filter(a => hosts.has(a.hostId) && a.deletedAt === undefined &&
    reads.get(a.hostId)?.artifacts !== 'unsupported');
  const routines = input.routines.filter(r => hosts.has(r.hostId) && reads.get(r.hostId)?.routines !== 'unsupported');
  const unique = new Map<string, SearchProject>();
  for (const project of input.projects) {
    if (hosts.has(project.hostId) && reads.get(project.hostId)?.projects !== 'unsupported') {
      unique.set(JSON.stringify([project.hostId, project.path]), project);
    }
  }
  for (const s of sessions) {
    if (!s.projectPath || s.scratch || reads.get(s.hostId)?.projects === 'unsupported') continue;
    const key = JSON.stringify([s.hostId, s.projectPath]);
    if (!unique.has(key)) unique.set(key, { hostId: s.hostId, path: s.projectPath, name: s.projectName });
  }
  return { input, catalog: new SearchCatalog(sessions, artifacts, routines, null),
    sessions, bots, projects: Array.from(unique.values()) };
}

// The cache stores raw ids. The live search and session lists use host-qualified ids.
export function savedHit(fullId: string, thread: SessionThread, query: string): SearchHit | undefined {
  const matches = findInLoadedEntries(thread.entries, query);
  if (!matches.length) return undefined;
  const text = thread.entries.find(entry => entry.id === matches[0])?.text ?? '';
  const at = text.toLowerCase().indexOf(query.trim().split(/\s+/)[0].toLowerCase());
  const from = Math.max(0, at - 40);
  const to = Math.min(text.length, at + query.length + 80);
  return { sessionId: fullId, entryId: matches[0], pos: -1, matches: matches.length,
    snippet: (from ? '…' : '') + text.slice(from, to).replace(/\n/g, ' ') + (to < text.length ? '…' : '') };
}

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');
}

function includesWords(value: string, words: string[]): boolean {
  const text = fold(value);
  return words.every(w => text.includes(w));
}

function sessionRow(s: SessionSummary, hit?: SearchHit): SearchRow {
  return { kind: 'session', hostId: s.hostId, id: s.id, title: s.title, time: s.updatedAt, hit,
    detail: s.scratch ? '' : [s.projectName, s.branch].filter((v: string | undefined) => !!v).join(' · '),
    agentId: s.agentId, agentName: s.agentName };
}

function byTime(a: SearchRow, b: SearchRow): number {
  return (a.time ?? 0) === (b.time ?? 0) ? openKey(a).localeCompare(openKey(b)) : (b.time ?? 0) - (a.time ?? 0);
}

function group(scope: SearchScope, rows: SearchRow[]): SearchGroup {
  return { scope, rows, total: rows.length };
}

function applies(scope: SearchScope, area: SearchScope): boolean {
  if (scope === 'all' || scope === area) return true;
  if (area === 'all') return scope !== 'settings';
  if (scope === 'library') return area === 'artifacts' || area === 'routines';
  if (scope === 'conversations') return area === 'sessions' || area === 'bots';
  return area === 'conversations' && (scope === 'bots' || scope === 'sessions');
}

function notices(input: SearchInput, options: SearchOptions, scope: SearchScope): SearchNotice[] {
  const out: SearchNotice[] = [];
  if (input.unreadable) out.push({ name: '', scope: 'all', state: 'failed' });
  for (const host of input.hosts) {
    if (options.project && host.id !== options.project.hostId) continue;
    const read = input.reads.find(r => r.hostId === host.id);
    const add = (area: SearchScope, state?: SearchLoad | Pending): void => {
      if (!state || state === 'unsupported' || state === 'ready' || !applies(scope, area)) return;
      out.push({ hostId: host.id, name: host.name, scope: area, state });
    };
    const signal = host.signal ?? (host.connection === 'offline' ? 'offline' : 'connected');
    if (signal !== 'connected') {
      add('all', signal === 'connecting' || signal === 'reconnecting' ? 'loading' : 'offline');
    } else {
      add('sessions', read?.sessions);
      add('bots', read?.bots);
      add('projects', read?.projects);
      add('artifacts', read?.artifacts);
      add('routines', read?.routines);
    }
    if (conversationQueryReady(options.query)) {
      const reply = options.replies.find(r => r.hostId === host.id);
      if (signal === 'connected' || reply?.state === 'failed') add('conversations', reply?.state);
    }
  }
  return out;
}

export function searchPage(index: SearchIndex, options: SearchOptions): SearchDisplay {
  const input = index.input;
  const query = options.query.trim();
  const words = fold(query).split(/\s+/).filter(w => w.length > 0);
  const project = options.project;
  const scope = project ? 'sessions' : options.scope;
  const found = index.catalog.find(query);
  const notes = notices(input, options, scope);
  if (!query && !project && !options.opened.length) {
    const recent = found.sessions.slice(0, 4).map(s => sessionRow(s));
    return { state: recent.length ? 'results' : notes.length ? notes[0].state : 'empty',
      groups: [], chips: [], notices: notes, recent };
  }
  const library: SearchRow[] = [];
  for (const a of found.artifacts) {
    library.push({ kind: 'artifact', hostId: a.hostId, id: a.id, title: a.title,
      revision: input.reads.find(read => read.hostId === a.hostId)?.revision,
      time: a.updatedAt, detail: a.scratch ? '' : a.project });
  }
  for (const r of found.routines) {
    const stopped = r.enabled === false || r.state === 'off' || r.state === 'paused';
    const next = stopped || r.state === 'done' ? undefined : r.nextRunAt;
    library.push({ kind: 'routine', hostId: r.hostId, id: r.id, title: r.name, routineStopped: stopped,
      time: typeof next === 'number' && next > 0 && Number.isFinite(new Date(next).getTime()) ? next : undefined });
  }
  if (!query && !project) {
    const sessions = found.sessions.map(s => sessionRow(s));
    const recent: SearchRow[] = [];
    const available = sessions.concat(library);
    for (const key of options.opened) {
      const item = available.find(row => openKey(row) === key);
      if (item) recent.push(item);
      if (recent.length === 6) break;
    }
    return { state: recent.length || sessions.length ? 'results' : notes.length ? notes[0].state : 'empty',
      recent: recent.length ? recent : sessions.slice(0, 4), groups: [], chips: [], notices: notes };
  }

  const said = new Map<string, SearchHit>();
  for (const reply of options.replies) {
    for (const hit of reply.hits) {
      if (hit.sessionId.startsWith(reply.hostId + '/') && !said.has(hit.sessionId)) said.set(hit.sessionId, hit);
    }
  }
  const sessions: SearchRow[] = [];
  const body: SearchRow[] = [];
  const chats: SearchRow[] = [];
  const bots: SearchRow[] = [];
  const matched = new Set(found.sessions.map(s => s.id));
  for (const s of index.sessions) {
    if (project && (s.hostId !== project.hostId || s.scratch || s.projectPath !== project.path)) continue;
    const hit = said.get(s.id);
    if (hit) body.push(sessionRow(s, hit));
    if (matched.has(s.id)) sessions.push(sessionRow(s));
    else if (hit) sessions.push(sessionRow(s, hit));
  }
  for (const bot of index.bots) {
    const named = includesWords(bot.name, words) || includesWords('@' + bot.handle, words);
    const make = (chatId?: string, hit?: SearchHit): SearchRow => ({
      kind: 'bot', id: bot.id, hostId: bot.hostId, title: bot.name, time: bot.lastWorkAt ?? bot.updatedAt,
      avatar: bot.avatar, chatId, hit, detail: '@' + bot.handle,
    });
    if (named) bots.push(make());
    for (const chat of allBotChats(bot)) {
      if (!chat.sessionId) continue;
      const hit = said.get(bot.hostId + '/' + chat.sessionId);
      if (!hit) continue;
      const item = make(chat.id, hit);
      if (!named) bots.push(item);
      chats.push(item);
      break;
    }
  }
  const ranked = (a: SearchRow, b: SearchRow): number =>
    Number(a.hit !== undefined) - Number(b.hit !== undefined) || byTime(a, b);
  const projects = index.projects.filter(p => includesWords(p.name + ' ' + p.path, words))
    .map((p): SearchRow => ({ kind: 'project', id: p.path, title: p.name, hostId: p.hostId, detail: p.path }));
  const settings = input.settings.filter(s => {
    const harness = s.harnessId ?? s.agentId;
    const aliases = harness ? ' ' + harness + ' ' + harnessSearchAliases(harness).join(' ') : '';
    return includesWords(s.title + ' ' + s.detail + ' ' + (s.agentId ?? '') + aliases, words);
  })
    .map((s): SearchRow => ({ kind: 'setting', id: s.id, hostId: s.hostId, title: s.title,
      detail: s.detail, agentId: s.agentId }));
  const main = [group('bots', bots.sort(ranked)), group('sessions', sessions.sort(ranked)),
    group('projects', projects), group('library', library), group('settings', settings)];
  const extra = [group('conversations', body.concat(chats).sort(byTime)),
    group('artifacts', library.filter(r => r.kind === 'artifact')),
    group('routines', library.filter(r => r.kind === 'routine'))];
  const all = main.concat(extra);
  const shown = scope === 'all' ? main : all.filter(g => g.scope === scope);
  const groups = shown.filter(g => g.total > 0).map((g): SearchGroup => ({
    scope: g.scope, total: g.total, rows: g.rows.slice(0, scope === 'all' ? 5 : options.limit),
  }));
  const chips = [group('all', []), main[1], main[0], main[2], main[3], main[4]].concat(extra)
    .filter(g => g.scope === 'all' || g.scope === scope || g.total > 0);
  return { groups, chips: project ? [] : chips, notices: notes, recent: [],
    state: groups.length ? 'results' : notes.length ? notes[0].state : 'empty' };
}
