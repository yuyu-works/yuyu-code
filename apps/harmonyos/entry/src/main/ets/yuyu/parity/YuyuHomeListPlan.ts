export interface HomeListItem {
  id: string;
  state: 'wait' | 'run' | 'new' | 'read';
  running: number;
  waitingSessions?: number;
}

export interface HomeListStack {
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

function takeRows(rows: HomeListItem[], limit: number): HomeListItem[] {
  const shown = rows.slice(0, limit);
  const firstWait = rows.find(row => row.state === 'wait');
  if (firstWait && !shown.includes(firstWait)) shown.push(firstWait);
  return shown;
}

function stackFor(hidden: HomeListItem[]): HomeListStack | null {
  if (hidden.length === 0) return null;
  const stack: HomeListStack = {
    running: 0, waiting: 0, fresh: 0, marks: hidden.slice(0, 4).map(row => row.id), names: [],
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

// Input is already ordered, with the main chat first. A quiet, oversized Bot
// starts closed but still needs a full preview when opened by hand.
export function homeListPlan(kind: 'bot' | 'project', items: HomeListItem[], max: number = 5,
  short: number = 1): HomeListPlan {
  const largeBot = kind === 'bot' && items.length > max;
  const active = largeBot && items.some(row => row.state !== 'read' || row.running > 0);
  const candidates = active
    ? items.filter((row, index) => index === 0 || row.state !== 'read' || row.running > 0)
    : items;
  const full = takeRows(candidates, max);
  const rest = items.filter(row => !full.includes(row));
  if (rest.length === 1) {
    full.push(rest[0]);
    rest.length = 0;
  }
  const fewer = takeRows(candidates, short);
  const canShorten = full.length > fewer.length && items.length - fewer.length > 1;
  const plan: HomeListPlan = {
    full: full.map(row => row.id), fullStack: stackFor(rest), canShorten,
    short: canShorten ? fewer.map(row => row.id) : null,
    shortStack: canShorten ? stackFor(items.filter(row => !fewer.includes(row))) : null,
  };
  if (kind === 'bot') plan.opensByItself = !largeBot || active;
  return plan;
}
