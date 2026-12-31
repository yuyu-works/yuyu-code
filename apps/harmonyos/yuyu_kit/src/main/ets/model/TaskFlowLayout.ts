// Pure DAG/stage flowchart layout engine and step-facts calculator,
// ported 1:1 from Kettu for iOS TaskFlowLayout.swift & TaskFlowchart.swift (TaskStepFacts).
// Pure ArkTS-strict TypeScript with zero Node/DOM globals.

import { estimatedOverviewTextWidth } from './OverviewFlowSummaryLayout';
import {
  isWorkflowBackArrow,
  workflowStepIndex,
} from './WorkflowModels';
import type {
  RoundState,
  RoundView,
  StepPick,
  StepState,
  TaskEnd,
  TaskViewSummary,
  WaitingView,
  WorkflowDefinition,
  WorkflowOutcome,
  WorkflowStep,
} from './WorkflowModels';

export const TASK_FLOW_WIDE: number = 232;
export const TASK_FLOW_NARROW: number = 180;
export const TASK_FLOW_END_SIZE: number = 28;
export const TASK_FLOW_STUB: number = 30;
export const TASK_FLOW_BACK_LABEL_WIDTH: number = 140;
export const TASK_FLOW_BACK_LABEL_GAP: number = 7;
export const TASK_FLOW_BACK_LABEL_SPACING: number = 4;

const COL_GAP: number = 16;
const LANE_GAP: number = 14;
const SLOT_GAP: number = 14;

/** The sizes that differ between charts. */
export interface TaskFlowMetrics {
  columnGap?: number;
  sideLabelWidth?: number;
  /** A step alone in its row, one of several side by side, and an end beside another. */
  wide: number;
  narrow: number;
  endWidth: number;
  /** Between rows one arrow joins, between the last one and the end, and where arrows branch or meet. */
  rowGap: number;
  endGap: number;
  busGap: number;
  /** An end's height, and the room under it for its word. */
  endSize: number;
  endFoot: number;
  /** From the rows to the first lane. */
  laneStart: number;
  /** How far above its step's bottom an arrow back leaves, and under the other's top it arrives. */
  backOut: number;
  backIn: number;
  /** The lines an arrow back's words take. */
  backLines: number;
  /** How wide those are on a lane that has its side to itself; 0 keeps them beside it. */
  laneLabel: number;
  /** Beside a step an outcome ends the task from: the stub, the circle and the words. */
  outRoom: number;
  /** The rows' left edge and top, and the room at the right and under the chart. */
  left: number;
  top: number;
  pad: number;
}

/** A chart that fills its page. */
export const TASK_FLOW_METRICS: TaskFlowMetrics = {
  wide: TASK_FLOW_WIDE,
  narrow: TASK_FLOW_NARROW,
  endWidth: TASK_FLOW_WIDE,
  rowGap: 22,
  endGap: 22,
  busGap: 44,
  endSize: TASK_FLOW_END_SIZE,
  endFoot: 20,
  laneStart: 18,
  backOut: 32,
  backIn: 32,
  backLines: 1,
  laneLabel: 0,
  outRoom: TASK_FLOW_STUB + TASK_FLOW_END_SIZE + 90,
  left: 28,
  top: 10,
  pad: 12,
};

/**
 * A chart on a card of a workflow's page. With `ends` it starts at the conversation the workflow
 * came from and leads back to it.
 */
export function taskFlowPageMetrics(ends: boolean): TaskFlowMetrics {
  return {
    wide: 242,
    narrow: TASK_FLOW_NARROW,
    endWidth: 164,
    rowGap: 26,
    endGap: ends ? 18 : 26,
    busGap: 48,
    endSize: ends ? 36 : TASK_FLOW_END_SIZE,
    endFoot: ends ? 0 : 20,
    laneStart: 34,
    backOut: 30,
    backIn: 20,
    backLines: 2,
    laneLabel: 62,
    outRoom: 88,
    left: 24,
    top: ends ? 74 : 20,
    pad: 16,
  };
}

export interface TaskFlowPoint {
  x: number;
  y: number;
}

export interface TaskFlowNodeBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  row: number;
}

export interface TaskFlowOut {
  id: string;
  from: string;
  outcomes: string[];
  end: TaskEnd;
  start: TaskFlowPoint;
  center: TaskFlowPoint;
}

export interface TaskFlowEndBox {
  end: TaskEnd;
  x: number;
  y: number;
}

