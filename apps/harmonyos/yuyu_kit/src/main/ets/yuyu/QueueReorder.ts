// Queued message reorder wire contract, optimistic order reconciliation,
// mid-drag reconciliation, and pure ordering helpers for HarmonyOS.
// Pure ArkTS-strict TypeScript with zero Node/DOM/Kit dependencies.

import { QUEUE_REORDER_FEATURE } from '../protocol/ProtocolTypes';

export const MOVE_QUEUED_METHOD: string = 'sessions.moveQueued';

export interface MoveQueuedParams {
  sessionId: string;
  itemId: string;
  beforeItemId: string | null;
}

export interface MoveQueuedRequest {
  method: 'sessions.moveQueued';
  params: MoveQueuedParams;
}

export interface MoveQueuedResult {
  moved: boolean;
}

export type QueueReorderAction = 'up' | 'down' | 'front';

export interface QueueReorderPlan {
  itemId: string;
  beforeItemId: string | null;
  fromIndex: number;
  toIndex: number;
}

export interface QueueRowReorderOptions {
  show: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canMoveToFront: boolean;
}

export interface QueueOrderItem {
  id: string;
}

export interface OptimisticQueueOrder {
  sessionId: string;
  token: number;
  baseIds: string[];
  orderedIds: string[];
  settled: boolean;
}

export type QueueDragPlacement = 'none' | 'before' | 'after';

export interface QueueDragState {
  itemId: string;
  currentIndex: number;
  targetIndex: number;
  placement: QueueDragPlacement;
  anchorItemId: string | null;
  beforeItemId: string | null;
  mutatedDuringDrag: boolean;
  movedAfterMutation: boolean;
  cancelled: boolean;
}

export function buildMoveQueuedParams(
  sessionId: string,
  itemId: string,
  beforeItemId: string | null,
): MoveQueuedParams {
  if (sessionId.length === 0) {
    throw new Error('sessionId is required');
  }
  if (itemId.length === 0) {
    throw new Error('itemId is required');
  }
  if (beforeItemId !== null && beforeItemId.length === 0) {
    throw new Error('beforeItemId must be a non-empty string or null');
  }
  return { sessionId, itemId, beforeItemId };
}

export function buildMoveQueuedRequest(
  sessionId: string,
  itemId: string,
  beforeItemId: string | null,
): MoveQueuedRequest {
  return {
    method: 'sessions.moveQueued',
    params: buildMoveQueuedParams(sessionId, itemId, beforeItemId),
  };
}

export function parseMoveQueuedResult(raw: Object | null | undefined): MoveQueuedResult {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return { moved: false };
  }
  const record = raw as Record<string, Object | boolean | null | undefined>;
  return { moved: record['moved'] === true };
}

export function supportsQueueReorder(features: ReadonlyArray<string> | null | undefined): boolean {
  if (features === null || features === undefined) {
    return false;
  }
  for (let i = 0; i < features.length; i++) {
    if (features[i] === QUEUE_REORDER_FEATURE) {
      return true;
    }
  }
  return false;
}

export function canReorderQueuedMessages(
  count: number,
  features: ReadonlyArray<string> | null | undefined,
): boolean {
  return count >= 2 && supportsQueueReorder(features);
}

export function queueOrderIds<T extends QueueOrderItem>(items: ReadonlyArray<T>): string[] {
  const ids: string[] = [];
  for (let i = 0; i < items.length; i++) {
    ids.push(items[i].id);
  }
  return ids;
}

export function queueIdsEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Computes the host `beforeItemId` target for dragging `ids[fromIndex]` to final index `toIndex`
 * (matching ArkUI `ForEach.onMove(from, to)` splice semantics).
 * Returns `null` when reordering is unsupported, there are fewer than 2 items, or the move is a no-op.
 */
