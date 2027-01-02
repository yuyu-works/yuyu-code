// Device-local manual order of a Bot's chats, ported 1:1 from src/shared/bot-chat-order.ts.
// Pure ArkTS-strict TypeScript (no object spread, no any/unknown).

export interface BotChatOrder {
  ids: string[];
  /** Creation timestamp of the newest chat known when this order was saved. */
  newest: number;
}

export interface BotChatLists {
  /** Bots that expand every chat inline rather than only the first few. */
  all: Record<string, boolean>;
  /** Bots with a manual chat order; absent means ordered by activity. */
  order: Record<string, BotChatOrder>;
}

export interface OrderedBotChat {
  id: string;
  createdAt: number;
}

/**
 * The main chat, then the others by activity. In a user order they stay where they were
 * put: chats created after `order.newest` follow the main chat, and older ones loaded later go last.
 */
export function orderBotChats<T extends OrderedBotChat>(
  chats: ReadonlyArray<T>,
  mainId: string | null,
  order: BotChatOrder | undefined,
  activityAt: (chat: T) => number,
): T[] {
  const lead: T[] = [];
  const others: T[] = [];
  for (let i = 0; i < chats.length; i++) {
    if (chats[i].id === mainId) lead.push(chats[i]);
    else others.push(chats[i]);
  }
  const byActivity = (a: T, b: T): number => activityAt(b) - activityAt(a);
  if (order === undefined) {
    others.sort(byActivity);
    return lead.concat(others);
  }
  const places = new Map<string, number>();
  for (let i = 0; i < order.ids.length; i++) {
    if (!places.has(order.ids[i])) places.set(order.ids[i], i);
  }
  const placed: T[] = [];
  const newer: T[] = [];
  const older: T[] = [];
  for (let i = 0; i < others.length; i++) {
    const chat = others[i];
    if (places.has(chat.id)) {
      placed.push(chat);
    } else if (chat.createdAt > order.newest) {
      newer.push(chat);
    } else {
      older.push(chat);
    }
  }
  newer.sort((a: T, b: T): number => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return a.id.localeCompare(b.id);
  });
  placed.sort((a: T, b: T): number => (places.get(a.id) ?? 0) - (places.get(b.id) ?? 0));
  older.sort(byActivity);
  return lead.concat(newer, placed, older);
}

/** The order after `id` was dropped on `target`'s place in the chats as listed. */
export function moveBotChat<T extends OrderedBotChat>(
  listed: ReadonlyArray<T>,
  id: string,
  target: string,
  before: BotChatOrder | undefined,
): BotChatOrder | undefined {
  const ids: string[] = [];
  for (let i = 0; i < listed.length; i++) ids.push(listed[i].id);
  const from = ids.indexOf(id);
  const to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return before;
  const moved = ids.splice(from, 1);
  ids.splice(to, 0, moved[0]);
  // A chat archived meanwhile keeps its place behind the chat it followed, for when it is restored.
  const here = new Set<string>(ids);
  if (before !== undefined) {
    for (let i = 0; i < before.ids.length; i++) {
      const gone = before.ids[i];
      if (here.has(gone)) continue;
      const after = i > 0 ? before.ids[i - 1] : undefined;
      const pos = after === undefined ? 0 : ids.indexOf(after) + 1;
      ids.splice(pos, 0, gone);
      here.add(gone);
    }
  }
  let newest = before !== undefined ? before.newest : 0;
  for (let i = 0; i < listed.length; i++) {
    if (listed[i].createdAt > newest) newest = listed[i].createdAt;
  }
  return { ids, newest };
}

interface RawBotChatOrder {
  ids?: Object;
  newest?: Object;
}

interface RawBotChatLists {
  all?: Object;
  order?: Object;
}

