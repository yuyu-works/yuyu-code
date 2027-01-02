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

export interface HeadingDragCompensation {
  scrollY: number;
  shortfall: number;
  guardBeforeSwap: boolean;
}

/**
 * Computes the same-frame scroll offset needed to keep the dragged heading stationary under
 * the finger when blocks above it collapse to one line. When the list is too short to
 * compensate fully (shortfall > 0), `guardBeforeSwap` tells the caller to wait for further
 * finger movement before committing a swap.
 */
export function computeHeadingDragCompensation(
  currentScrollY: number,
  removedAbove: number,
  maxScrollAfter: number = Number.POSITIVE_INFINITY,
): HeadingDragCompensation {
  const safeCurrent = currentScrollY > 0 ? currentScrollY : 0;
  const safeRemoved = removedAbove > 0 ? removedAbove : 0;
  const safeMax = maxScrollAfter >= 0 ? maxScrollAfter : 0;
  const desired = safeCurrent - safeRemoved;
  const scrollY = Math.max(0, Math.min(desired, safeMax));
  const shortfall = Math.abs(desired - scrollY);
  return { scrollY, shortfall, guardBeforeSwap: shortfall > 0.5 };
}

/**
 * Computes the scroll offset after temporarily collapsed groups re-expand on drop,
 * using purely list order and row heights (never recycled component geometry) so the
 * freshly dropped heading stays visible at the same screen Y.
 */
export function computeHeadingDropRestoreScroll(
  dropScrollY: number,
  collapsedAbove: number,
  expandedAbove: number,
  maxScrollAfter: number = Number.POSITIVE_INFINITY,
): number {
  const safeDrop = dropScrollY > 0 ? dropScrollY : 0;
  const safeCollapsed = collapsedAbove > 0 ? collapsedAbove : 0;
  const safeExpanded = expandedAbove > 0 ? expandedAbove : 0;
  const safeMax = maxScrollAfter >= 0 ? maxScrollAfter : 0;
  const screenY = safeCollapsed - safeDrop;
  const desired = safeExpanded - screenY;
  return Math.max(0, Math.min(desired, safeMax));
}

/**
 * Builds the full base chat list for a Bot's first manual drag: keeps the exact screen order
 * seen when the drag began (filtered to still-live chats), appending any brand-new chats at
 * the end, so unrelated chats never re-sort by time or status on the first drag.
 */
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