export interface TaskFlowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TaskFlowEdge {
  sideLabelWidth?: number;
  id: string;
  from: string;
  outcomes: string[];
  to: string;
  back: boolean;
  points: TaskFlowPoint[];
  label: TaskFlowPoint;
  rightLane: boolean;
  join: boolean;
  labelLines?: number;
  labelCompact?: boolean;
  /** How wide the words are that stand on the arrow's own lane; none when they are beside it. */
  laneLabel?: number;
}

export function taskFlowBackLabelHeight(lines: number): number {
  return lines <= 1 ? 20 : 38;
}

export function taskFlowEdgeLabelRect(edge: TaskFlowEdge): TaskFlowRect {
  if (edge.laneLabel !== undefined) {
    const tall = taskFlowBackLabelHeight(edge.labelLines ?? 1);
    return { x: edge.label.x - edge.laneLabel / 2, y: edge.label.y - tall / 2, width: edge.laneLabel, height: tall };
  }
  const width = edge.sideLabelWidth ?? TASK_FLOW_BACK_LABEL_WIDTH;
  if (!edge.back) {
    return {
      x: edge.label.x - width / 2,
      y: edge.label.y - 9,
      width: width,
      height: 18,
    };
  }
  const height = taskFlowBackLabelHeight(edge.labelLines ?? 1);
  const x = edge.rightLane
    ? edge.label.x + TASK_FLOW_BACK_LABEL_GAP
    : edge.label.x - TASK_FLOW_BACK_LABEL_GAP - width;
  return {
    x,
    y: edge.label.y - height / 2,
    width: width,
    height,
  };
}

interface BackLabelSpan {
  edgeIndex: number;
  minY: number;
  maxY: number;
  idealY: number;
  xMin: number;
  xMax: number;
  lines: number;
}

interface YInterval {
  lo: number;
  hi: number;
}

function findNonOverlappingCenter(
  minY: number,
  maxY: number,
  idealY: number,
  height: number,
  xMin: number,
  xMax: number,
  placed: TaskFlowRect[],
  spacing: number,
): number | undefined {
  const halfH = height / 2;
  const lo = minY + halfH;
  const hi = maxY - halfH;
  const forbidden: YInterval[] = [];
  for (let i = 0; i < placed.length; i++) {
    const r = placed[i];
    if (xMin < r.x + r.width && xMax > r.x) {
      forbidden.push({ lo: r.y - spacing - halfH, hi: r.y + r.height + spacing + halfH });
    }
  }
  forbidden.sort((a: YInterval, b: YInterval): number => a.lo - b.lo);
  const merged: YInterval[] = [];
  for (let i = 0; i < forbidden.length; i++) {
    const iv = forbidden[i];
    if (merged.length > 0 && iv.lo < merged[merged.length - 1].hi) {
      if (iv.hi > merged[merged.length - 1].hi) {
        merged[merged.length - 1].hi = iv.hi;
      }
    } else {
      merged.push({ lo: iv.lo, hi: iv.hi });
    }
  }

  // Short segment (e.g. self-loop shorter than one label): accept midpoint only if clear.
  if (lo > hi) {
    for (let i = 0; i < merged.length; i++) {
      if (merged[i].lo < idealY && idealY < merged[i].hi) return undefined;
    }
    return idealY;
  }

  const clamped = Math.min(Math.max(idealY, lo), hi);
  for (let i = 0; i < merged.length; i++) {
    const iv = merged[i];
    if (iv.lo < clamped && clamped < iv.hi) {
      // Blocked: shift down first, then up if down runs past the line's bottom end.
      if (iv.hi <= hi) return iv.hi;
      if (iv.lo >= lo) return iv.lo;
      return undefined;
    }
  }
  return clamped;
}

function overlapAmountY(centerY: number, height: number, xMin: number, xMax: number, placed: TaskFlowRect[]): number {
  const top = centerY - height / 2;
  const bottom = centerY + height / 2;
  let total = 0;
  for (let i = 0; i < placed.length; i++) {
    const r = placed[i];
    if (xMin < r.x + r.width && xMax > r.x) {
      const ov = Math.min(bottom, r.y + r.height) - Math.max(top, r.y);
      if (ov > 0) total += ov;
    }
  }
  return total;
}

interface PlacedLabel {
  edgeIndex: number;
  y: number;
  lines: number;
  compact: boolean;
}

interface LabelPass {
  labels: PlacedLabel[];
  /** None of them lies over another. */
  clear: boolean;
}

