// Pure DAG/stage flowchart layout engine and step-facts calculator,
// ported 1:1 from Kettu for iOS TaskFlowLayout.swift & TaskFlowchart.swift (TaskStepFacts).
// Pure ArkTS-strict TypeScript with zero Node/DOM globals.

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

const COL_GAP: number = 16;
const ROW_GAP: number = 22;
const BUS_GAP: number = 44;
const LANE_START: number = 18;
const LANE_GAP: number = 14;
const LABEL_ROOM: number = 100;
const BACK_INSET: number = 32;
const SLOT_GAP: number = 14;
const PAD: number = 12;
const LEFT_ORIGIN: number = 28;
const TOP_ORIGIN: number = 10;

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

export interface TaskFlowEdge {
  id: string;
  from: string;
  outcomes: string[];
  to: string;
  back: boolean;
  points: TaskFlowPoint[];
  label: TaskFlowPoint;
  rightLane: boolean;
  join: boolean;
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

export function computeTaskFlowLayout(
  workflow: WorkflowDefinition,
  heightForStep: (stepId: string) => number,
): TaskFlowLayoutResult {
  if (workflow.steps.length === 0) {
    return { width: TASK_FLOW_WIDE + PAD * 2, height: 120, nodes: [], ends: [], edges: [], outs: [] };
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

  const nodeWidthOf = (count: number): number => (count > 1 ? TASK_FLOW_NARROW : TASK_FLOW_WIDE);
  const rowWidthOf = (count: number, w: number): number => count * w + Math.max(0, count - 1) * COL_GAP;

  let rowsWidth = rowWidthOf(ends.length, TASK_FLOW_WIDE);
  if (rowsWidth < TASK_FLOW_WIDE) rowsWidth = TASK_FLOW_WIDE;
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
    return straight ? ROW_GAP : BUS_GAP;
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

  const laneRoom = (count: number): number => (count > 0 ? LANE_START + (count - 1) * LANE_GAP + LABEL_ROOM : 0);
  const originX = Math.max(LEFT_ORIGIN, PAD + laneRoom(leftLane.length));

  const rowTops: number[] = [TOP_ORIGIN];
  for (let r = 0; r < rowCount; r++) {
    rowTops.push(rowTops[r] + rowHeights[r] + gapBelow(r));
  }

  const centredX = (count: number, index: number, w: number): number => {
    return originX + (rowsWidth - rowWidthOf(count, w)) / 2 + index * (w + COL_GAP);
  };

  const nodes: TaskFlowNodeBox[] = [];
  const box = new Map<string, TaskFlowNodeBox>();
  for (let r = 0; r < byRow.length; r++) {
    const ids = byRow[r];
    const w = nodeWidthOf(ids.length);
    for (let i = 0; i < ids.length; i++) {
      const node: TaskFlowNodeBox = {
        id: ids[i],
        x: centredX(ids.length, i, w),
        y: rowTops[r],
        width: w,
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
      x: centredX(ends.length, i, TASK_FLOW_WIDE) + TASK_FLOW_WIDE / 2,
      y: endTop + TASK_FLOW_END_SIZE / 2,
    });
  }

  const rightEdge = originX + rowsWidth;
  const laneX = (onRight: boolean, index: number): number => {
    return onRight
      ? rightEdge + LANE_START + index * LANE_GAP
      : originX - LANE_START - index * LANE_GAP;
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
        const ty = endBox !== undefined ? endBox.y - TASK_FLOW_END_SIZE / 2 : (target !== undefined ? target.y : 0);
        const targetRow = endBox !== undefined ? rowCount : (target !== undefined ? target.row : 0);

        let points: TaskFlowPoint[];
        if (targetRow > from.row + 1) {
          const lane = originX - 12 - j * 5;
          const before = ty - gapBelow(targetRow - 1) / 2;
          points = [
            { x: exitX, y: bottom },
            { x: exitX, y: bus },
            { x: lane, y: bus },
            { x: lane, y: before },
            { x: tx, y: before },
            { x: tx, y: ty },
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
          label: ways.length > 1 ? { x: tx, y: ty - 12 } : { x: exitX, y: bottom + 12 },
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

      const outY = from.y + from.height - BACK_INSET - exit * SLOT_GAP;
      const inY = to.y + BACK_INSET + entry * SLOT_GAP;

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
      edges.push({
        id: `${back.from}/${back.outcome}/${back.to}/back`,
        from: back.from,
        outcomes: back.outcome.length > 0 ? [back.outcome] : [],
        to: back.to,
        back: true,
        points: outPts.concat(intoPts),
        label: { x, y: (low + high) / 2 },
        rightLane: onRight,
        join: false,
      });
    }
  };

  processBackLane(false, leftLane);
  processBackLane(true, rightLane);

  const height = ends.length === 0 ? rowTops[rowCount] - gapBelow(rowCount - 1) : endTop + TASK_FLOW_END_SIZE + 20;
  const outRoom = outs.length === 0 ? 0 : TASK_FLOW_STUB + TASK_FLOW_END_SIZE + 90;
  return {
    width: rightEdge + Math.max(laneRoom(rightLane.length), outRoom) + PAD,
    height: height + PAD,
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
  for (let i = 0; i < view.summary.steps.length; i++) {
    if (view.summary.steps[i].id === stepId) {
      state = view.summary.steps[i].state;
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
  const live = stepRounds.some((r: RoundView): boolean => GOING_ROUND_STATES.includes(r.state));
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
