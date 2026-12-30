// Paging cursors, window merging, and page validation for Bot chat lists.
// Mirrors src/shared/bot-paging.ts and apps/ios/Packages/YuyuKit/Sources/YuyuKit/BotChatPages.swift.
// Pure ArkTS-strict TypeScript (no object spread, no any/unknown).

import { allBotChats, copyOfBot } from './BotModels';
import type { BotView } from './BotModels';
import type { BotChat } from './BotModelsV2';

export interface BotChatPageCursor {
  at: number;
  id: string;
}

export interface BotChatPageMark {
  total: number;
  before: BotChatPageCursor | null;
}

export interface BotChatPage {
  open: BotChatPageMark;
  archived: BotChatPageMark;
  removed: string[];
}

export interface BotChatsResult {
  chats: BotChat[];
  before: BotChatPageCursor | null;
}

export const BOT_CHATS_PAGE_LIMIT = 50;
export const BOT_CHAT_PAGE_MAX_STEPS = 10;

export type BotChatsLoadOutcome = 'done' | 'more' | 'cancelled' | 'failed';

export interface BotChatPagerEnv {
  isValid: () => boolean;
  liveBot: () => BotView | undefined;
  taken: () => number;
  sequenceOf: () => number | undefined;
  fetchPage: (before: BotChatPageCursor) => Promise<BotChatsResult | undefined>;
  append: (result: BotChatsResult, before: BotChatPageCursor, askedAt: number) => boolean;
}

/** True when `a` sorts strictly older than `b`, matching `src/shared/bot-paging.ts`. */
export function isBotChatCursorOlder(a: BotChatPageCursor, b: BotChatPageCursor): boolean {
  return a.at < b.at || (a.at === b.at && a.id < b.id);
}

export function botChatCursorsEqual(
  a: BotChatPageCursor | null | undefined,
  b: BotChatPageCursor | null | undefined,
): boolean {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  return a.at === b.at && a.id === b.id;
}

export function botChatPagesEqual(a: BotChatPage | undefined, b: BotChatPage | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if (a.open.total !== b.open.total || !botChatCursorsEqual(a.open.before, b.open.before)) return false;
  if (a.archived.total !== b.archived.total || !botChatCursorsEqual(a.archived.before, b.archived.before)) return false;
  if (a.removed.length !== b.removed.length) return false;
  for (let i = 0; i < a.removed.length; i++) {
    if (a.removed[i] !== b.removed[i]) return false;
  }
  return true;
}

export function botChatCursorOf(chat: BotChat): BotChatPageCursor {
  return { at: chat.updatedAt, id: chat.id };
}

function cloneCursor(cursor: BotChatPageCursor | null): BotChatPageCursor | null {
  return cursor === null ? null : { at: cursor.at, id: cursor.id };
}

function cloneChatPage(page: BotChatPage): BotChatPage {
  return {
    open: { total: page.open.total, before: cloneCursor(page.open.before) },
    archived: { total: page.archived.total, before: cloneCursor(page.archived.before) },
    removed: page.removed.slice(),
  };
}

function countChatsInList(chats: ReadonlyArray<BotChat>, archived: boolean): number {
  let count = 0;
  for (let i = 0; i < chats.length; i++) {
    if (chats[i].archived === archived) count++;
  }
  return count;
}

export function openChatCount(bot: BotView): number {
  const loaded = countChatsInList(allBotChats(bot), false);
  const mark = bot.chatPage?.open;
  if (mark !== undefined && mark.before !== null) {
    return mark.total > loaded ? mark.total : loaded;
  }
  return loaded;
}

export function archivedChatCount(bot: BotView): number {
  const loaded = bot.chats !== undefined ? countChatsInList(bot.chats, true) : 0;
  const mark = bot.chatPage?.archived;
  if (mark !== undefined && mark.before !== null) {
    return mark.total > loaded ? mark.total : loaded;
  }
  return loaded;
}

export function botTotalChatCount(bot: BotView): number {
  return openChatCount(bot) + archivedChatCount(bot);
}

export function chatCursor(bot: BotView, archived: boolean): BotChatPageCursor | null {
  const page = bot.chatPage;
  const chats = bot.chats;
  if (page === undefined || chats === undefined) return null;
  const mark = archived ? page.archived : page.open;
  const before = mark.before;
  if (before === null || before.id.length === 0) return null;
  if (countChatsInList(chats, archived) >= mark.total) return null;
  return before;
}

/**
 * A fresh host window may omit older chats by age. Keep only those outside it, never a removal
 * or an older copy of a chat that moved between lists.
 */
