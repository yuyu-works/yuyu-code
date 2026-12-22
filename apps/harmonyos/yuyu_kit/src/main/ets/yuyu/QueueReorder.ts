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

export type QueueMoveOutcome = 'moved' | 'unchanged' | 'failed';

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

export interface QueueSendingPartition<T extends QueueOrderItem> {
  sendingIndex: number;
  prefix: T[];
  sending: T | null;
  suffix: T[];
}

export interface OptimisticQueueOrder {
  sessionId: string;
  token: number;
  baseIds: string[];
  orderedIds: string[];
  intermediateIds: string[][];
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
  snapshotIds: string[];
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
    intermediateIds: [],
    settled: false,
  };
}

/**
 * Appends a serialized move onto an existing optimistic overlay for the same session so
 * intermediate host pushes from earlier in-flight moves advance `baseIds` without snapping back.
 */
export function chainOptimisticQueueOrder(
  existing: OptimisticQueueOrder | null,
  sessionId: string,
  token: number,
  serverIds: ReadonlyArray<string>,
  orderedIds: ReadonlyArray<string>,
): OptimisticQueueOrder {
  if (
    existing !== null
    && existing.sessionId === sessionId
    && queueIdsEqual(existing.baseIds, serverIds)
  ) {
    const intermediates: string[][] = [];
    for (let i = 0; i < existing.intermediateIds.length; i++) {
      intermediates.push(existing.intermediateIds[i].slice());
    }
    intermediates.push(existing.orderedIds.slice());
    return {
      sessionId,
      token,
      baseIds: existing.baseIds.slice(),
      orderedIds: orderedIds.slice(),
      intermediateIds: intermediates,
      settled: false,
    };
  }
  return createOptimisticQueueOrder(sessionId, token, serverIds, orderedIds);
}

/**
 * Reconciles pending optimistic queue order against an authoritative host queue update.
 * Advances through expected intermediate orders from earlier serialized moves; otherwise clears
 * optimistic state as soon as the session changes, the host queue order diverges from `baseIds`,
 * or a previously settled move receives any new host snapshot so a later return to the prior
 * order can never resurrect a stale optimistic reorder.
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
  if (queueIdsEqual(state.baseIds, serverIds)) {
    return state;
  }
  for (let i = 0; i < state.intermediateIds.length; i++) {
    if (queueIdsEqual(state.intermediateIds[i], serverIds)) {
      const remaining: string[][] = [];
      for (let j = i + 1; j < state.intermediateIds.length; j++) {
        remaining.push(state.intermediateIds[j].slice());
      }
      return {
        sessionId: state.sessionId,
        token: state.token,
        baseIds: serverIds.slice(),
        orderedIds: state.orderedIds.slice(),
        intermediateIds: remaining,
        settled: state.settled,
      };
    }
  }
  return null;
}

/**
 * Updates pending optimistic queue order when `sessions.moveQueued` settles.
 * Clears immediately on `moved: false` / error (including when an earlier serialized move fails)
 * or when the host already pushed a new order; marks `settled: true` when the latest move returns
 * `moved: true` ahead of the host push so the very next host update clears it.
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
  if (!moved) {
    if (token <= state.token) {
      return null;
    }
    return state;
  }
  if (state.token !== token) {
    return state;
  }
  if (!queueIdsEqual(state.baseIds, currentServerIds)) {
    return null;
  }
  return {
    sessionId: state.sessionId,
    token: state.token,
    baseIds: state.baseIds.slice(),
    orderedIds: state.orderedIds.slice(),
    intermediateIds: [],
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
    snapshotIds: [],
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
    snapshotIds: ids.slice(),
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
      snapshotIds: ids.slice(),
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
      snapshotIds: ids.slice(),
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
    snapshotIds: ids.slice(),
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
      snapshotIds: ids.slice(),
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
      snapshotIds: ids.slice(),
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
    snapshotIds: ids.slice(),
    mutatedDuringDrag: true,
    movedAfterMutation: false,
    cancelled: false,
  };
}

/**
 * Validates and resolves the final move plan right before submitting on drag release.
 * Returns `null` when there is no active uncancelled drag, the dragged item vanished or became
 * busy, or the reconciled live slot is a no-op.
 */
