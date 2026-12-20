// Overview work-item classification, SessionOutputs, and drill-down facts for sessions & tasks,
// ported 1:1 from Kettu for iOS OverviewModel.swift & HostClient+Overview.swift.
// Pure ArkTS-strict TypeScript with zero Node/DOM globals.

import type { PlanStep, SessionSummary } from './DomainModels';
import type { HomeChild, HomeNode } from './HomeTree';
import { summarizeSessionReply } from './SessionSanitizer';
import { workflowLocaleName, workflowStepName } from './WorkflowModels';
import type { StepState, TaskSummary, TaskViewSummary } from './WorkflowModels';

export interface SessionOutputArtifact {
  id: string;
  title: string;
}

export interface SessionOutputs {
  artifacts: SessionOutputArtifact[];
  references: string[];
  reply?: string;
  turnMs?: number;
  plan?: PlanStep[];
  turnStartedAt?: number;
}

export type OverviewState = 'ready' | 'you' | 'running' | 'stopped';
export type OverviewStepLook = 'done' | 'running' | 'you' | 'error' | 'waiting' | 'todo';

export interface OverviewStep {
  id: string;
  name: string;
  look: OverviewStepLook;
  agentId?: string;
  startedAt?: number;
  endedAt?: number;
}

export type OverviewOutputKind = 'pull_request' | 'artifact';

export interface OverviewOutput {
  id: string;
  kind: OverviewOutputKind;
  url?: string;
  number?: number;
  state?: string;
  artifactId?: string;
  title: string;
}

export interface OverviewRowModel {
  id: string;
  parentId: string;
  hostId: string;
  hostName: string;
  node: HomeNode;
  state: OverviewState;
  updatedAt: number;
}

export interface OverviewFacts {
  title: string;
  project: string;
  by: string;
  hostName?: string;
  steps?: OverviewStep[];
  now: string;
  outputs: OverviewOutput[];
  since: number;
  read?: SessionOutputs;
  waitsOn?: string;
  subSessions: HomeChild[];
  prCount: number;
  artifactCount: number;
}

const OVERVIEW_STATE_ORDER: OverviewState[] = ['ready', 'you', 'running', 'stopped'];

export function overviewStateIndex(state: OverviewState): number {
  const idx = OVERVIEW_STATE_ORDER.indexOf(state);
  return idx >= 0 ? idx : 99;
}

/** Classifies a HomeNode into an Overview bucket, matching iOS OverviewRow.state(_:). */
export function classifyOverviewNode(node: HomeNode): OverviewState | undefined {
  if (node.kind === 'task' && node.task !== undefined) {
    const task = node.task;
    if (task.archivedAt !== undefined) return undefined;
    if (task.status !== 'running') return task.unread ? 'ready' : undefined;
    if (task.error) return 'stopped';
    if (node.needsYou) return 'you';
    return 'running';
  }
  if (node.kind === 'session' && node.session !== undefined) {
    const summary = node.session;
    if (summary.archivedAt !== undefined) return undefined;
    if (node.needsYou) return 'you';
    if (summary.attention === 'error' || summary.status === 'failed' || summary.phase === 'error') {
      return 'stopped';
    }
    const lastReason = summary.lastTurn?.reason ?? summary.lastTurnReason;
    if (summary.lastTurn?.limit !== undefined || lastReason === 'failed' || lastReason === 'error') {
      return 'stopped';
    }
    if (node.running || summary.status === 'starting') return 'running';
    let unread = summary.unread || summary.attention === 'unread';
    if (!unread) {
      for (let i = 0; i < node.children.length; i++) {
        const ch = node.children[i].session;
        if (ch !== undefined && (ch.unread || ch.attention === 'unread')) {
          unread = true;
          break;
        }
      }
    }
    return unread ? 'ready' : undefined;
  }
  return undefined;
}

export function overviewParentIdOf(node: HomeNode): string {
  if (node.kind === 'task' && node.task !== undefined) return node.task.id;
  if (node.session !== undefined) return node.session.id;
  return node.id;
}