export function keepingPages(bot: BotView, previous: BotView | undefined): BotView {
  if (
    previous === undefined ||
    previous.createdAt !== bot.createdAt ||
    previous.chats === undefined ||
    previous.chatPage === undefined ||
    bot.chatPage === undefined ||
    bot.chats === undefined
  ) {
    return bot;
  }
  const known = previous.chats;
  const loaded = previous.chatPage;
  const chats = bot.chats;
  const page = cloneChatPage(bot.chatPage);
  const mergedChats = chats.slice();

  const excluded = new Set<string>();
  for (let i = 0; i < chats.length; i++) excluded.add(chats[i].id);
  for (let i = 0; i < page.removed.length; i++) excluded.add(page.removed[i]);

  const lists: boolean[] = [false, true];
  for (let li = 0; li < lists.length; li++) {
    const archived = lists[li];
    const mark = archived ? page.archived : page.open;
    const start = mark.before;
    if (start === null) continue;

    const prior: BotChat[] = [];
    const older: BotChat[] = [];
    let hasOverlap = false;
    for (let i = 0; i < known.length; i++) {
      const chat = known[i];
      if (chat.archived !== archived) continue;
      prior.push(chat);
      const cursor = botChatCursorOf(chat);
      if (!isBotChatCursorOlder(cursor, start)) {
        hasOverlap = true;
      } else if (!excluded.has(chat.id)) {
        older.push(chat);
      }
    }

    const count = countChatsInList(chats, archived) + older.length;
    if (count > mark.total) continue;

    for (let i = 0; i < older.length; i++) mergedChats.push(older[i]);

    // A disjoint new window leaves a gap. Start at its edge instead of skipping that gap.
    const prevMark = archived ? loaded.archived : loaded.open;
    const end = prevMark.before;
    if (count === mark.total) {
      mark.before = null;
    } else if (end !== null && isBotChatCursorOlder(end, start) && hasOverlap) {
      mark.before = cloneCursor(end);
    }
  }

  const copy = copyOfBot(bot);
  copy.chats = mergedChats;
  copy.chatPage = page;
  return copy;
}

/** Validates and appends one page of older chats; returns undefined when rejected. */
export function appendChats(
  bot: BotView,
  result: BotChatsResult,
  archived: boolean,
  before: BotChatPageCursor,
): BotView | undefined {
  const currentCursor = chatCursor(bot, archived);
  if (currentCursor === null || !botChatCursorsEqual(currentCursor, before)) return undefined;
  if (bot.chatPage === undefined || bot.chats === undefined) return undefined;
  if (result.chats.length === 0 || result.chats.length > BOT_CHATS_PAGE_LIMIT) return undefined;

  for (let i = 0; i < result.chats.length; i++) {
    const chat = result.chats[i];
    if (chat.id.length === 0 || chat.archived !== archived) return undefined;
    if (!isBotChatCursorOlder(botChatCursorOf(chat), before)) return undefined;
  }

  if (result.before !== null) {
    const last = result.chats[result.chats.length - 1];
    if (!botChatCursorsEqual(result.before, botChatCursorOf(last))) return undefined;
  }

  const page = cloneChatPage(bot.chatPage);
  const chats = bot.chats.slice();
  const seen = new Set<string>();
  for (let i = 0; i < chats.length; i++) seen.add(chats[i].id);
  for (let i = 0; i < page.removed.length; i++) seen.add(page.removed[i]);

  for (let i = 0; i < result.chats.length; i++) {
    const chat = result.chats[i];
    if (!seen.has(chat.id)) {
      seen.add(chat.id);
      chats.push(chat);
    }
  }

  const mark = archived ? page.archived : page.open;
  const count = countChatsInList(chats, archived);
  const total = mark.total;
  if (count > total || (result.before === null && count !== total)) return undefined;
  mark.before = count === total ? null : cloneCursor(result.before);

  const copy = copyOfBot(bot);
  copy.chats = chats;
  copy.chatPage = page;
  return copy;
}

/**
 * Loads up to `BOT_CHAT_PAGE_MAX_STEPS` pages of older chats for one Bot list.
 * Discards a page and retries from the fresh cursor when the Bot's state changed mid-flight;
 * counts that attempt toward the 10-step cap. Fails only on transport errors or rejected pages
 * whose Bot state did not change.
 */
export async function loadBotChatPages(
  env: BotChatPagerEnv,
  archived: boolean,
): Promise<BotChatsLoadOutcome> {
  for (let step = 0; step < BOT_CHAT_PAGE_MAX_STEPS; step++) {
    if (!env.isValid()) return 'cancelled';
    const bot = env.liveBot();
    if (bot === undefined) return 'cancelled';
    const before = chatCursor(bot, archived);
    if (before === null) return 'done';
    const seqAtAsk = env.sequenceOf();
    if (seqAtAsk === undefined) return 'cancelled';
    const askedAt = env.taken();

    let page: BotChatsResult | undefined;
    try {
      page = await env.fetchPage(before);
    } catch {
      return env.isValid() ? 'failed' : 'cancelled';
    }

    if (!env.isValid()) return 'cancelled';
    if (env.sequenceOf() !== seqAtAsk) {
      continue;
    }
    if (page === undefined) return 'failed';
    if (!env.append(page, before, askedAt)) return 'failed';
  }
  if (!env.isValid()) return 'cancelled';
  const finalBot = env.liveBot();
  if (finalBot === undefined) return 'cancelled';
  return chatCursor(finalBot, archived) !== null ? 'more' : 'done';
}
