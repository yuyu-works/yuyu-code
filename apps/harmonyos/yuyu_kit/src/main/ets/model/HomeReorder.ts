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