export function buildOverviewRows(nodes: HomeNode[]): OverviewRowModel[] {
  const rows: OverviewRowModel[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const state = classifyOverviewNode(node);
    if (state === undefined) continue;
    rows.push({
      id: node.id,
      parentId: overviewParentIdOf(node),
      hostId: node.hostId,
      hostName: node.hostName,
      node,
      state,
      updatedAt: node.updatedAt,
    });
  }
  rows.sort((a: OverviewRowModel, b: OverviewRowModel): number => {
    const oa = overviewStateIndex(a.state);
    const ob = overviewStateIndex(b.state);
    if (oa !== ob) return oa - ob;
    return b.updatedAt - a.updatedAt;
  });
  return rows;
}

export function stepLookFromStepState(state: StepState): OverviewStepLook {
  if (state === 'done') return 'done';
  if (state === 'running') return 'running';
  if (state === 'needs_you') return 'you';
  if (state === 'error') return 'error';
  if (state === 'waiting') return 'waiting';
  return 'todo';
}

export function overviewReplyLine(reply: string | undefined): string | undefined {
  if (reply === undefined || reply.trim().length === 0) return undefined;
  const cleaned = summarizeSessionReply(reply);
  if (cleaned.length > 0) return cleaned;
  const lines = reply.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i].replace(/^[#>\-*\s]+/, '').replace(/[*_`]/g, '').trim();
    if (stripped.length > 0) return stripped;
  }
  return undefined;
}

function buildPlanSteps(
  read: SessionOutputs | undefined,
  summary: SessionSummary,
  state: OverviewState,
): OverviewStep[] | undefined {
  const front: OverviewStepLook =
    state === 'you' ? 'you' : (state === 'running' ? 'running' : (state === 'stopped' ? 'error' : 'waiting'));
  if (read?.plan !== undefined && read.plan.length > 0) {
    const out: OverviewStep[] = [];
    for (let i = 0; i < read.plan.length; i++) {
      const item = read.plan[i];
      out.push({
        id: String(i),
        name: item.title,
        look: item.status === 'done' ? 'done' : (item.status === 'in_progress' ? front : 'todo'),
      });
    }
    return out;
  }
  if (read?.plan === undefined && summary.plan !== undefined && summary.plan.total > 0) {
    const out: OverviewStep[] = [];
    for (let i = 0; i < summary.plan.total; i++) {
      if (i < summary.plan.done) {
        out.push({ id: String(i), name: '', look: 'done' });
      } else if (summary.plan.current !== undefined && summary.plan.current.index === i) {
        out.push({ id: String(i), name: summary.plan.current.text, look: front });
      } else {
        out.push({ id: String(i), name: '', look: 'todo' });
      }
    }
    return out;
  }
  return undefined;
}

function overviewSubSessionsOf(node: HomeNode): HomeChild[] {
  return node.children.filter((ch: HomeChild): boolean => ch.kind === 'session' && ch.session !== undefined);
}

export interface OverviewFactsInput {
  row: OverviewRowModel;
  hostCount: number;
  zh: boolean;
  locale?: string;
  taskView?: TaskViewSummary;
  sessionOutputs?: SessionOutputs;
  fallbackReply?: string;
  fallbackPlan?: PlanStep[];
}

