// Cross-platform Home project session reorder algorithm and Bot work group row key.
// Mirrors src/shared/bot-work-groups.ts and the shared home-reorder-cases.json contract.
// Pure ArkTS-strict TypeScript (no object spread, no any/unknown).

export const BOT_WORK_GROUP_MIN: number = 2;

/** Cross-platform row id for a Bot's folded work batch in a project. */
export function botWorkGroupKey(botId: string, projectKey: string): string {
  return 'bot-work:' + botId + ':' + projectKey;
}

/** Strips the `hostId/` prefix from a qualified session id, matching desktop `sessionOrder`. */
export function stripHostPrefix(hostId: string, id: string): string {
  const prefix = hostId + '/';
  return id.startsWith(prefix) ? id.substring(prefix.length) : id;
}

export interface HomeReorderInput {
  /** Full group row order as listed when expanded. */
  shown: ReadonlyArray<string>;
  /** Workflows currently paired below their source conversation (empty when already custom). */
  follows?: Record<string, string>;
  /** Existing manual order on the host, or null if the project was not in custom sort. */
  saved?: ReadonlyArray<string> | null;
  /** Row id being moved. */
  moved: string;
  /** Visible neighbor immediately above drop slot, or null when dropped at the top. */
  prev: string | null;
  /** Visible neighbor immediately below drop slot, or null when dropped at the bottom. */
  next: string | null;
}

/**
 * Computes the complete `order` array to send to `projects.setSessionSort`, or null when the
 * drop is a no-op or references a row that vanished before drop.
 */
export function reorderHome(input: HomeReorderInput): string[] | null {
  const follows = input.follows ?? {};
  const lead = (id: string): string => follows[id] ?? id;
  if (!input.shown.includes(input.moved)) return null;

  const block: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < input.shown.length; i++) {
    const id = input.shown[i];
    if (lead(id) === input.moved || id === input.moved) block.push(id);
    else rest.push(id);
  }

  let at = -1;
  if (input.prev !== null && input.prev !== undefined) {
    const anchor = lead(input.prev);
    let last = -1;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === input.prev || lead(rest[i]) === anchor) last = i;
    }
    at = last + 1;
    if (at === 0) return null;
  } else {
    if (input.next === null || input.next === undefined) return null;
    at = rest.indexOf(input.next);
    if (at < 0) return null;
  }

  const order: string[] = rest.slice(0, at).concat(block, rest.slice(at));
  let same = order.length === input.shown.length;
  for (let i = 0; same && i < order.length; i++) {
    if (order[i] !== input.shown[i]) same = false;
  }
  if (same) return null;

  const saved = input.saved;
  if (saved !== null && saved !== undefined) {
    const here = new Set<string>(order);
    for (let i = 0; i < saved.length; i++) {
      const id = saved[i];
      if (here.has(id)) continue;
      const before = i > 0 ? saved[i - 1] : undefined;
      const pos = before === undefined ? 0 : order.indexOf(before) + 1;
      order.splice(pos, 0, id);
      here.add(id);
    }
  }
  return order;
}


export interface LiveDropNeighbors {
  prev: string | null;
  next: string | null;
}

/**
 * Resolves the surviving neighbors around `movedId` after a drop when one or more rows
 * above or below the drop slot were archived/removed during the drag. Walks upward first
 * so the drag still lands below the nearest surviving item above instead of failing.
 */
export function resolveLiveDropNeighbors(
  afterIds: ReadonlyArray<string>,
  liveIds: ReadonlyArray<string>,
  movedId: string,
): LiveDropNeighbors | null {
  const liveSet = new Set<string>(liveIds);
  if (!liveSet.has(movedId)) return null;
  const pos = afterIds.indexOf(movedId);
  if (pos < 0) return null;
  let prev: string | null = null;
  for (let i = pos - 1; i >= 0; i--) {
    const id = afterIds[i];
    if (id !== movedId && liveSet.has(id)) {
      prev = id;
      break;
    }
  }
  let next: string | null = null;
  for (let i = pos + 1; i < afterIds.length; i++) {
    const id = afterIds[i];
    if (id !== movedId && liveSet.has(id)) {
      next = id;
      break;
    }
  }
  if (prev === null && next === null) return null;
  return { prev, next };
}

/**
 * Finds the nearest drop slot index in `peers` when nudging `movedId` by `delta` (-1 up, +1 down),
 * treating a conversation together with its following workflows as one block so Move up / Move down
 * never lands inside its own or a neighbor's workflow block as a silent no-op.
 * Returns -1 when no move in that direction changes the order.
 */
export function nudgeTargetIndex(
  peers: ReadonlyArray<string>,
  follows: Record<string, string>,
  movedId: string,
  delta: -1 | 1,
): number {
  const from = peers.indexOf(movedId);
  if (from < 0) return -1;
  for (let to = from + delta; to >= 0 && to < peers.length; to += delta) {
    const after: string[] = [];
    for (let i = 0; i < peers.length; i++) {
      if (i !== from) after.push(peers[i]);
    }
    after.splice(to, 0, movedId);
    const prev = to > 0 ? after[to - 1] : null;
    const next = to + 1 < after.length ? after[to + 1] : null;
    const nextOrder = reorderHome({ shown: peers, follows, moved: movedId, prev, next });
    if (nextOrder !== null && (nextOrder.indexOf(movedId) - from) * delta > 0) {
      return to;
    }
  }
  return -1;
}

export interface CustomDragStepResult {
  index: number;
  translateY: number;
  heights: number[];
}

