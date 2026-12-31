// Session output snapshots and the count shared by the navigation bars.

import type { PlanStep } from './DomainModels';
import type { HomeNode } from './HomeTree';
import { hasActiveTaskError } from './WorkflowModels';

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

/** Classifies a HomeNode into an Overview bucket, matching iOS OverviewRow.state(_:). */
export function classifyOverviewNode(node: HomeNode): OverviewState | undefined {
  if (node.kind === 'task' && node.task !== undefined) {
    const task = node.task;
    if (task.archivedAt !== undefined) return undefined;
    if (task.status === 'cancelled') return undefined;
    if (task.status !== 'running') return task.unread ? 'ready' : undefined;
    if (hasActiveTaskError(task)) return 'stopped';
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