export function commitQueueDrag(
  drag: QueueDragState | null,
  ids: ReadonlyArray<string>,
  dropFrom: number,
  dropTo: number,
  features: ReadonlyArray<string> | null | undefined,
  busyItemId?: string,
): QueueReorderPlan | null {
  if (drag === null || drag.cancelled) {
    return null;
  }
  const liveFrom = ids.indexOf(drag.itemId);
  if (liveFrom < 0 || !canReorderQueuedMessages(ids.length, features)) {
    return null;
  }
  if (busyItemId !== undefined && busyItemId.length > 0 && drag.itemId === busyItemId) {
    return null;
  }
  const snapshotDiverged = !queueIdsEqual(drag.snapshotIds, ids);
  if ((drag.mutatedDuringDrag && !drag.movedAfterMutation) || snapshotDiverged || liveFrom !== dropFrom) {
    let effectiveDrag: QueueDragState = drag;
    if (drag.placement === 'none' && snapshotDiverged && drag.snapshotIds.length >= 2) {
      const snapFrom = drag.snapshotIds.indexOf(drag.itemId);
      const snapPlan = snapFrom >= 0
        ? planQueueDragMove(drag.snapshotIds, snapFrom, dropTo, features, busyItemId)
        : null;
      if (snapPlan !== null) {
        const snapPlacement: QueueDragPlacement = snapPlan.toIndex < snapFrom ? 'before' : 'after';
        effectiveDrag = {
          itemId: drag.itemId,
          currentIndex: snapFrom,
          targetIndex: snapPlan.toIndex,
          placement: snapPlacement,
          anchorItemId: drag.snapshotIds[snapPlan.toIndex],
          beforeItemId: snapPlan.beforeItemId,
          snapshotIds: drag.snapshotIds.slice(),
          mutatedDuringDrag: drag.mutatedDuringDrag,
          movedAfterMutation: drag.movedAfterMutation,
          cancelled: false,
        };
      }
    }
    const reconciled = reconcileQueueDrag(effectiveDrag, ids, features, busyItemId);
    if (reconciled.cancelled || reconciled.placement === 'none') {
      return null;
    }
    return planQueueDragMove(ids, reconciled.currentIndex, reconciled.targetIndex, features, busyItemId);
  }
  return planQueueDragMove(ids, liveFrom, dropTo, features, busyItemId);
}

/**
 * Splits a queue around the item currently being sent (`sendingItemId`) so the sending item
 * can be rendered outside `ForEach.onMove` and never lifted by a long-press drag.
 */
export function partitionQueueForSending<T extends QueueOrderItem>(
  items: ReadonlyArray<T>,
  sendingItemId: string,
): QueueSendingPartition<T> {
  if (sendingItemId.length === 0) {
    return {
      sendingIndex: -1,
      prefix: items.slice(),
      sending: null,
      suffix: [],
    };
  }
  let sendingIndex = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i].id === sendingItemId) {
      sendingIndex = i;
      break;
    }
  }
  if (sendingIndex < 0) {
    return {
      sendingIndex: -1,
      prefix: items.slice(),
      sending: null,
      suffix: [],
    };
  }
  return {
    sendingIndex,
    prefix: items.slice(0, sendingIndex),
    sending: items[sendingIndex],
    suffix: items.slice(sendingIndex + 1),
  };
}

/**
 * Returns true when `itemId` can actually be lifted by a drag gesture right now.
 * Mirrors the sending-item partition so a grip handle is never shown on a non-draggable row.
 */
export function isQueueRowDraggable(
  ids: ReadonlyArray<string>,
  itemId: string,
  features: ReadonlyArray<string> | null | undefined,
  sendingItemId?: string,
): boolean {
  if (!canReorderQueuedMessages(ids.length, features)) {
    return false;
  }
  const index = ids.indexOf(itemId);
  if (index < 0) {
    return false;
  }
  if (sendingItemId === undefined || sendingItemId.length === 0) {
    return true;
  }
  if (itemId === sendingItemId) {
    return false;
  }
  const sendingIndex = ids.indexOf(sendingItemId);
  if (sendingIndex < 0) {
    return true;
  }
  if (index < sendingIndex) {
    return sendingIndex >= 2;
  }
  return ids.length - sendingIndex - 1 >= 2;
}

/** Clamps a List `insertIndex` from `onItemDragMove`/`onItemDrop` into `[0, queueLength - 1]`. */
export function clampQueueDragTargetIndex(insertIndex: number, queueLength: number): number {
  if (queueLength < 2 || !Number.isFinite(insertIndex)) {
    return -1;
  }
  const raw = Math.trunc(insertIndex);
  if (raw < 0) {
    return 0;
  }
  if (raw >= queueLength) {
    return queueLength - 1;
  }
  return raw;
}

/** Returns true when a pan gesture moved predominantly horizontally left past `thresholdVp`. */
export function isHorizontalLeftSwipe(offsetX: number, offsetY: number, thresholdVp: number = 45): boolean {
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY) || !Number.isFinite(thresholdVp)) {
    return false;
  }
  return offsetX <= -thresholdVp && Math.abs(offsetX) > Math.abs(offsetY) * 1.5;
}

/** Returns true when an active pan drifted right or vertically enough to cancel swipe-to-remove. */
export function shouldCancelLeftSwipe(offsetX: number, offsetY: number): boolean {
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
    return true;
  }
  return offsetX > 12 || Math.abs(offsetY) > Math.max(18, Math.abs(offsetX) * 0.75);
}