export function parseBotChatOrder(value: Object | null | undefined): BotChatOrder | undefined {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as RawBotChatOrder;
  if (!Array.isArray(raw.ids)) return undefined;
  const rawIds = raw.ids as Object[];
  const ids: string[] = [];
  for (let i = 0; i < rawIds.length; i++) {
    if (typeof rawIds[i] === 'string') ids.push(rawIds[i] as string);
  }
  const newestVal = raw.newest;
  const newest = typeof newestVal === 'number' && Number.isFinite(newestVal) ? newestVal : 0;
  return { ids, newest };
}

export function parseBotChatLists(value: Object | null | undefined): BotChatLists {
  const lists: BotChatLists = { all: {}, order: {} };
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return lists;
  }
  const raw = value as RawBotChatLists;
  if (raw.all !== undefined && raw.all !== null && typeof raw.all === 'object' && !Array.isArray(raw.all)) {
    const allRec = raw.all as Record<string, Object>;
    const keys = Object.keys(allRec);
    for (let i = 0; i < keys.length; i++) {
      if (allRec[keys[i]] === true) lists.all[keys[i]] = true;
    }
  }
  if (raw.order !== undefined && raw.order !== null && typeof raw.order === 'object' && !Array.isArray(raw.order)) {
    const orderRec = raw.order as Record<string, Object>;
    const keys = Object.keys(orderRec);
    for (let i = 0; i < keys.length; i++) {
      const parsed = parseBotChatOrder(orderRec[keys[i]]);
      if (parsed !== undefined) lists.order[keys[i]] = parsed;
    }
  }
  return lists;
}

/** The lists without those of the Bots `gone` names; the same object when there are none. */
export function pruneBotChatLists(
  lists: BotChatLists,
  gone: (botId: string) => boolean,
): BotChatLists {
  const allKeys = Object.keys(lists.all);
  const orderKeys = Object.keys(lists.order);
  let anyGone = false;
  for (let i = 0; i < allKeys.length; i++) {
    if (gone(allKeys[i])) { anyGone = true; break; }
  }
  if (!anyGone) {
    for (let i = 0; i < orderKeys.length; i++) {
      if (gone(orderKeys[i])) { anyGone = true; break; }
    }
  }
  if (!anyGone) return lists;
  const nextAll: Record<string, boolean> = {};
  for (let i = 0; i < allKeys.length; i++) {
    if (!gone(allKeys[i])) nextAll[allKeys[i]] = lists.all[allKeys[i]];
  }
  const nextOrder: Record<string, BotChatOrder> = {};
  for (let i = 0; i < orderKeys.length; i++) {
    if (!gone(orderKeys[i])) nextOrder[orderKeys[i]] = lists.order[orderKeys[i]];
  }
  return { all: nextAll, order: nextOrder };
}


export type OwnerOrdersTransition = 'same' | 'adopt' | 'hold' | 'separate';

interface ParsedOwnerKey {
  scope: string;
  account: string;
}

function parseOwnerKey(owner: string): ParsedOwnerKey {
  if (!owner) return { scope: '', account: '' };
  try {
    const parsed = JSON.parse(owner) as Object;
    if (Array.isArray(parsed) && parsed.length >= 2) {
      const items = parsed as Object[];
      const scope = typeof items[0] === 'string' ? items[0] as string : '';
      const account = typeof items[1] === 'string' ? items[1] as string : '';
      return { scope, account };
    }
  } catch {
    // Non-JSON legacy owner key: treat as scope with empty account.
  }
  return { scope: owner, account: '' };
}

/**
 * Decides how stored Bot chat orders transition between `savedOwner` and `nextOwner`.
 * Signed-out -> signed-in adopts existing orders; cold-start unreadable login holds them
 * without clearing; only switching server scope or switching from one account to another separates.
 */
export function ownerOrdersTransition(savedOwner: string, nextOwner: string): OwnerOrdersTransition {
  if (savedOwner === nextOwner) return 'same';
  const saved = parseOwnerKey(savedOwner);
  const next = parseOwnerKey(nextOwner);
  if (saved.scope !== next.scope) return 'separate';
  if (saved.account === next.account) return 'same';
  if (saved.account === '' && next.account !== '') return 'adopt';
  if (saved.account !== '' && next.account === '') return 'hold';
  return 'separate';
}