function placeBackLabels(order: BackLabelSpan[], short: boolean): LabelPass {
  const placed: TaskFlowRect[] = [];
  const labels: PlacedLabel[] = [];
  let clear = true;
  for (let i = 0; i < order.length; i++) {
    const sp = order[i];
    let lines = short ? 1 : sp.lines;
    let compact = short && sp.lines > 1;
    const centerOf = (): number | undefined => findNonOverlappingCenter(
      sp.minY, sp.maxY, sp.idealY, taskFlowBackLabelHeight(lines), sp.xMin, sp.xMax, placed, TASK_FLOW_BACK_LABEL_SPACING,
    );
    let chosen = centerOf();
    if (chosen === undefined && lines > 1) {
      lines = 1;
      compact = true;
      chosen = centerOf();
    }
    const height = taskFlowBackLabelHeight(lines);
    let y = chosen ?? sp.idealY;
    if (chosen === undefined) {
      // No room without collision inside the line's endpoints: pick the least crowded spot and shorten.
      clear = false;
      compact = true;
      const lo = sp.minY + height / 2;
      const hi = sp.maxY - height / 2;
      if (lo <= hi) {
        const candidates: number[] = [Math.min(Math.max(sp.idealY, lo), hi), lo, hi];
        y = candidates[0];
        let bestOverlap = overlapAmountY(y, height, sp.xMin, sp.xMax, placed);
        for (let c = 1; c < candidates.length; c++) {
          const overlap = overlapAmountY(candidates[c], height, sp.xMin, sp.xMax, placed);
          if (overlap < bestOverlap) {
            bestOverlap = overlap;
            y = candidates[c];
          }
        }
      }
    }
    labels.push({ edgeIndex: sp.edgeIndex, y, lines, compact });
    placed.push({ x: sp.xMin, y: y - height / 2, width: sp.xMax - sp.xMin, height });
  }
  return { labels, clear };
}

function separateBackLabels(edges: TaskFlowEdge[], spans: BackLabelSpan[]): void {
  if (spans.length <= 1) return;
  const order = spans.slice().sort((a: BackLabelSpan, b: BackLabelSpan): number => {
    const da = a.maxY - a.minY;
    const db = b.maxY - b.minY;
    if (da !== db) return da - db;
    return a.edgeIndex - b.edgeIndex;
  });
  let pass = placeBackLabels(order, false);
  if (!pass.clear) {
    const short = placeBackLabels(order, true);
    if (short.clear) pass = short;
  }
  for (let i = 0; i < pass.labels.length; i++) {
    const label = pass.labels[i];
    const edge = edges[label.edgeIndex];
    edge.label = { x: edge.label.x, y: label.y };
    edge.labelLines = label.lines;
    edge.labelCompact = label.compact;
  }
}

export interface TaskFlowLayoutResult {
  width: number;
  height: number;
  nodes: TaskFlowNodeBox[];
  ends: TaskFlowEndBox[];
  edges: TaskFlowEdge[];
  outs: TaskFlowOut[];
}

export function taskFlowEndKey(end: TaskEnd): string {
  return `end:${end}`;
}

interface BackRef {
  from: string;
  outcome: string;
  to: string;
}

interface ForwardWay {
  key: string;
  names: string[];
  targets: string[];
  end?: TaskEnd;
}

function assignRows(workflow: WorkflowDefinition): Map<string, number> {
  const rows = new Map<string, number>();
  for (let index = 0; index < workflow.steps.length; index++) {
    const step = workflow.steps[index];
    let maxFromRow = -1;
    for (let i = 0; i < index; i++) {
      const other = workflow.steps[i];
      let leadsHere = false;
      for (let j = 0; j < other.outcomes.length; j++) {
        const outcome = other.outcomes[j];
        if (!isWorkflowBackArrow(workflow, other.id, outcome) && outcome.to.includes(step.id)) {
          leadsHere = true;
          break;
        }
      }
      if (leadsHere) {
        const r = rows.get(other.id) ?? 0;
        if (r > maxFromRow) maxFromRow = r;
      }
    }
    if (maxFromRow >= 0) {
      rows.set(step.id, maxFromRow + 1);
    } else {
      const previous = index === 0 ? -1 : (rows.get(workflow.steps[index - 1].id) ?? 0);
      rows.set(step.id, previous + 1);
    }
  }
  return rows;
}

/** The steps by when they run, from first to last; those at the same time share a place. */
export function workflowPlaces(workflow: WorkflowDefinition): WorkflowStep[][] {
  const rows = assignRows(workflow);
  const places: WorkflowStep[][] = [];
  for (let i = 0; i < workflow.steps.length; i++) {
    const row = rows.get(workflow.steps[i].id) ?? 0;
    while (places.length <= row) places.push([]);
    places[row].push(workflow.steps[i]);
  }
  return places;
}

export type TaskFlowLabel = (from: string, outcomes: string[], back: boolean) => string;