export function buildOverviewFacts(input: OverviewFactsInput): OverviewFacts {
  const row = input.row;
  const hostName = input.hostCount > 1 ? row.hostName : undefined;
  const zh = input.zh;
  const subSessions = overviewSubSessionsOf(row.node);

  if (row.node.kind === 'task' && row.node.task !== undefined) {
    const task: TaskSummary = row.node.task;
    const view = input.taskView;
    const steps: OverviewStep[] = [];
    for (let i = 0; i < task.steps.length; i++) {
      const step = task.steps[i];
      steps.push({
        id: step.id,
        name: workflowStepName(view, step, input.locale),
        look: stepLookFromStepState(step.state),
        agentId: step.agentId,
        startedAt: step.startedAt,
        endedAt: step.endedAt,
      });
    }
    const front = steps.find((s: OverviewStep): boolean => s.look !== 'done' && s.look !== 'todo');
    const outputs: OverviewOutput[] = [];
    const rounds = view?.fullRounds ?? [];
    for (let i = 0; i < rounds.length; i++) {
      const doc = rounds[i].document;
      if (doc === undefined) continue;
      for (let j = outputs.length - 1; j >= 0; j--) {
        if (outputs[j].id === doc.artifactId) outputs.splice(j, 1);
      }
      outputs.push({
        id: doc.artifactId,
        kind: 'artifact',
        artifactId: doc.artifactId,
        title: doc.title,
      });
    }
    outputs.reverse();
    const stepNameFor = (id: string | undefined): string => {
      if (id === undefined) return '';
      const found = steps.find((s: OverviewStep): boolean => s.id === id);
      return found !== undefined ? found.name : id;
    };
    let now = front?.name ?? (zh ? '运行中' : 'Working');
    let waitsOn: string | undefined = undefined;
    if (task.status !== 'running') {
      now = task.status === 'done'
        ? (zh ? '已完成' : 'Done')
        : (task.status === 'dropped' ? (zh ? '不值得做' : 'Not worth doing') : (zh ? '已取消' : 'Cancelled'));
    } else if (row.state === 'you') {
      const lastNeed = view !== undefined && view.needs.length > 0 ? view.needs[view.needs.length - 1] : undefined;
      if (lastNeed?.kind === 'review') {
        const sn = stepNameFor(lastNeed.stepId);
        now = zh ? `${sn} 正在等你审阅` : `${sn} is waiting for your review`;
        waitsOn = zh ? `${sn} · 待审阅` : `${sn} · your review`;
      } else if (lastNeed?.kind === 'person') {
        const sn = stepNameFor(lastNeed.stepId);
        now = zh ? `轮到你：${sn}` : `Your turn: ${sn}`;
        waitsOn = zh ? `${sn} · 轮到你` : `${sn} · your turn`;
      } else if (lastNeed?.kind === 'blocked') {
        const sn = stepNameFor(lastNeed.stepId);
        now = zh ? `${sn} 无法开始` : `${sn} can't start`;
      } else if (lastNeed?.kind === 'end_merge') {
        now = zh ? '任务分支在结束时未能合并' : "The task's branch didn't merge at the end";
      } else if (lastNeed?.kind === 'asking') {
        now = zh ? `${row.node.requests} 条请求正在等你回复` : `${row.node.requests} requests are waiting for your answer`;
      } else {
        now = zh ? '等待你处理' : 'Waiting for you';
      }
    } else if (row.state === 'stopped') {
      const lastNeed = view !== undefined && view.needs.length > 0 ? view.needs[view.needs.length - 1] : undefined;
      if (lastNeed?.kind === 'stuck') {
        const sn = stepNameFor(lastNeed.stepId);
        now = zh ? `${sn} 卡住了` : `${sn} is stuck`;
      } else if (front !== undefined) {
        now = zh ? `${front.name} 卡住了` : `${front.name} is stuck`;
      } else {
        now = zh ? '上一轮失败了' : 'The last turn failed';
      }
    }

    return {
      title: task.title,
      project: task.projectName.length > 0 ? task.projectName : (zh ? '无项目' : 'No project'),
      by: workflowLocaleName(view, task, input.locale),
      hostName,
      steps,
      now,
      outputs,
      since: front?.startedAt ?? task.updatedAt,
      waitsOn,
      subSessions,
      prCount: 0,
      artifactCount: outputs.length,
    };
  }

  const summary = row.node.session!;
  const read = input.sessionOutputs;
  let steps = buildPlanSteps(read, summary, row.state);
  if (steps === undefined && input.fallbackPlan !== undefined && input.fallbackPlan.length > 0) {
    const frontLook: OverviewStepLook =
      row.state === 'you' ? 'you' : (row.state === 'running' ? 'running' : (row.state === 'stopped' ? 'error' : 'waiting'));
    steps = input.fallbackPlan.map((item: PlanStep, idx: number): OverviewStep => ({
      id: String(idx),
      name: item.title,
      look: item.status === 'done' ? 'done' : (item.status === 'in_progress' ? frontLook : 'todo'),
    }));
  }
  const front = steps?.find((s: OverviewStep): boolean => s.look !== 'done' && s.look !== 'todo');
  const outputs: OverviewOutput[] = [];
  let prCount = 0;
  if (summary.prs !== undefined && summary.prs.length > 0) {
    for (let i = 0; i < summary.prs.length; i++) {
      const pr = summary.prs[i];
      prCount++;
      outputs.push({
        id: pr.url,
        kind: 'pull_request',
        url: pr.url,
        number: pr.number,
        state: pr.state,
        title: `#${pr.number}`,
      });
    }
  } else if (summary.pr !== undefined) {
    prCount++;
    outputs.push({
      id: summary.pr.url,
      kind: 'pull_request',
      url: summary.pr.url,
      number: summary.pr.number,
      state: summary.pr.state,
      title: `#${summary.pr.number}`,
    });
  }
  let artifactCount = 0;
  const readArts = read?.artifacts ?? [];
  for (let i = 0; i < readArts.length; i++) {
    artifactCount++;
    outputs.push({
      id: readArts[i].id,
      kind: 'artifact',
      artifactId: readArts[i].id,
      title: readArts[i].title,
    });
  }

  let now = '';
  if (row.state === 'you') {
    const count = Math.max(1, row.node.requests);
    now = zh ? `${count} 条请求正在等你回复` : `${count} requests are waiting for your answer`;
  } else if (row.state === 'stopped') {
    now = zh ? '上一轮失败了' : 'The last turn failed';
  } else if (row.state === 'running') {
    now = front?.name ?? (zh ? '运行中' : 'Working');
  } else {
    now = overviewReplyLine(read?.reply) ?? overviewReplyLine(input.fallbackReply) ?? (zh ? '已完成' : 'Finished');
  }

  const project = summary.scratch === true || summary.projectName.length === 0
    ? (zh ? '无项目' : 'No project')
    : summary.projectName;

  return {
    title: summary.title.trim().length > 0 ? summary.title : summary.agentName,
    project,
    by: summary.agentName.length > 0 ? summary.agentName : summary.agentId,
    hostName,
    steps,
    now,
    outputs,
    since: read?.turnStartedAt ?? summary.startedAt ?? summary.updatedAt,
    read,
    subSessions,
    prCount,
    artifactCount,
  };
}

export function overviewFactsSubtitle(facts: OverviewFacts, showProject: boolean = true): string {
  const parts: string[] = [];
  if (showProject && facts.project.length > 0) parts.push(facts.project);
  if (facts.by.length > 0) parts.push(facts.by);
  if (facts.hostName !== undefined && facts.hostName.length > 0) parts.push(facts.hostName);
  return parts.join(' · ');
}

export type OverviewBadgeKind = 'none' | 'waiting' | 'ready';

export interface OverviewBadgeState {
  kind: OverviewBadgeKind;
  count: number;
  label: string;
}

export function resolveOverviewBadge(waitingCount: number, _readyCount: number = 0): OverviewBadgeState {
  // Orange Overview badge strictly counts blocking items only; non-blocking agentInbox notices
  // and ready sessions never increment or display a badge.
  const waiting = Math.max(0, Math.floor(waitingCount));
  if (waiting > 0) {
    return { kind: 'waiting', count: waiting, label: waiting > 99 ? '99+' : String(waiting) };
  }
  return { kind: 'none', count: 0, label: '' };
}

export function countOverviewReady(nodes: HomeNode[]): number {
  let count = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (classifyOverviewNode(nodes[i]) === 'ready') {
      count++;
    }
  }
  return count;
}