export function planQueueDragMove(
  ids: ReadonlyArray<string>,
  fromIndex: number,
  toIndex: number,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueReorderPlan | null {
  if (!canReorderQueuedMessages(ids.length, features)) {
    return null;
  }
  if (!Number.isFinite(fromIndex) || !Number.isFinite(toIndex)) {
    return null;
  }
  const from = Math.trunc(fromIndex);
  if (from < 0 || from >= ids.length) {
    return null;
  }
  const to = Math.max(0, Math.min(ids.length - 1, Math.trunc(toIndex)));
  if (from === to) {
    return null;
  }
  const itemId = ids[from];
  if (itemId.length === 0) {
    return null;
  }
  if (busyItemId !== undefined && busyItemId.length > 0 && itemId === busyItemId) {
    return null;
  }
  const beforeItemId: string | null = to < from
    ? ids[to]
    : (to + 1 < ids.length ? ids[to + 1] : null);
  if (beforeItemId === itemId) {
    return null;
  }
  return { itemId, beforeItemId, fromIndex: from, toIndex: to };
}

/**
 * Computes the host `beforeItemId` target for a row menu move action (`up`, `down`, or `front`).
 * Returns `null` when reordering is unsupported, there are fewer than 2 items, or the action is a no-op.
 */
export function planQueueActionMove(
  ids: ReadonlyArray<string>,
  itemId: string,
  action: QueueReorderAction,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueReorderPlan | null {
  if (!canReorderQueuedMessages(ids.length, features)) {
    return null;
  }
  const from = ids.indexOf(itemId);
  if (from < 0) {
    return null;
  }
  if (action === 'front') {
    if (from === 0) return null;
    return planQueueDragMove(ids, from, 0, features, busyItemId);
  }
  if (action === 'up') {
    if (from === 0) return null;
    return planQueueDragMove(ids, from, from - 1, features, busyItemId);
  }
  if (from >= ids.length - 1) {
    return null;
  }
  return planQueueDragMove(ids, from, from + 1, features, busyItemId);
}

/** Resolves menu visibility and enabled state for a single queued row. */
export function queueRowReorderOptions(
  ids: ReadonlyArray<string>,
  itemId: string,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueRowReorderOptions {
  if (!canReorderQueuedMessages(ids.length, features)) {
    return { show: false, canMoveUp: false, canMoveDown: false, canMoveToFront: false };
  }
  const index = ids.indexOf(itemId);
  if (index < 0) {
    return { show: false, canMoveUp: false, canMoveDown: false, canMoveToFront: false };
  }
  const locked = busyItemId !== undefined && busyItemId.length > 0 && busyItemId === itemId;
  return {
    show: true,
    canMoveUp: !locked && index > 0,
    canMoveDown: !locked && index < ids.length - 1,
    canMoveToFront: !locked && index > 0,
  };
}

/**
 * Applies the same `(itemId, beforeItemId)` move semantics locally for optimistic UI updates.
 * Returns a new array when the order changes, or `null` when the move is invalid or a no-op.
 */
export function applyOptimisticQueueMove<T extends QueueOrderItem>(
  items: ReadonlyArray<T>,
  itemId: string,
  beforeItemId: string | null,
): T[] | null {
  if (items.length < 2) {
    return null;
  }
  let fromIndex = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i].id === itemId) {
      fromIndex = i;
      break;
    }
  }
  if (fromIndex < 0) {
    return null;
  }
  if (beforeItemId !== null) {
    if (beforeItemId === itemId) {
      return null;
    }
    let targetIndex = -1;
    for (let i = 0; i < items.length; i++) {
      if (items[i].id === beforeItemId) {
        targetIndex = i;
        break;
      }
    }
    if (targetIndex < 0 || fromIndex + 1 === targetIndex) {
      return null;
    }
  } else if (fromIndex === items.length - 1) {
    return null;
  }

  const moved = items[fromIndex];
  const remaining: T[] = [];
  for (let i = 0; i < items.length; i++) {
    if (i !== fromIndex) {
      remaining.push(items[i]);
    }
  }
  if (beforeItemId === null) {
    remaining.push(moved);
    return remaining;
  }
  const out: T[] = [];
  for (let i = 0; i < remaining.length; i++) {
    if (remaining[i].id === beforeItemId) {
      out.push(moved);
    }
    out.push(remaining[i]);
  }
  return out;
}

export function createOptimisticQueueOrder(
  sessionId: string,
  token: number,
  baseIds: ReadonlyArray<string>,
  orderedIds: ReadonlyArray<string>,
): OptimisticQueueOrder {
  return {
    sessionId,
    token,
    baseIds: baseIds.slice(),
    orderedIds: orderedIds.slice(),
    settled: false,
  };
}

/**
 * Reconciles pending optimistic queue order against an authoritative host queue update.
 * Clears optimistic state as soon as the session changes, the host queue order diverges from
 * `baseIds`, or a previously settled move receives any new host snapshot so a later return to
 * the prior order can never resurrect a stale optimistic reorder.
 */
export function reconcileOptimisticQueueOrder(
  state: OptimisticQueueOrder | null,
  sessionId: string,
  serverIds: ReadonlyArray<string>,
): OptimisticQueueOrder | null {
  if (state === null) {
    return null;
  }
  if (state.sessionId !== sessionId) {
    return null;
  }
  if (state.settled) {
    return null;
  }
  if (!queueIdsEqual(state.baseIds, serverIds)) {
    return null;
  }
  return state;
}

