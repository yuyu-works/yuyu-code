import type { TaskSummary, TaskStepSummary, TaskSummaryEdge } from './WorkflowModels';
import type { TaskFlowPoint } from './TaskFlowLayout';

export interface OverviewFlowNode {
  id: string;
  step: TaskStepSummary;
  x: number;
  y: number;
  width: number;
  height: number;
  column: number;
  lane: number;
  compactDot: boolean;
}

export interface OverviewFlowEdge {
  id: string;
  from: string;
  to: string;
  back: boolean;
  went: boolean;
  join: boolean;
  points: TaskFlowPoint[];
  label?: string;
  labelCenter?: TaskFlowPoint;
}

export interface OverviewFlowSummaryLayout {
  hasTopology: boolean;
  width: number;
  height: number;
  nodes: OverviewFlowNode[];
  edges: OverviewFlowEdge[];
}

interface SummaryArc {
  source: TaskSummaryEdge;
  from: OverviewFlowNode;
  to: OverviewFlowNode;
  back: boolean;
  top?: boolean;
  track?: number;
}

export function estimatedOverviewTextWidth(text: string, size: number): number {
  let width = 0;
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code >= 0x2e80 && code <= 0xffef) width += size * 1.05;
    else if (/[A-Z]/.test(char)) width += size * 0.72;
    else if (' .,ilItfrj/'.includes(char)) width += size * 0.42;
    else width += size * 0.64;
  }
  return width;
}

function summaryWidth(
  step: TaskStepSummary, compact: boolean, round: (n: number) => string, waiting: string,
  secondary?: (s: TaskStepSummary) => string,
): number {
  const state = step.state;
  const icon = state === 'running' ? 16 : (state === 'done' || state === 'error' ? 15 : 0);
  const titleWidth = estimatedOverviewTextWidth(step.displayName?.trim() || step.name, compact ? 12 : 12.5);
  const roundWidth = step.rounds > 1 ? 5 + estimatedOverviewTextWidth(round(step.rounds), 10.5) : 0;
  if (compact) {
    const extra = state === 'needs_you' ? 5 + estimatedOverviewTextWidth(waiting, 10.5) : roundWidth;
    return Math.max(48, Math.ceil(24 + icon + titleWidth + extra));
  }
  const caption = secondary?.(step) ?? (state === 'needs_you' ? waiting : '');
  const marker = step.agentId && state !== 'not_reached' ? 15 : 0;
  const bottom = state === 'not_reached' && step.mode !== 'review' ? 0 : estimatedOverviewTextWidth(caption, 11) + marker;
  return Math.max(112, Math.ceil(26 + Math.max(icon + titleWidth + roundWidth, bottom)));
}

function routeSummaryArc(
  arc: SummaryArc, id: string, join: boolean, compact: boolean, gap: number,
  top: number, bottom: number, limit: number,
): OverviewFlowEdge {
  const from = arc.from;
  const to = arc.to;
  const taken = Math.max(0, arc.source.taken ?? 0);
  const edge: OverviewFlowEdge = {
    id, from: from.id, to: to.id, join, back: arc.back, points: [], went: taken > 0,
  };
  if (arc.track === undefined) {
    const start: TaskFlowPoint = { x: from.x + from.width, y: from.y + from.height / 2 };
    const end: TaskFlowPoint = { x: to.x, y: to.y + to.height / 2 };
    const mid = from.column + 1 === to.column ? (start.x + end.x) / 2 : end.x - gap / 2;
    if (from.step.state === 'done' && to.step.state !== 'not_reached') edge.went = true;
    edge.points = start.y === end.y ? [start, end] : [start, { x: mid, y: start.y }, { x: mid, y: end.y }, end];
    return edge;
  }

  const offset = (compact ? 8 : 13) + arc.track * (compact ? 11 : 18);
  const rail = arc.top ? top - offset : bottom + offset;
  const outX = arc.back ? from.x + from.width / 2 : from.x + from.width + gap * 0.35;
  const inX = arc.back ? to.x + to.width / 2 : to.x - gap * 0.35;
  if (arc.back) {
    edge.points = [
      { x: outX, y: from.y + (arc.top ? 0 : from.height) }, { x: outX, y: rail },
      { x: inX, y: rail }, { x: inX, y: to.y + (arc.top ? 0 : to.height) },
    ];
  } else {
    const startY = from.y + from.height * 0.32;
    const endY = to.y + to.height * 0.32;
    edge.points = [
      { x: from.x + from.width, y: startY }, { x: outX, y: startY }, { x: outX, y: rail },
      { x: inX, y: rail }, { x: inX, y: endY }, { x: to.x, y: endY },
    ];
  }
  if (!compact) {
    const count = arc.back && taken ? ' ' + taken + '/' + (arc.source.limit ?? limit) : '';
    edge.label = (arc.source.label?.trim() || arc.source.outcome) + count;
    edge.labelCenter = { x: (outX + inX) / 2, y: rail };
  }
  return edge;
}