/**
 * Computes one drag-follow step without cumulative error:
 *   draggedTop = fingerWindowY - grabOffsetY
 *   translateY = draggedTop - slotWindowTop(nextIndex)
 * Swaps across adjacent rows whenever the dragged card's leading edge crosses a neighbor's
 * midpoint:
 *   - Moving up:   draggedTop <= slotWindowTop(prevIdx) + prevHeight / 2
 *   - Moving down: draggedTop + draggedHeight > slotWindowTop(nextIdx) + nextHeight / 2
 *     (which reduces identically to draggedTop > slotWindowTop(idx) + nextHeight / 2)
 * Because both directions share the exact same partition thresholds independent of
 * draggedHeight and travel history, back-and-forth dragging always matches a direct drop
 * at the final finger position.
 */
export function computeCustomDragStep(
  heights: ReadonlyArray<number>,
  currentIndex: number,
  laneOriginWindowY: number,
  scrollY: number,
  fingerWindowY: number,
  grabOffsetY: number,
  minIndex: number,
  maxIndex: number,
): CustomDragStepResult {
  const nextHeights = heights.slice();
  if (nextHeights.length === 0 || currentIndex < 0 || currentIndex >= nextHeights.length) {
    return { index: currentIndex, translateY: 0, heights: nextHeights };
  }
  const low = Math.max(0, Math.min(minIndex, nextHeights.length - 1));
  const high = Math.max(low, Math.min(maxIndex, nextHeights.length - 1));
  const slotWindowTop = (slot: number): number => {
    let offset = 0;
    for (let i = 0; i < slot; i++) offset += nextHeights[i];
    return laneOriginWindowY + offset - scrollY;
  };
  let idx = currentIndex;
  const draggedTop = fingerWindowY - grabOffsetY;

  while (idx > low) {
    const prevIdx = idx - 1;
    const prevHeight = nextHeights[prevIdx];
    if (prevHeight > 0 && draggedTop <= slotWindowTop(prevIdx) + prevHeight / 2) {
      const tmp = nextHeights[prevIdx];
      nextHeights[prevIdx] = nextHeights[idx];
      nextHeights[idx] = tmp;
      idx = prevIdx;
    } else {
      break;
    }
  }

  while (idx < high) {
    const nextIdx = idx + 1;
    const nextHeight = nextHeights[nextIdx];
    if (nextHeight > 0 && draggedTop > slotWindowTop(idx) + nextHeight / 2) {
      const tmp = nextHeights[nextIdx];
      nextHeights[nextIdx] = nextHeights[idx];
      nextHeights[idx] = tmp;
      idx = nextIdx;
    } else {
      break;
    }
  }

  const translateY = draggedTop - slotWindowTop(idx);
  return { index: idx, translateY, heights: nextHeights };
}

/**
 * Returns a gentle per-tick scroll delta (vp) when the dragging finger approaches
 * the top or bottom edge of the list, or 0 outside the edge zones.
 */
export function computeDragAutoScrollDelta(
  fingerWindowY: number,
  listTop: number,
  listBottom: number,
  edgeZone: number = 72,
  maxSpeed: number = 12,
): number {
  if (listBottom <= listTop || edgeZone <= 0 || maxSpeed <= 0) return 0;
  if (fingerWindowY < listTop + edgeZone) {
    const ratio = Math.min(1, Math.max(0, (listTop + edgeZone - fingerWindowY) / edgeZone));
    return -Math.max(2, Math.round(maxSpeed * ratio));
  }
  if (fingerWindowY > listBottom - edgeZone) {
    const ratio = Math.min(1, Math.max(0, (fingerWindowY - (listBottom - edgeZone)) / edgeZone));
    return Math.max(2, Math.round(maxSpeed * ratio));
  }
  return 0;
}

/**
 * Stops edge auto-scrolling when the dragged card is already at its group's first/last slot
 * and scrolling further would carry that slot out of the visible viewport.
 */
export function shouldStopDragAutoScroll(
  speed: number,
  currentIndex: number,
  minIndex: number,
  maxIndex: number,
  slotTop: number,
  slotHeight: number,
  viewTop: number,
  viewBottom: number,
): boolean {
  if (speed === 0 || viewBottom <= viewTop) return true;
  const safeHeight = slotHeight > 0 ? slotHeight : 0;
  const slotBottom = slotTop + safeHeight;
  const guard = Math.min(safeHeight, 48);
  if (speed > 0 && currentIndex >= maxIndex) {
    return slotBottom <= viewBottom || slotTop <= viewTop + guard;
  }
  if (speed < 0 && currentIndex <= minIndex) {
    return slotTop >= viewTop || slotBottom >= viewBottom - guard;
  }
  return false;
}

export interface IdentifiableItem {
  id: string;
}

export function baseBotChatScreenOrder<T extends IdentifiableItem>(
  beforeListed: ReadonlyArray<T>,
  liveListed: ReadonlyArray<T>,
): T[] {
  const liveById = new Map<string, T>();
  for (let i = 0; i < liveListed.length; i++) {
    liveById.set(liveListed[i].id, liveListed[i]);
  }
  const out: T[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < beforeListed.length; i++) {
    const id = beforeListed[i].id;
    const live = liveById.get(id);
    if (live !== undefined && !seen.has(id)) {
      out.push(live);
      seen.add(id);
    }
  }
  for (let i = 0; i < liveListed.length; i++) {
    const item = liveListed[i];
    if (!seen.has(item.id)) {
      out.push(item);
      seen.add(item.id);
    }
  }
  return out;
}