/**
 * Updates pending optimistic queue order when `sessions.moveQueued` settles.
 * Clears immediately on `moved: false` / error or when the host already pushed a new order;
 * marks `settled: true` if `moved: true` beat the host push so the very next host update clears it.
 */
export function settleOptimisticQueueOrder(
  state: OptimisticQueueOrder | null,
  token: number,
  moved: boolean,
  currentServerIds: ReadonlyArray<string>,
): OptimisticQueueOrder | null {
  if (state === null) {
    return null;
  }
  if (state.token !== token) {
    return state;
  }
  if (!moved) {
    return null;
  }
  if (!queueIdsEqual(state.baseIds, currentServerIds)) {
    return null;
  }
  return {
    sessionId: state.sessionId,
    token: state.token,
    baseIds: state.baseIds,
    orderedIds: state.orderedIds,
    settled: true,
  };
}

/** Resolves the queue array to display given the authoritative host queue and optional optimistic overlay. */
export function resolveDisplayedQueue<T extends QueueOrderItem>(
  serverItems: T[],
  state: OptimisticQueueOrder | null,
): T[] {
  if (state === null) {
    return serverItems;
  }
  if (serverItems.length !== state.orderedIds.length) {
    return serverItems;
  }
  if (!queueIdsEqual(queueOrderIds(serverItems), state.baseIds)) {
    return serverItems;
  }
  const byId: Map<string, T> = new Map();
  for (let i = 0; i < serverItems.length; i++) {
    byId.set(serverItems[i].id, serverItems[i]);
  }
  const ordered: T[] = [];
  for (let i = 0; i < state.orderedIds.length; i++) {
    const item = byId.get(state.orderedIds[i]);
    if (item === undefined) {
      return serverItems;
    }
    ordered.push(item);
  }
  return ordered;
}

function cancelledDragState(drag: QueueDragState): QueueDragState {
  return {
    itemId: drag.itemId,
    currentIndex: -1,
    targetIndex: -1,
    placement: 'none',
    anchorItemId: null,
    beforeItemId: null,
    mutatedDuringDrag: true,
    movedAfterMutation: false,
    cancelled: true,
  };
}