/** Use the full-size layout when it fits, otherwise keep three parallel columns legible on phones. */
export function adaptiveTaskFlowMetrics(
  availableWidth: number, workflow: WorkflowDefinition, edgeLabel?: TaskFlowLabel,
): TaskFlowMetrics {
  const standard = computeTaskFlowLayout(workflow, (): number => 40, TASK_FLOW_METRICS, edgeLabel);
  if (standard.width <= availableWidth) return TASK_FLOW_METRICS;
  const tablet = availableWidth >= 460;
  let columns = 1;
  for (const place of workflowPlaces(workflow)) columns = Math.max(columns, place.length);
  const side = standard.edges.some((e: TaskFlowEdge): boolean => e.back) ? (tablet ? 150 : 140) : 28;
  const columnGap = tablet ? 12 : 8;
  const space = Math.floor((availableWidth - side - (columns - 1) * columnGap) / columns);
  const narrow = Math.min(TASK_FLOW_NARROW, Math.max(104, space));
  const wide = Math.min(TASK_FLOW_WIDE, Math.max(152, narrow + 44));
  return {
    wide, narrow, columnGap, sideLabelWidth: 96, endWidth: narrow, rowGap: tablet ? 20 : 18,
    endGap: 18, busGap: tablet ? 36 : 32, endSize: TASK_FLOW_END_SIZE, endFoot: 20,
    laneStart: tablet ? 14 : 12, backOut: tablet ? 18 : 14, backIn: tablet ? 18 : 14,
    backLines: 1, laneLabel: 0, outRoom: 88, left: tablet ? 14 : 10, top: 10, pad: tablet ? 10 : 8,
  };
}

