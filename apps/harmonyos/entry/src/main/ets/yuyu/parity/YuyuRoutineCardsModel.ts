import {
  isBatchSafePermission, isRunActive, isRunFailed, markdownPlainText, permissionFitsLine, permissionNotice,
  permissionTarget, routineActivity, routineRunTime,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { Routine, RoutineRun } from '../../../../../../yuyu_kit/src/main/ets/index';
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

// permissionNotice includes noticeAllowsOnce and also checks that the preview was not cut.
// Its current policy rules out URLs. Do not substitute a different option when Allow once is absent.
export function routineQuickTarget(items: NeedItem[], pending: PendingSessionAskState | undefined): string {
  if (items.length !== 1 || !pending || pending.failure || pending.loading || pending.answeredHere ||
    pending.requests.length !== 1) return '';
  const item = items[0];
  const request = item.request;
  if (!item.hostOnline || !request || request.asks || request.id !== pending.requests[0].id ||
    request.kind !== 'permission' || !isBatchSafePermission(request, item.kind === 'bot_work')) return '';
  const permission = request.entry?.permission;
  if (!permission || permission.resolvedOptionId !== undefined || !permissionFitsLine(permission)) return '';
  const target = permissionTarget(permission);
  if (target.kind !== 'command' && target.kind !== 'url') return '';
  return permissionNotice(permission, '', false).allowOnce ? target.text : '';
}

export function routineUnread(routine: Routine): number {
  // The computer includes failed and timed-out runs in ended.
  return routine.unseen.ended;
}

export function routineSource(card: RoutineCard, history: RoutineRun[], needs: NeedItem[], quick: boolean): RoutineCardSource {
  const routine = card.routine;
  const ended = history.filter(run => !isRunActive(run.status) && run.routineId === routine.id);
  const latest = routine.lastRun;
  const last = latest ? ended.find(run => run.id === latest.id) ?? latest : ended[0];
  let failures = 0;
  if (last && isRunFailed(last.status)) {
    failures = 1;
    if (ended[0]?.id === last.id) {
      for (let i = 1; i < ended.length && isRunFailed(ended[i].status); i++) failures++;
    }
  }
  const since = routine.activeRun?.status === 'waiting' ? needs[0]?.askedAt ?? routineActivity(routine).since :
    last?.endedAt ?? (last ? routineRunTime(last) : undefined);
  return { card, last, needs, quick, since, failures, identity: '' };
}

function itemFor(source: RoutineCardSource): RoutineListItem {
  const r = source.card.routine;
  const asks: RoutineAsk[] = source.needs.map((): RoutineAsk => source.quick ? 'quick' : 'look');
  return {
    host: r.hostId, id: r.id, name: r.name, state: r.state === 'done' ? 'done' : !r.enabled ? 'off' : r.state,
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

export function resultLine(text: string): string {
  return markdownPlainText(text.trim().split(/\r?\n/, 1)[0]).trim().split('\n', 1)[0];
}

export function routineClock(ms: number, language: string, hour24: boolean): string {
  const date = new Date(ms);
  const h = date.getHours();
  const minutes = ':' + String(date.getMinutes()).padStart(2, '0');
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
