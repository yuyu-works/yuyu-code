import {
  isBatchSafePermission, isRunActive, isRunFailed, markdownPlainText, mcpToolOfTitle, permissionFitsLine, permissionNotice,
  permissionTarget, routineActivity, routineOwedWait, routineRunTime, waitingOpenRequests,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { HostSummary, PermissionRequest, Routine, RoutineRun, SessionSummary, ThreadEntry } from '../../../../../../yuyu_kit/src/main/ets/index';
import { routineDay, routineListPlan } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineListPlan';
import type {
  RoutineAsk, RoutineListItem, RoutineListRow,
} from '../../../../../../yuyu_kit/src/main/ets/model/RoutineListPlan';
import type { NeedItem, PendingSessionAskState } from '../../state/RequestStore';
import { routineCardWords } from './YuyuRoutineCards';
import type { RoutineCard, RoutinesView } from './YuyuRoutinesModel';

export interface RoutineCardSource {
  card: RoutineCard;
  needs: NeedItem[];
  last?: RoutineRun;
  result?: RoutineResult;
  since?: number;
  failures: number;
  quick: boolean;
  identity: string;
}

export interface RoutineCardEntry {
  section: string;
  first: boolean;
  source: RoutineCardSource;
  row: RoutineListRow;
}

export interface RoutineCardList {
  on: number;
  next?: number;
  entries: RoutineCardEntry[];
}

function structuredInput(input: string): boolean {
  const raw = input.trim();
  if (!raw.startsWith('{') && !raw.startsWith('[')) return false;
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

// An ampersand can start another job, except as part of a redirection.
function singleCommand(command: string): boolean {
  return !/[\r\n]|(^|[^<>])&(?!>)/.test(command);
}

// A pending command has no output yet. Only one wrapper around an exact echo is safe.
function commandEcho(text: string, command: string): boolean {
  let body = text.trim();
  if (body === command || body === '$ ' + command) return true;
  if (body.startsWith('```')) {
    const fence = /^```[\w.+-]*[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(body);
    if (!fence) return false;
    body = fence[1].trim();
  } else if (body.startsWith('`') && body.endsWith('`')) {
    body = body.slice(1, -1).trim();
  }
  return body === command || body === '$ ' + command;
}

// permissionNotice includes noticeAllowsOnce and also checks that the preview was not cut.
// Its current policy rules out URLs. Do not substitute a different option when Allow once is absent.
export function routineQuickTarget(items: NeedItem[], pending: PendingSessionAskState | undefined,
  showPrevious: boolean = false): string {
  if (items.length !== 1 || !pending || pending.failure !== undefined ||
    (pending.loading && !showPrevious) || pending.answeredHere ||
    pending.requests.length !== 1) return '';
  const item = items[0];
  const request = item.request;
  if (!item.hostOnline || !request || request.asks || request.id !== pending.requests[0].id ||
    request.kind !== 'permission' || !isBatchSafePermission(request, item.kind === 'bot_work')) return '';
  const permission = request.entry?.permission;
  if (!permission || permission.resolvedOptionId !== undefined || !permissionFitsLine(permission)) return '';
  const allows = permission.options.filter(option => option.kind === 'allow_once');
  if (allows.length !== 1 || allows[0].takesNote) return '';
  const target = permissionTarget(permission);
  if (target.kind !== 'command' && target.kind !== 'url') return '';
  if (permission.hasOtherContent || pending.requests[0].entry?.permission?.hasOtherContent ||
    permission.commandInput || permission.mcpTool || permission.displayMcpTool || permission.diff || permission.diffs?.length ||
    permission.texts?.some(part => part.access !== undefined || target.kind !== 'command' ||
      !commandEcho(part.text, target.text.trim())) ||
    permission.title.split(',').every(name => mcpToolOfTitle(name) !== undefined)) return '';
  if (target.kind === 'url') return permissionNotice(permission, '', false).allowOnce ? target.text : '';
  const command = target.text.trim();
  if (!singleCommand(command) || structuredInput(permission.rawInput ?? command)) return '';
  const trimmed: PermissionRequest = { ...permission, command };
  return permissionNotice(trimmed, '', false).allowOnce ? command : '';
}

export function routineUnread(routine: Routine): number {
  // The computer includes failed and timed-out runs in ended.
  return routine.unseen.ended;
}

export interface RoutineResult {
  runId: string;
  sample: string;
  line: string;
}

function summarizeRun(run: RoutineRun, cached?: RoutineResult): RoutineResult {
  const raw = isRunFailed(run.status) ? run.error?.message || run.output : run.output;
  const sample = resultSample(raw ?? '');
  if (cached && cached.runId === run.id && cached.sample === sample) return cached;
  return { runId: run.id, sample, line: resultLine(sample) };
}

export function routineSource(card: RoutineCard, history: RoutineRun[], needs: NeedItem[], quick: boolean,
  cached?: RoutineResult): RoutineCardSource {
  const routine = card.routine;
  const latest = routine.lastRun;
  const first = history.findIndex(run => run.routineId === routine.id && !isRunActive(run.status));
  const head = first < 0 ? undefined : history[first];
  const last = !latest || head?.id === latest.id ? head :
    history.find(run => run.id === latest.id && run.routineId === routine.id && !isRunActive(run.status)) ?? latest;
  let failures = 0;
  if (last && isRunFailed(last.status)) {
    failures = 1;
    if (head?.id === last.id) {
      for (let i = first + 1; i < history.length; i++) {
        const run = history[i];
        if (run.routineId !== routine.id || run.status === 'skipped' || isRunActive(run.status)) continue;
        if (!isRunFailed(run.status)) break;
        failures++;
      }
    }
  }
  const result = last && (last.status === 'succeeded' || isRunFailed(last.status)) ? summarizeRun(last, cached) : undefined;
  const since = routine.activeRun?.status === 'waiting' ? needs[0]?.askedAt ?? routineActivity(routine).since :
    last?.endedAt ?? (last ? routineRunTime(last) : undefined);
  return { card, last, result, needs, quick, since, failures, identity: '' };
}

function itemFor(source: RoutineCardSource): RoutineListItem {
  const r = source.card.routine;
  const asks: RoutineAsk[] = source.needs.map((): RoutineAsk => source.quick ? 'quick' : 'look');
  const state = routineOwedWait(r) !== undefined ? 'owed' : r.state === 'done' ? 'done' : !r.enabled ? 'off' : r.state;
  return {
    host: r.hostId, id: r.id, name: r.name, state,
    active: r.activeRun?.status, last: source.last?.status, next: r.nextRunAt, resumes: r.pause?.resetsAt,
    since: source.since, unseen: routineUnread(r), asks,
  };
}

export function routineCardList(view: RoutinesView, sources: RoutineCardSource[], now: number): RoutineCardList {
  const byId = new Map<string, RoutineCardSource>();
  for (const source of sources) byId.set(source.card.key, source);
  const hosts = view.filters.length ? view.filters : view.rows.slice(0, 1).map(row => row.host);
  const plan = routineListPlan(hosts, sources.map(itemFor), now);
  const entries: RoutineCardEntry[] = [];
  for (const section of plan.sections) {
    let first = true;
    for (const row of section.rows) {
      const source = byId.get(row.host.length + ':' + row.host + row.id);
      if (!source) continue;
      entries.push({ section: section.key, first, row, source });
      first = false;
    }
  }
  return { on: plan.on, next: plan.next, entries };
}

// Runs may contain 64 KB. Keep only a short prefix, without splitting a surrogate pair.
function resultSample(text: string): string {
  return text.slice(0, 512).replace(/[\uD800-\uDBFF]$/, '');
}

export function resultLine(text: string): string {
  return markdownPlainText(resultSample(text)).trim().split(/\r?\n/, 1)[0].trim();
}

export function routineClock(ms: number, language: string, hour24: boolean): string {
  const date = new Date(ms);
  return routineWallClock(date.getHours(), date.getMinutes(), language, hour24);
}

// Weekly examples are wall times. A date conversion could shift the hour on a DST boundary.
export function routineWallClock(h: number, minute: number, language: string, hour24: boolean): string {
  const minutes = ':' + String(minute).padStart(2, '0');
  if (hour24) return String(h).padStart(2, '0') + minutes;
  const time = String(h % 12 || 12) + minutes;
  return language === 'zh-CN' ? (h < 12 ? '上午' : '下午') + time : time + (h < 12 ? ' AM' : ' PM');
}

export function routineDate(ms: number, language: string): string {
  const date = new Date(ms);
  const month = date.getMonth();
  if (language === 'zh-CN') return String(month + 1) + '月' + date.getDate() + '日';
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return names[month] + ' ' + date.getDate();
}

export function routineHeading(list: RoutineCardList, now: number, language: string, hour24: boolean): string {
  const words = routineCardWords(language);
  if (!list.on) return words.noneOn;
  const count = words.on.replace('{n}', String(list.on));
  if (list.next === undefined) return count;
  const day = routineDay(list.next, now);
  const label = day === 'tomorrow' ? (language === 'zh-CN' ? words.tomorrow : 'tomorrow') : routineDate(list.next, language);
  const suffix = day === 'today' ? words.next : words.nextDay.replace('{day}', label);
  return count + suffix.replace('{time}', routineClock(list.next, language, hour24));
}

export function routineElapsed(ms: number, language: string): string {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return language === 'zh-CN' ? '不到 1 分钟' : '<1 min';
  if (minutes < 60) return String(minutes) + (language === 'zh-CN' ? ' 分钟' : ' min');
  return String(Math.floor(minutes / 60)) + (language === 'zh-CN' ? ' 小时' : ' h');
}

export const routineScenes: string[] = [
  'two', 'long', 'dark', 'four', 'longname', 'asks', 'asksd', 'once', 'only', 'off', 'bones', 'broken',
  'empty', 'nohost', 'bot', 'states',
];

export function routineGalleryTime(): number {
  return new Date(2026, 11, 24, 14, 33).getTime();
}

export interface RoutineGallery {
  hosts: HostSummary[];
  routines: Routine[];
  needs: NeedItem[];
  failures: RoutineRun[];
  sessions: SessionSummary[];
}

function exampleHost(studio: boolean, offline: boolean, zh: boolean): HostSummary {
  return {
    id: studio ? 'studio' : 'mac', name: studio ? (zh ? '工作室' : 'Studio') : 'MacBook Pro',
    platform: studio ? 'linux' : 'darwin', version: '', connection: offline ? 'offline' : 'direct',
    latencyMs: null, addresses: [], activeSessions: 0, needsYouCount: 0, pairedAt: 0,
  };
}

function exampleRun(id: string, status: string, minutes: number): RoutineRun {
  const at = routineGalleryTime() - minutes * 60000;
  return {
    id: id + String(minutes), sessionId: id, routineId: id, trigger: 'schedule', count: 1, status, startedAt: at,
    endedAt: isRunActive(status) ? undefined : at + 1000, workingMs: 0, changedFiles: [], seen: false,
  };
}

function exampleRoutine(id: string, name: string, minutes: number, fresh: number, output: string): Routine {
  const now = routineGalleryTime();
  const last = exampleRun(id, 'succeeded', 30);
  last.output = output;
  return {
    id, name, hostId: 'mac', enabled: true, state: 'on', prompt: '', agentId: 'claude-code',
    options: [], scope: { level: 'read', web: false }, timeLimitMinutes: 60,
    trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 30, from: now } },
    nextRunAt: now + minutes * 60000, unseen: { ended: fresh, failed: 0 }, sessions: 4, lastRun: last,
    createdAt: now, updatedAt: now, checkedThrough: now, pausePercent: 90,
  };
}

function exampleAsk(id: string, name: string, minutes: number, data: RoutineGallery, zh: boolean): void {
  const row = exampleRoutine(id, name, 90, 0, '');
  row.activeRun = exampleRun(id, 'waiting', minutes);
  data.routines.push(row);
  const askedAt = routineGalleryTime() - minutes * 60000;
  const entries: ThreadEntry[] = [];
  for (let i = 0; i < (id === 'many' ? 3 : 1); i++) {
    const key = id + String(i);
    if (id === 'question') {
      entries.push({ kind: 'question', id: key, createdAt: askedAt, question: {
        requestId: key, sessionId: id, selectedIds: [], submitted: false, choices: [], multiSelect: false,
        prompt: zh ? '3 个旧接口没人用了，要不要一起删掉？' : 'Remove the three unused endpoints?',
      } });
    } else {
      entries.push({ kind: 'permission', id: key, createdAt: askedAt, permission: {
        requestId: key, sessionId: id, title: 'Run', summary: '', actionKind: 'execute', toolKind: 'execute',
        command: id === 'destroy' ? 'git push origin --delete old/checkout' : 'pnpm up --latest',
        risk: id === 'destroy' ? 'destructive' : 'safe',
        options: [
          { optionId: 'yes', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
          { optionId: 'no', label: 'Deny', kind: 'reject_once', tone: 'danger' },
        ],
      } });
    }
  }
  for (const request of waitingOpenRequests(entries)) {
    data.needs.push({
      request, id: request.id, sessionId: 'mac/' + id, kind: 'routine_run', askedAt, title: name,
      hostId: 'mac', hostName: 'MacBook Pro', hostPlatform: 'darwin', hostOnline: true,
      folder: '', projectName: '', agentIds: [row.agentId],
    });
  }
}

export function routineGallery(scene: string, language: string): RoutineGallery {
  const zh = language === 'zh-CN';
  const data: RoutineGallery = { hosts: [], routines: [], needs: [], failures: [], sessions: [] };
  if (scene === 'nohost') return data;
  data.hosts.push(exampleHost(false, false, zh));
  if (scene === 'empty' || scene === 'bones' || scene === 'broken') return data;
  const rows = data.routines;
  const bot = zh ? '发版协调' : 'Release coordinator';
  const release = exampleRoutine('release', zh ? '发版' : 'Release', 2, 4,
    zh ? '测试版装了 41 台，没有新的崩溃。' : '41 beta installs and no new crashes.');
  release.botId = bot;
  const patrol = exampleRoutine('patrol', zh ? '统筹巡检' : 'Check pull requests', 15, 4,
    zh ? '合了 3 个 PR，派出 2 件活，都在跑。' : 'Merged 3 pull requests and assigned 2 jobs.');
  patrol.botId = bot;
  rows.push(release, patrol);
  if (scene === 'bot') return data;
  const loop = exampleRoutine('loop', zh ? '议题闭环' : 'Issue follow-up', 60, 0, '');
  loop.activeRun = exampleRun('loop', 'running', 6);
  loop.botId = 'Loop';
  data.sessions.push({
    id: 'mac/loop', hostId: 'mac', hostName: 'MacBook Pro', origin: 'routine', title: loop.name,
    projectName: '', projectPath: '', agentId: loop.agentId, agentName: 'Codex', model: '', effort: 'medium',
    permissionMode: 'default', phase: 'running', pendingRequestCount: 0, contextPercent: 0, unread: false,
    updatedAt: routineGalleryTime(), routine: { routineId: loop.id, runId: loop.activeRun.id, trigger: 'schedule' },
    activity: { title: '', detail: zh ? '正在看 #1866 的检查结果' : 'Checking results for #1866', toolKind: 'other' },
  });
  const monitor = exampleRoutine('monitor', zh ? '监工' : 'Monitor', 7, 9,
    zh ? '9 个会话都在跑，都没停。' : 'All nine sessions are running.');
  monitor.agentId = 'codex';
  monitor.trigger.schedule = { kind: 'every', minutes: 15, from: routineGalleryTime() };
  rows.push(loop, monitor);
  if (scene === 'four') return data;
  if (scene === 'longname') {
    release.name = zh ? '每天汇总所有项目的发版进度和待处理的回归问题' : 'Review every release and outstanding regression';
  }
  if (scene === 'asks' || scene === 'asksd') {
    exampleAsk('question', zh ? '接口文档整理' : 'API docs', 12, data, zh);
    exampleAsk('destroy', zh ? '清理旧分支' : 'Clean up branches', 60, data, zh);
    exampleAsk('many', zh ? '官网巡检' : 'Website check', 120, data, zh);
  } else if (scene !== 'off' && scene !== 'only' && scene !== 'once' && scene !== 'states') {
    exampleAsk('deps', zh ? '依赖检查' : 'Dependencies', 300, data, zh);
    if (scene !== 'long') {
      const failed = exampleRoutine('docs', zh ? '文档链接检查' : 'Check docs links', 70, 1, '');
      failed.agentId = 'codex';
      failed.unseen.failed = 1;
      for (const offset of [30, 60, 90]) {
        const run = exampleRun('docs', 'failed', offset);
        run.error = { message: zh ? '连不上文档站：502 Bad Gateway' : 'Docs site returned 502 Bad Gateway' };
        data.failures.push(run);
      }
      failed.lastRun = data.failures[0];
      rows.push(failed);
    }
  }
  const paused = exampleRoutine('support', zh ? '客服问题归类' : 'Classify support tickets', 40, 0, '');
  paused.state = 'paused';
  paused.pause = { agentId: paused.agentId, window: '5h', usedPercent: 92, resetsAt: routineGalleryTime() + 127 * 60000 };
  const tests = exampleRoutine('night', zh ? '夜间测试' : 'Nightly tests', 687, 0,
    zh ? '1284 条全过，没有新毛病。' : 'All 1284 checks passed.');
  tests.trigger.schedule = { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '02:00' };
  if (scene !== 'only') {
    data.hosts.push(exampleHost(true, scene === 'off', zh));
    paused.hostId = 'studio';
    tests.hostId = 'studio';
    rows.push(paused, tests);
  }
  const summary = exampleRoutine('day', zh ? '收工小结' : 'Daily recap', 237, 0,
    zh ? '昨天合了 31 个改动，3 件留到今天。' : '31 changes merged, 3 remaining.');
  summary.trigger.schedule = { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '18:30' };
  const week = exampleRoutine('week', zh ? '每周回顾' : 'Weekly recap', 1647, 0, '');
  week.trigger.schedule = { kind: 'weekly', days: [5], time: '18:00' };
  week.lastRun = undefined;
  const off = exampleRoutine('off', zh ? '更新日志草稿' : 'Draft release notes', 0, 0,
    zh ? '草稿写好了，新增 6 条。' : 'Drafted six entries.');
  off.enabled = false;
  off.state = 'off';
  off.nextRunAt = undefined;
  if (off.lastRun) off.lastRun.endedAt = routineGalleryTime() - 3 * 86400000;
  rows.push(summary, week, off);
  if (scene === 'once' || scene === 'states') {
    const once = exampleRoutine('once', zh ? '发布提醒' : 'Release reminder', 0, 1, zh ? '已发送。' : 'Sent.');
    once.trigger.schedule = { kind: 'once', at: '2026-12-24T09:30' };
    once.enabled = false;
    once.state = 'done';
    once.nextRunAt = undefined;
    const owed = exampleRoutine('owed', zh ? '检查今日用量' : 'Check usage', 0, 0, '');
    owed.state = 'paused';
    owed.waiting = 'plan_limit';
    owed.lastRun = undefined;
    owed.nextRunAt = undefined;
    rows.push(once, owed);
  }
  if (scene === 'states') {
    for (const status of ['queued', 'starting']) {
      const row = exampleRoutine(status, status === 'queued' ? 'CI' : 'QA', 90, 0, '');
      row.activeRun = exampleRun(status, status, 1);
      rows.push(row);
    }
    rows.push(exampleRoutine('later', zh ? '月报' : 'Monthly report', 7200, 0, ''));
    paused.pause = { agentId: paused.agentId, window: '5h' };
  }
  return data;
}