export function computeTaskFlowLayout(
  workflow: WorkflowDefinition,
  heightForStep: (stepId: string) => number,
  metrics: TaskFlowMetrics = TASK_FLOW_METRICS,
  edgeLabel?: TaskFlowLabel,
): TaskFlowLayoutResult {
  const colGap = metrics.columnGap ?? COL_GAP;
  const labelWidth = (from: string, names: string[], back: boolean): number => {
    const cap = metrics.sideLabelWidth ?? TASK_FLOW_BACK_LABEL_WIDTH;
    if (!edgeLabel) return cap;
    return Math.min(cap, Math.ceil(estimatedOverviewTextWidth(edgeLabel(from, names, back), 10)) + 12);
  };
  if (workflow.steps.length === 0) {
    return { width: metrics.wide + metrics.pad * 2, height: 120, nodes: [], ends: [], edges: [], outs: [] };
  }

  const rows = assignRows(workflow);
  let maxRow = 0;
  rows.forEach((r: number): void => {
    if (r > maxRow) maxRow = r;
  });
  const rowCount = maxRow + 1;

  const byRow: string[][] = [];
  for (let r = 0; r < rowCount; r++) byRow.push([]);
  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    const r = rows.get(step.id) ?? 0;
    byRow[r].push(step.id);
  }

  const isEarlyEnd = (stepId: string, outcome: WorkflowOutcome): boolean => {
    return outcome.end !== undefined && (rows.get(stepId) ?? 0) < rowCount - 1;
  };

  const endCandidates: TaskEnd[] = ['done', 'dropped'];
  const ends: TaskEnd[] = [];
  for (let ei = 0; ei < endCandidates.length; ei++) {
    const end = endCandidates[ei];
    let used = false;
    for (let si = 0; si < workflow.steps.length && !used; si++) {
      const step = workflow.steps[si];
      for (let oi = 0; oi < step.outcomes.length; oi++) {
        const outcome = step.outcomes[oi];
        if (outcome.end === end && !isEarlyEnd(step.id, outcome)) {
          used = true;
          break;
        }
      }
    }
    if (used) ends.push(end);
  }

  const countForwardWays = (step: WorkflowStep): number => {
    const keys = new Set<string>();
    for (let oi = 0; oi < step.outcomes.length; oi++) {
      const outcome = step.outcomes[oi];
      if (isWorkflowBackArrow(workflow, step.id, outcome) || isEarlyEnd(step.id, outcome)) continue;
      const targets = outcome.end !== undefined ? [taskFlowEndKey(outcome.end)] : outcome.to;
      keys.add(targets.join('|'));
    }
    return keys.size;
  };

  const nodeWidthOf = (count: number): number => (count > 1 ? metrics.narrow : metrics.wide);
  const rowWidthOf = (count: number, w: number): number => count * w + Math.max(0, count - 1) * colGap;

  let rowsWidth = Math.max(metrics.wide, rowWidthOf(ends.length, metrics.endWidth));
  for (let r = 0; r < byRow.length; r++) {
    const rw = rowWidthOf(byRow[r].length, nodeWidthOf(byRow[r].length));
    if (rw > rowsWidth) rowsWidth = rw;
  }

  const rowHeights: number[] = [];
  for (let r = 0; r < byRow.length; r++) {
    let maxH = 64;
    for (let i = 0; i < byRow[r].length; i++) {
      const h = heightForStep(byRow[r][i]);
      if (h > maxH) maxH = h;
    }
    rowHeights.push(maxH);
  }

  const stepById = new Map<string, WorkflowStep>();
  for (let i = 0; i < workflow.steps.length; i++) {
    stepById.set(workflow.steps[i].id, workflow.steps[i]);
  }

  const gapBelow = (row: number): number => {
    const here = byRow[row];
    const nextCount = row + 1 < rowCount ? byRow[row + 1].length : Math.max(1, ends.length);
    let ways = 0;
    if (here.length === 1) {
      const st = stepById.get(here[0]);
      ways = st !== undefined ? countForwardWays(st) : 0;
    }
    const straight = here.length === 1 && nextCount === 1 && ways <= 1;
    return !straight ? metrics.busGap : row + 1 < rowCount ? metrics.rowGap : metrics.endGap;
  };

  // Arrows back
  const backs: BackRef[] = [];
  for (let si = 0; si < workflow.steps.length; si++) {
    const step = workflow.steps[si];
    for (let oi = 0; oi < step.outcomes.length; oi++) {
      const outcome = step.outcomes[oi];
      if (!isWorkflowBackArrow(workflow, step.id, outcome)) continue;
      for (let ti = 0; ti < outcome.to.length; ti++) {
        backs.push({ from: step.id, outcome: outcome.name, to: outcome.to[ti] });
      }
    }
  }

  const rowOf = (id: string): string[] => byRow[rows.get(id) ?? 0];
  const isLeftmost = (id: string): boolean => {
    const r = rowOf(id);
    return r.length > 1 && r[0] === id;
  };
  const isRightmost = (id: string): boolean => {
    const r = rowOf(id);
    return r.length > 0 && r[r.length - 1] === id;
  };
  const spanOf = (b: BackRef): number => (rows.get(b.from) ?? 0) - (rows.get(b.to) ?? 0);

  backs.sort((a: BackRef, b: BackRef): number => spanOf(a) - spanOf(b));
  const leftLane: BackRef[] = [];
  const rightLane: BackRef[] = [];
  for (let i = 0; i < backs.length; i++) {
    if (isLeftmost(backs[i].to)) {
      leftLane.push(backs[i]);
    } else {
      rightLane.push(backs[i]);
    }
  }

  /** The width of the words on a lane that has its side to itself and is long enough for them. */
  const onLane = (lane: BackRef[]): number | undefined =>
    lane.length === 1 && spanOf(lane[0]) > 0 && metrics.laneLabel > 0 ? metrics.laneLabel : undefined;
  const laneRoom = (lane: BackRef[]): number => {
    if (lane.length === 0) return 0;
    const words = onLane(lane);
    let width = 0;
    for (const arrow of lane) width = Math.max(width, labelWidth(arrow.from, [arrow.outcome], true));
    const side = (lane.length - 1) * LANE_GAP + TASK_FLOW_BACK_LABEL_GAP + width;
    return metrics.laneStart + (words !== undefined ? words / 2 : side);
  };
  const forwardParents = new Map<string, Set<string>>();
  let skipRoom = 0;
  for (const step of workflow.steps) {
    for (const outcome of step.outcomes) {
      if (isWorkflowBackArrow(workflow, step.id, outcome)) continue;
      for (const to of outcome.to) {
        const parents = forwardParents.get(to) ?? new Set<string>();
        parents.add(step.id);
        forwardParents.set(to, parents);
        if ((rows.get(to) ?? 0) > (rows.get(step.id) ?? 0) + 1) {
          skipRoom = Math.max(skipRoom, labelWidth(step.id, [outcome.name], false) + 12);
        }
      }
    }
  }
  const originX = Math.max(metrics.left, metrics.pad + Math.max(skipRoom, laneRoom(leftLane)));

  const rowTops: number[] = [metrics.top];
  for (let r = 0; r < rowCount; r++) {
    rowTops.push(rowTops[r] + rowHeights[r] + gapBelow(r));
  }

  const centredX = (count: number, index: number, w: number): number => {
    return originX + (rowsWidth - rowWidthOf(count, w)) / 2 + index * (w + colGap);
  };

  const nodes: TaskFlowNodeBox[] = [];
  const box = new Map<string, TaskFlowNodeBox>();
  for (let r = 0; r < byRow.length; r++) {
    const ids = byRow[r];
    const w = nodeWidthOf(ids.length);
    for (let i = 0; i < ids.length; i++) {
      let continuation: TaskFlowNodeBox | undefined = undefined;
      const parents = forwardParents.get(ids[i]);
      if (ids.length === 1 && parents?.size === 1) {
        const parent = box.get(Array.from(parents)[0]);
        if (parent && Math.abs(parent.x + parent.width / 2 - (originX + rowsWidth / 2)) > 1) continuation = parent;
      }
      const node: TaskFlowNodeBox = {
        id: ids[i],
        x: continuation?.x ?? centredX(ids.length, i, w),
        y: rowTops[r],
        width: continuation?.width ?? w,
        height: rowHeights[r],
        row: r,
      };
      nodes.push(node);
      box.set(node.id, node);
    }
  }

  const endTop = rowTops[rowCount];
  const endBoxes: TaskFlowEndBox[] = [];
  for (let i = 0; i < ends.length; i++) {
    endBoxes.push({
      end: ends[i],
      x: centredX(ends.length, i, metrics.endWidth) + metrics.endWidth / 2,
      y: endTop + metrics.endSize / 2,
    });
  }

  const rightEdge = originX + rowsWidth;
  const laneX = (onRight: boolean, index: number): number => {
    return onRight
      ? rightEdge + metrics.laneStart + index * LANE_GAP
      : originX - metrics.laneStart - index * LANE_GAP;
  };

  const edges: TaskFlowEdge[] = [];
  const outs: TaskFlowOut[] = [];
  const incoming = new Map<string, number>();

  // Forward edges & early-end stubs
  for (let si = 0; si < workflow.steps.length; si++) {
    const step = workflow.steps[si];
    const from = box.get(step.id);
    if (from === undefined) continue;

    const ways: ForwardWay[] = [];
    const stubs = new Map<TaskEnd, string[]>();
    for (let oi = 0; oi < step.outcomes.length; oi++) {
      const outcome = step.outcomes[oi];
      if (isWorkflowBackArrow(workflow, step.id, outcome)) continue;
      if (outcome.end !== undefined && (rows.get(step.id) ?? 0) < rowCount - 1) {
        const list = stubs.get(outcome.end) ?? [];
        list.push(outcome.name);
        stubs.set(outcome.end, list);
        continue;
      }
      const targets = outcome.end !== undefined ? [taskFlowEndKey(outcome.end)] : outcome.to;
      const key = targets.join('|');
      let foundIdx = -1;
      for (let wi = 0; wi < ways.length; wi++) {
        if (ways[wi].key === key) {
          foundIdx = wi;
          break;
        }
      }
      if (foundIdx >= 0) {
        ways[foundIdx].names.push(outcome.name);
      } else {
        ways.push({ key, names: [outcome.name], targets: targets.slice(), end: outcome.end });
      }
    }

    let stubIdx = 0;
    for (let ei = 0; ei < endCandidates.length; ei++) {
      const end = endCandidates[ei];
      const names = stubs.get(end);
      if (names === undefined) continue;
      const y = from.y + from.height / 2 + stubIdx * (TASK_FLOW_END_SIZE + 24);
      const start: TaskFlowPoint = { x: from.x + from.width, y };
      outs.push({
        id: `${step.id}/out/${end}`,
        from: step.id,
        outcomes: names,
        end,
        start,
        center: { x: start.x + TASK_FLOW_STUB + TASK_FLOW_END_SIZE / 2, y },
      });
      stubIdx++;
    }

    const bottom = from.y + from.height;
    const below = gapBelow(from.row);
    for (let j = 0; j < ways.length; j++) {
      const way = ways[j];
      const exitX = from.x + from.width * (j + 1) / (ways.length + 1);
      const bus = bottom + below / 2 + (j - (ways.length - 1) / 2) * 6;
      for (let ti = 0; ti < way.targets.length; ti++) {
        const to = way.targets[ti];
        const endBox = way.end !== undefined
          ? endBoxes.find((eb: TaskFlowEndBox): boolean => eb.end === way.end)
          : undefined;
        const target = box.get(to);
        if (endBox === undefined && target === undefined) continue;

        const tx = endBox !== undefined ? endBox.x : (target !== undefined ? target.x + target.width / 2 : 0);
        const ty = endBox !== undefined ? endBox.y - metrics.endSize / 2 : (target !== undefined ? target.y : 0);
        const targetRow = endBox !== undefined ? rowCount : (target !== undefined ? target.row : 0);

        let points: TaskFlowPoint[];
        const skip = targetRow > from.row + 1;
        const blocked = skip && nodes.some((n: TaskFlowNodeBox): boolean => n.row > from.row && n.row < targetRow &&
          n.x - 4 <= exitX && exitX <= n.x + n.width + 4);
        const sideWidth = labelWidth(step.id, way.names, false);
        let skipLabel: TaskFlowPoint | undefined = undefined;
        if (blocked) {
          const lane = originX - 12 - j * 5;
          skipLabel = { x: originX - 8 - sideWidth / 2, y: (bottom + ty) / 2 };
          const before = ty - gapBelow(targetRow - 1) / 2;
          points = [
            { x: exitX, y: bottom },
            { x: exitX, y: bus },
            { x: lane, y: bus },
            { x: lane, y: before },
            { x: tx, y: before },
            { x: tx, y: ty },
          ];
        } else if (skip) {
          const before = ty - gapBelow(targetRow - 1) / 2;
          points = [
            { x: exitX, y: bottom }, { x: exitX, y: before }, { x: tx, y: before }, { x: tx, y: ty },
          ];
        } else if (Math.abs(exitX - tx) < 0.5) {
          points = [{ x: exitX, y: bottom }, { x: tx, y: ty }];
        } else {
          points = [
            { x: exitX, y: bottom },
            { x: exitX, y: bus },
            { x: tx, y: bus },
            { x: tx, y: ty },
          ];
        }

        incoming.set(to, (incoming.get(to) ?? 0) + 1);
        edges.push({
          id: `${step.id}/${way.key}/${to}`,
          from: step.id,
          outcomes: way.names.slice(),
          to,
          back: false,
          points,
          label: skipLabel ?? (ways.length > 1 ? { x: tx, y: ty - 12 } : { x: exitX, y: bottom + 12 }),
          sideLabelWidth: blocked ? sideWidth : undefined,
          rightLane: false,
          join: false,
        });
      }
    }
  }

  for (let i = 0; i < edges.length; i++) {
    edges[i].join = (incoming.get(edges[i].to) ?? 0) > 1;
  }

  // Back arrows on left & right lanes
  const processBackLane = (onRight: boolean, lane: BackRef[]): void => {
    const exits = new Map<string, number>();
    const entries = new Map<string, number>();
    const dir = onRight ? 1 : -1;
    const isOpen = (id: string): boolean => (onRight ? isRightmost(id) : (isLeftmost(id) || rowOf(id).length === 1));
    const sideX = (node: TaskFlowNodeBox): number => (onRight ? node.x + node.width : node.x);

    const spans: BackLabelSpan[] = [];
    for (let index = 0; index < lane.length; index++) {
      const back = lane[index];
      const from = box.get(back.from);
      const to = box.get(back.to);
      if (from === undefined || to === undefined) continue;

      const x = laneX(onRight, index);
      const exit = exits.get(back.from) ?? 0;
      const entry = entries.get(back.to) ?? 0;
      exits.set(back.from, exit + 1);
      entries.set(back.to, entry + 1);

      const outY = from.y + from.height - metrics.backOut - exit * SLOT_GAP;
      const inY = to.y + metrics.backIn + entry * SLOT_GAP;

      const outPts: TaskFlowPoint[] = isOpen(back.from)
        ? [{ x: sideX(from), y: outY }, { x, y: outY }]
        : [
          { x: sideX(from) - dir * (24 + exit * 12), y: from.y + from.height },
          { x: sideX(from) - dir * (24 + exit * 12), y: from.y + from.height + 12 + exit * 6 },
          { x, y: from.y + from.height + 12 + exit * 6 },
        ];

      const intoPts: TaskFlowPoint[] = isOpen(back.to)
        ? [{ x, y: inY }, { x: sideX(to), y: inY }]
        : [
          { x, y: to.y - 12 - entry * 6 },
          { x: sideX(to) - dir * (24 + entry * 12), y: to.y - 12 - entry * 6 },
          { x: sideX(to) - dir * (24 + entry * 12), y: to.y },
        ];

      const low = outPts[outPts.length - 1].y;
      const high = intoPts[0].y;
      const edgeIndex = edges.length;
      const lines = back.outcome.length > 0 ? metrics.backLines : 1;
      const edge: TaskFlowEdge = {
        id: `${back.from}/${back.outcome}/${back.to}/back`,
        from: back.from,
        outcomes: back.outcome.length > 0 ? [back.outcome] : [],
        to: back.to,
        back: true,
        points: outPts.concat(intoPts),
        label: { x, y: (low + high) / 2 },
        rightLane: onRight,
        join: false,
        labelLines: lines,
        labelCompact: false,
        laneLabel: onLane(lane),
        sideLabelWidth: labelWidth(back.from, [back.outcome], true),
      };
      edges.push(edge);
      const xMin = onRight ? x + TASK_FLOW_BACK_LABEL_GAP : x - TASK_FLOW_BACK_LABEL_GAP - TASK_FLOW_BACK_LABEL_WIDTH;
      spans.push({
        edgeIndex,
        minY: Math.min(high, low),
        maxY: Math.max(high, low),
        idealY: (low + high) / 2,
        xMin,
        xMax: xMin + TASK_FLOW_BACK_LABEL_WIDTH,
        lines,
      });
    }
    separateBackLabels(edges, spans);
  };

  processBackLane(false, leftLane);
  processBackLane(true, rightLane);

  const height = ends.length === 0
    ? rowTops[rowCount] - gapBelow(rowCount - 1)
    : endTop + metrics.endSize + metrics.endFoot;
  const outRoom = outs.length === 0 ? 0 : metrics.outRoom;
  let rightExtent = rightEdge + Math.max(laneRoom(rightLane), outRoom);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (e.back && e.rightLane) {
      const r = taskFlowEdgeLabelRect(e);
      if (r.x + r.width > rightExtent) rightExtent = r.x + r.width;
    }
  }
  return {
    width: rightExtent + metrics.pad,
    height: height + metrics.pad,
    nodes,
    ends: endBoxes,
    edges,
    outs,
  };
}

