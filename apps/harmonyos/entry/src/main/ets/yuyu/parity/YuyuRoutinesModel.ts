import { isRunFailed, routineActivity } from '../../../../../../yuyu_kit/src/main/ets/index';
import type { Routine, RoutineRun } from '../../../../../../yuyu_kit/src/main/ets/index';
import type { NeedItem } from '../../state/RequestStore';

export interface RoutineComputer {
  id: string;
  name: string;
  online: boolean;
  loaded: boolean;
  error: string;
}

export interface RoutineSupport {
  hostId: string;
  missing: string[];
}

export type RoutineAction = 'run' | 'toggle' | 'duplicate' | 'delete';

export interface RoutineCard {
  routine: Routine;
  host: RoutineComputer;
  key: string;
  sessionId: string;
  need?: NeedItem;
  actions: RoutineAction[];
  canRun: boolean;
  history: boolean;
}

export interface RoutineNote {
  host: RoutineComputer;
  state: 'offline' | 'failed' | 'reading' | 'unsupported';
}

export interface RoutinesView {
  rows: RoutineCard[];
  selected: string;
  filters: RoutineComputer[];
  total: number;
  notes: RoutineNote[];
  percents: number[];
  addComputer: boolean;
  canCreate: boolean;
  empty: boolean;
}

function rank(routine: Routine): number {
  switch (routineActivity(routine).kind) {
    case 'waiting': return 0;
    case 'running':
    case 'starting':
    case 'queued': return 2;
    case 'off':
    case 'done': return 4;
    default:
      if (!routine.enabled) return 4;
      return routine.lastRun && isRunFailed(routine.lastRun.status) ? 1 : 3;
  }
}

function compareCards(a: RoutineCard, b: RoutineCard): number {
  const left = a.routine;
  const right = b.routine;
  const order = rank(left) - rank(right);
  if (order !== 0) return order;
  const first = left.nextRunAt ?? Number.MAX_VALUE;
  const second = right.nextRunAt ?? Number.MAX_VALUE;
  if (first !== second) return first - second;
  return left.name.localeCompare(right.name) || (a.key < b.key ? -1 : (a.key === b.key ? 0 : 1));
}

// The base routines API shipped list, create and update together. No separate write flags are advertised.
export function canCopyRoutine(loaded: boolean, missing: string[]): boolean {
  return loaded && !missing.includes('routines.list') && !missing.includes('routines.create') &&
    !missing.includes('routines.update');
}

function routineCard(
  host: RoutineComputer, routine: Routine, missing: string[], needs: NeedItem[],
): RoutineCard {
  const actions: RoutineAction[] = [];
  if (!missing.includes('routines.runNow')) actions.push('run');
  if (!missing.includes('routines.update')) actions.push('toggle');
  if (canCopyRoutine(host.loaded && !host.error, missing)) actions.push('duplicate');
  if (!missing.includes('routines.delete')) actions.push('delete');
  const session = routine.activeRun?.sessionId ?? '';
  const sessionId = session && !session.startsWith(host.id + '/') ? host.id + '/' + session : session;
  const need = sessionId && routine.activeRun?.status === 'waiting' && !missing.includes('sessions.requests') ?
    needs.find((item: NeedItem): boolean => item.hostId === host.id && item.sessionId === sessionId) : undefined;
  return {
    routine, host, key: host.id.length + ':' + host.id + routine.id, sessionId, need, actions,
    canRun: host.online && !routine.activeRun && actions.includes('run'),
    history: !missing.includes('routines.runs'),
  };
}

export function routinesView(
  hosts: RoutineComputer[], routines: Routine[], selection: string, support: RoutineSupport[],
  needs: NeedItem[] = [], hostsUnread: boolean = false,
): RoutinesView {
  const cards: RoutineCard[] = [];
  const filters: RoutineComputer[] = [];
  const notes: RoutineNote[] = [];
  const creators: string[] = [];
  for (const host of hosts) {
    const missing = support.find((s: RoutineSupport): boolean => s.hostId === host.id)?.missing ?? [];
    if (missing.includes('routines.list')) {
      notes.push({ host, state: 'unsupported' });
      continue;
    }
    if (!host.online) notes.push({ host, state: 'offline' });
    else if (host.error) notes.push({ host, state: 'failed' });
    else if (!host.loaded) notes.push({ host, state: 'reading' });
    if (host.online && !missing.includes('routines.create')) creators.push(host.id);
    const items = routines.filter((r: Routine): boolean => r.hostId === host.id);
    if (items.length > 0) filters.push(host);
    for (const item of items) cards.push(routineCard(host, item, missing, needs));
  }
  const selected = filters.length > 1 && filters.some((h: RoutineComputer): boolean => h.id === selection) ?
    selection : '';
  const rows = cards.filter((row: RoutineCard): boolean => !selected || row.host.id === selected).sort(compareCards);
  const percents: number[] = [];
  if (rows.some((row: RoutineCard): boolean => row.routine.pausePercent !== undefined)) {
    for (const row of rows) {
      const percent = row.routine.pausePercent ?? 90;
      if (!percents.includes(percent)) percents.push(percent);
    }
    percents.sort((a: number, b: number): number => a - b);
  }
  return {
    rows, selected, total: cards.length, filters: filters.length > 1 ? filters : [], percents,
    notes: notes.filter((note: RoutineNote): boolean => !selected || note.host.id === selected),
    addComputer: !hostsUnread && hosts.length === 0,
    canCreate: selected ? creators.includes(selected) : creators.length > 0,
    empty: !hostsUnread && hosts.length > 0 && cards.length === 0 && notes.length === 0,
  };
}

export interface RoutineMark {
  id: string;
  status: string;
}

// History arrives newest first. Until then the list already carries the active and last run.
export function routineStrip(routine: Routine, history: RoutineRun[]): RoutineMark[] {
  const runs: RoutineRun[] = history.slice(0, 22);
  if (!runs.length) {
    if (routine.activeRun) runs.push(routine.activeRun);
    if (routine.lastRun && routine.lastRun.id !== routine.activeRun?.id) runs.push(routine.lastRun);
  }
  const marks = runs.reverse().map((run: RoutineRun): RoutineMark => ({ id: run.id, status: run.status }));
  if (routine.enabled && routine.state !== 'off' && routine.state !== 'done' && routine.nextRunAt !== undefined) {
    marks.push({ id: '', status: 'next' });
  }
  return marks;
}
