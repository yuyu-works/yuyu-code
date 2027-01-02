export interface HomeListItem {
  id: string;
  state: 'wait' | 'run' | 'new' | 'read';
  running: number;
  waitingSessions?: number;
}

export interface HomeListStack {
  more: number;
  running: number;
  waiting: number;
  fresh: number;
  // IDs, so the caller can resolve the current marks and localized titles.
  marks: string[];
  names: string[];
}

export interface HomeListPlan {
  opensByItself?: boolean;
  full: string[];
  fullStack: HomeListStack | null;
  canShorten: boolean;
  short: string[] | null;
  shortStack: HomeListStack | null;
}

function isActiveRow(row: HomeListItem): boolean {
  return row.state !== 'read' || row.running > 0;
}

function takeRows(rows: ReadonlyArray<HomeListItem>, limit: number): HomeListItem[] {
  const shown = rows.slice(0, limit);
  const firstWait = rows.find((row: HomeListItem): boolean => row.state === 'wait');
  if (firstWait && !shown.some((row: HomeListItem): boolean => row.state === 'wait')) shown.push(firstWait);
  return shown;
}

function stackFor(items: ReadonlyArray<HomeListItem>, shown: ReadonlyArray<HomeListItem>,
  all: number): HomeListStack | null {
  const more = all - shown.length;
  if (more <= 0) return null;
  const hidden = items.filter((row: HomeListItem): boolean => !shown.includes(row));
  const stack: HomeListStack = {
    more, running: 0, waiting: 0, fresh: 0, marks: hidden.slice(0, 4).map((row: HomeListItem): string => row.id),
    names: [],
  };
  for (const row of hidden) {
    stack.running += row.running;
    if (row.state === 'wait') stack.waiting += row.waitingSessions ?? 1;
    if (row.state === 'new') stack.fresh++;
  }
  if (stack.running + stack.waiting + stack.fresh === 0) {
    stack.names = stack.marks.slice(0, 3);
  }
  return stack;
}

// Input is already ordered, with the main chat first. Total is the full group count
// including chats not yet loaded from the computer.
export function homeListPlan(kind: 'bot' | 'project', items: ReadonlyArray<HomeListItem>, max: number = 5,
  short: number = 1, total?: number): HomeListPlan {
  const limit = Math.max(1, max);
  const all = Math.max(total ?? items.length, items.length);
  let full = takeRows(items, limit);
  if (all === items.length && items.length - full.length === 1) full = items.slice();
  const fewer = takeRows(items, Math.max(1, short));
  const canShorten = full.length > fewer.length && all - fewer.length > 1;
  const plan: HomeListPlan = {
    full: full.map((row: HomeListItem): string => row.id),
    fullStack: stackFor(items, full, all),
    canShorten,
    short: canShorten ? fewer.map((row: HomeListItem): string => row.id) : null,
    shortStack: canShorten ? stackFor(items, fewer, all) : null,
  };
  if (kind === 'bot') plan.opensByItself = all <= limit || items.some(isActiveRow);
  return plan;
}