/** Starts tracking a drag gesture for the queued item at `index`. */
export function beginQueueDrag(
  ids: ReadonlyArray<string>,
  index: number,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueDragState | null {
  if (!canReorderQueuedMessages(ids.length, features)) {
    return null;
  }
  if (!Number.isFinite(index)) {
    return null;
  }
  const from = Math.trunc(index);
  if (from < 0 || from >= ids.length) {
    return null;
  }
  const itemId = ids[from];
  if (itemId.length === 0) {
    return null;
  }
  if (busyItemId !== undefined && busyItemId.length > 0 && itemId === busyItemId) {
    return null;
  }
  return {
    itemId,
    currentIndex: from,
    targetIndex: from,
    placement: 'none',
    anchorItemId: null,
    beforeItemId: null,
    mutatedDuringDrag: false,
    movedAfterMutation: false,
    cancelled: false,
  };
}

/** Records a pointer pass over target index `toIndex` during an active drag. */
export function updateQueueDragTarget(
  drag: QueueDragState,
  ids: ReadonlyArray<string>,
  toIndex: number,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueDragState {
  if (drag.cancelled) {
    return drag;
  }
  const liveFrom = ids.indexOf(drag.itemId);
  if (liveFrom < 0 || !canReorderQueuedMessages(ids.length, features)) {
    return cancelledDragState(drag);
  }
  if (busyItemId !== undefined && busyItemId.length > 0 && drag.itemId === busyItemId) {
    return cancelledDragState(drag);
  }
  if (!Number.isFinite(toIndex)) {
    return drag;
  }
  const to = Math.max(0, Math.min(ids.length - 1, Math.trunc(toIndex)));
  if (to === liveFrom) {
    return {
      itemId: drag.itemId,
      currentIndex: liveFrom,
      targetIndex: liveFrom,
      placement: 'none',
      anchorItemId: null,
      beforeItemId: null,
      mutatedDuringDrag: drag.mutatedDuringDrag,
      movedAfterMutation: true,
      cancelled: false,
    };
  }
  const plan = planQueueDragMove(ids, liveFrom, to, features, busyItemId);
  if (plan === null) {
    return {
      itemId: drag.itemId,
      currentIndex: liveFrom,
      targetIndex: liveFrom,
      placement: 'none',
      anchorItemId: null,
      beforeItemId: null,
      mutatedDuringDrag: drag.mutatedDuringDrag,
      movedAfterMutation: true,
      cancelled: false,
    };
  }
  const placement: QueueDragPlacement = plan.toIndex < liveFrom ? 'before' : 'after';
  return {
    itemId: drag.itemId,
    currentIndex: liveFrom,
    targetIndex: plan.toIndex,
    placement,
    anchorItemId: ids[plan.toIndex],
    beforeItemId: plan.beforeItemId,
    mutatedDuringDrag: drag.mutatedDuringDrag,
    movedAfterMutation: true,
    cancelled: false,
  };
}

/**
 * Reconciles an active drag when the live queue mutates mid-drag:
 * - Cancels immediately if the dragged item was sent/unqueued, became busy, or reordering is disabled.
 * - Recomputes the drop slot against the live queue when sibling items were reordered or removed.
 */
export function reconcileQueueDrag(
  drag: QueueDragState,
  ids: ReadonlyArray<string>,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueDragState {
  if (drag.cancelled) {
    return drag;
  }
  const liveFrom = ids.indexOf(drag.itemId);
  if (liveFrom < 0 || !canReorderQueuedMessages(ids.length, features)) {
    return cancelledDragState(drag);
  }
  if (busyItemId !== undefined && busyItemId.length > 0 && drag.itemId === busyItemId) {
    return cancelledDragState(drag);
  }
  if (drag.placement === 'none') {
    return {
      itemId: drag.itemId,
      currentIndex: liveFrom,
      targetIndex: liveFrom,
      placement: 'none',
      anchorItemId: null,
      beforeItemId: null,
      mutatedDuringDrag: true,
      movedAfterMutation: false,
      cancelled: false,
    };
  }

  const remaining: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] !== drag.itemId) {
      remaining.push(ids[i]);
    }
  }

  let nextTargetIndex: number;
  if (drag.anchorItemId !== null) {
    const anchorIdx = remaining.indexOf(drag.anchorItemId);
    if (anchorIdx >= 0) {
      nextTargetIndex = drag.placement === 'before' ? anchorIdx : anchorIdx + 1;
    } else if (drag.beforeItemId !== null && remaining.indexOf(drag.beforeItemId) >= 0) {
      nextTargetIndex = remaining.indexOf(drag.beforeItemId);
    } else {
      nextTargetIndex = Math.max(0, Math.min(remaining.length, drag.targetIndex));
    }
  } else {
    nextTargetIndex = Math.max(0, Math.min(remaining.length, drag.targetIndex));
  }

  const plan = planQueueDragMove(ids, liveFrom, nextTargetIndex, features, busyItemId);
  if (plan === null) {
    return {
      itemId: drag.itemId,
      currentIndex: liveFrom,
      targetIndex: liveFrom,
      placement: 'none',
      anchorItemId: null,
      beforeItemId: null,
      mutatedDuringDrag: true,
      movedAfterMutation: false,
      cancelled: false,
    };
  }
  const nextPlacement: QueueDragPlacement = plan.toIndex < liveFrom ? 'before' : 'after';
  return {
    itemId: drag.itemId,
    currentIndex: liveFrom,
    targetIndex: plan.toIndex,
    placement: nextPlacement,
    anchorItemId: ids[plan.toIndex],
    beforeItemId: plan.beforeItemId,
    mutatedDuringDrag: true,
    movedAfterMutation: false,
    cancelled: false,
  };
}

/**
 * Validates and resolves the final move plan right before submitting on drag release.
 * Returns `null` if the drag was cancelled, the dragged item vanished, or the live slot is a no-op.
 */
export function commitQueueDrag(
  drag: QueueDragState | null,
  ids: ReadonlyArray<string>,
  dropFrom: number,
  dropTo: number,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueReorderPlan | null {
  if (drag === null) {
    return planQueueDragMove(ids, dropFrom, dropTo, features, busyItemId);
  }
  if (drag.cancelled) {
    return null;
  }
  const liveFrom = ids.indexOf(drag.itemId);
  if (liveFrom < 0 || !canReorderQueuedMessages(ids.length, features)) {
    return null;
  }
  if (busyItemId !== undefined && busyItemId.length > 0 && drag.itemId === busyItemId) {
    return null;
  }
  if (drag.mutatedDuringDrag && !drag.movedAfterMutation) {
    const reconciled = reconcileQueueDrag(drag, ids, features, busyItemId);
    if (reconciled.cancelled || reconciled.placement === 'none') {
      return null;
    }
    return planQueueDragMove(ids, reconciled.currentIndex, reconciled.targetIndex, features, busyItemId);
  }
  return planQueueDragMove(ids, liveFrom, dropTo, features, busyItemId);
}