/** Build the entire row from the summary alone. Missing edges mean flat progress on an older host. */
export function computeOverviewFlowSummaryLayout(
  task: TaskSummary, mode: 'compact' | 'expanded', maxCompactWidth?: number,
  roundLabel: (n: number) => string = (n: number): string => 'R' + n, waitingLabel: string = 'Needs review',
  secondaryLabel?: (step: TaskStepSummary) => string,
): OverviewFlowSummaryLayout {
  const compact = mode === 'compact';
  const height = compact ? 24 : 44;
  const gap = compact ? 16 : 24;
  const pitch = height + (compact ? 6 : 8);
  const result: OverviewFlowSummaryLayout = { hasTopology: task.edges !== undefined, width: 0, height: 0, nodes: [], edges: [] };
  const steps = task.steps.slice(0, 30);
  if (!steps.length) return result;
  const lookup = new Map<string, OverviewFlowNode>();
  let x = 2;
  for (const step of steps) {
    const width = summaryWidth(step, compact, roundLabel, waitingLabel, secondaryLabel);
    const node: OverviewFlowNode = {
      id: step.id, step, x, y: 2, width, height, column: result.nodes.length, lane: 0, compactDot: false,
    };
    if (lookup.has(step.id)) continue;
    result.nodes.push(node);
    lookup.set(step.id, node);
    x += width + (compact ? 6 : 8);
  }
  if (!task.edges) {
    result.width = x - (compact ? 6 : 8) + 2;
    result.height = height + 4;
    return result;
  }

  const counts = new Map<string, number>();
  const parents = new Map<string, OverviewFlowNode[]>();
  const arcs: SummaryArc[] = [];
  for (const source of task.edges) {
    const from = lookup.get(source.from);
    const count = counts.get(source.from) ?? 0;
    if (!from || count >= 8) continue;
    counts.set(source.from, count + 1);
    const targets: OverviewFlowNode[] = [];
    for (const key of source.to) {
      const target = lookup.get(key);
      if (target) targets.push(target);
      if (targets.length === 12) break;
    }
    const back = source.back === true || targets.some((n: OverviewFlowNode): boolean => n.column <= from.column);
    if (back && compact && !source.taken) continue;
    for (const to of targets) {
      if (back && from.column < to.column) continue;
      if (!back) {
        const entries = parents.get(to.id) ?? [];
        entries.push(from);
        parents.set(to.id, entries);
      }
      arcs.push({ source, from, to, back });
    }
  }

  const columns: OverviewFlowNode[][] = [];
  let previous = -1;
  let maxLanes = 1;
  for (const node of result.nodes) {
    const incoming = parents.get(node.id) ?? [];
    let parent = -1;
    for (const source of incoming) parent = Math.max(parent, source.column);
    const column = (parent >= 0 ? parent : previous) + 1;
    while (columns.length <= column) columns.push([]);
    node.column = column;
    node.lane = columns[column].length;
    columns[column].push(node);
    maxLanes = Math.max(maxLanes, columns[column].length);
    previous = column;
  }

  const placeColumns = (): void => {
    let cursor = 2;
    for (const column of columns) {
      let width = height;
      for (const n of column) width = Math.max(width, n.compactDot ? height : n.width);
      for (const n of column) {
        n.width = n.compactDot ? height : width;
        n.x = cursor + (width - n.width) / 2;
        const incoming = parents.get(n.id) ?? [];
        n.y = column.length === 1 && incoming.length === 1
          ? incoming[0].y : ((maxLanes - column.length) / 2 + n.lane) * pitch;
      }
      cursor += width + gap;
    }
    result.width = cursor - gap + 2;
  };
  placeColumns();
  if (compact && maxCompactWidth !== undefined && result.width > maxCompactWidth) {
    const completed = result.nodes.filter((n: OverviewFlowNode): boolean => n.step.state === 'done');
    const future = result.nodes.filter((n: OverviewFlowNode): boolean => n.step.state === 'not_reached').reverse();
    for (const n of completed.concat(future)) {
      if (result.width <= maxCompactWidth) break;
      n.compactDot = true;
      placeColumns();
    }
  }

  let upper = 0;
  let lower = 0;
  for (const arc of arcs) {
    if (arc.back) {
      arc.top = maxLanes > 1 && arc.from.y < 1 && arc.to.y < 1;
      arc.track = arc.top ? upper++ : lower++;
      continue;
    }
    const line = arc.from.y + height / 2;
    for (let c = arc.from.column + 1; c < arc.to.column; c++) {
      if (columns[c].some((n: OverviewFlowNode): boolean => line >= n.y - 4 && line <= n.y + height + 4)) {
        arc.top = true;
        arc.track = upper++;
        break;
      }
    }
  }
  const room = (count: number): number => count === 0 ? 0 : (compact ? 12 : 20) + (count - 1) * (compact ? 11 : 18);
  const top = 2 + room(upper);
  const bottom = top + (maxLanes - 1) * pitch + height;
  for (const n of result.nodes) n.y += top;
  result.height = bottom + room(lower) + 2;
  for (const arc of arcs) {
    const join = !arc.back && (parents.get(arc.to.id)?.length ?? 0) > 1;
    const id = arc.from.id + '/' + arc.to.id + '/' + result.edges.length;
    result.edges.push(routeSummaryArc(arc, id, join, compact, gap, top, bottom, task.sendBackLimit ?? 3));
  }
  return result;
}