// MARK: TaskStepFacts (1:1 port of TaskFlowchart.swift TaskStepFacts)

const GOING_ROUND_STATES: RoundState[] = ['queued', 'starting', 'working', 'picking', 'reviewing', 'person', 'stuck'];

export interface TaskStepFacts {
  step: WorkflowStep;
  state: StepState;
  round?: RoundView;
  waiting?: WaitingView;
  pick?: StepPick;
  live: boolean;
  sees: boolean;
  seesFirst: boolean;
  reportedBack?: string;
  round2?: number;
  height: number;
}

export function computeTaskStepFacts(view: TaskViewSummary, stepId: string): TaskStepFacts | undefined {
  const workflow = view.fullWorkflow;
  if (workflow === undefined) return undefined;
  const index = workflowStepIndex(workflow, stepId);
  if (index < 0) return undefined;
  const step = workflow.steps[index];

  let state: StepState = 'not_reached';
  let held = false;
  for (let i = 0; i < view.summary.steps.length; i++) {
    if (view.summary.steps[i].id === stepId) {
      state = view.summary.steps[i].state;
      held = view.summary.steps[i].heldByUser !== undefined;
      break;
    }
  }

  const allRounds = view.fullRounds ?? [];
  const stepRounds = allRounds.filter((r: RoundView): boolean => r.stepId === stepId);
  const round = stepRounds.length > 0 ? stepRounds[stepRounds.length - 1] : undefined;
  const waiting = (view.waiting ?? []).find((w: WaitingView): boolean => w.stepId === stepId);

  const currentRound = round !== undefined && round.state !== 'stopped' ? round : undefined;
  const pins = view.pins ?? {};
  const pick: StepPick | undefined = currentRound?.by ?? waiting?.pick?.by ?? pins[stepId] ?? round?.by;
  const live = !held && view.summary.status !== 'cancelled' && stepRounds.some((r: RoundView): boolean =>
    GOING_ROUND_STATES.includes(r.state) && r.heldByUser === undefined);
  const sees = step.youReview && state !== 'done';

  let priorHuman = false;
  for (let i = 0; i < index; i++) {
    const prev = workflow.steps[i];
    if (prev.by === 'you' || prev.youReview) {
      priorHuman = true;
      break;
    }
  }
  const seesFirst = !priorHuman;

  let reportedBack: string | undefined = undefined;
  const said = round?.outcome;
  if (state === 'done' && said !== undefined) {
    const matchedOutcome = step.outcomes.find((o: WorkflowOutcome): boolean => o.name === said);
    if (matchedOutcome !== undefined && isWorkflowBackArrow(workflow, stepId, matchedOutcome)) {
      reportedBack = matchedOutcome.name;
    }
  }

  const round2 = round !== undefined && round.n > 1 && state !== 'done' ? round.n : undefined;
  const height = (sees || round2 !== undefined || reportedBack !== undefined) ? 90 : 64;

  return {
    step,
    state,
    round,
    waiting,
    pick,
    live,
    sees,
    seesFirst,
    reportedBack,
    round2,
    height,
  };
}
