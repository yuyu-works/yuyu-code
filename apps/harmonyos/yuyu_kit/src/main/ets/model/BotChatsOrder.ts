// Which state of a Bot its chats are shown from, when states come late over a slow connection.

import { appendChats, botChatPagesEqual, keepingPages } from './BotChatPages';
import type { BotChatPageCursor, BotChatsResult } from './BotChatPages';
import { withBotChatsOf } from './BotModels';
import type { BotView } from './BotModels';

/** Where the shown chats of a Bot come from. */
interface BotChatsSource {
  // Compare host windows to host windows, even after the list has read further.
  bot: BotView;
  loaded?: BotView;
  /** `taken` once they were, so a list can tell whether that was after it was asked for. */
  seq: number;
  /** The `bot.changed` of an answer is still to come, so others may come before it that are older. */
  ahead: boolean;
}

function keyOf(bot: BotView): string {
  return `${bot.hostId}/${bot.id}`;
}

function botKey(hostId: string, botId: string): string {
  return `${hostId}/${botId}`;
}

/** When a Bot or one of its chats last changed, by its host's clock. */
function changedAt(bot: BotView): number {
  let at = bot.updatedAt;
  const chats = bot.chats ?? [];
  for (let i = 0; i < chats.length; i++) at = Math.max(at, chats[i].updatedAt);
  return at;
}

function sameChats(a: BotView, b: BotView): boolean {
  return changedAt(a) === changedAt(b) && a.mainSessionId === b.mainSessionId &&
    a.defaultChatId === b.defaultChatId && JSON.stringify(a.chats ?? []) === JSON.stringify(b.chats ?? []) &&
    botChatPagesEqual(a.chatPage, b.chatPage);
}

/** Two changes can share a millisecond, so other chats at the same time are not newer. */
function hasOlderChats(bot: BotView, shown: BotView): boolean {
  return changedAt(bot) <= changedAt(shown) && !sameChats(bot, shown);
}

/**
 * Keeps an older state of a Bot from undoing the chats already shown, by the same rule as the
 * desktop app's `stores/bots.ts` and the iOS app's `BotChatsOrder`.
 *
 * A short answer overtakes the `bot.changed` events queued before it, and a list is read a while
 * before it comes. Such an older state gives everything but its chats. Its host's clock tells which
 * is newer, unless the order does: a host sends its events in order and that of a change before its
 * answer, so once that event is here later ones are newer whatever their times, as with a clock set
 * back. So is a list asked for since, but it overtakes the queued events too, which still come after
 * it. What was queued for a connection never comes over a new one.
 */
export class BotChatsOrder {
  private sources: Map<string, BotChatsSource> = new Map();
  private takes: number = 0;

  /** How often chats were taken from a state. */
  get taken(): number {
    return this.takes;
  }

  /** Sequence number of the last accepted state for `(hostId, botId)`, or undefined if unknown. */
  sequenceOf(hostId: string, botId: string): number | undefined {
    return this.sources.get(botKey(hostId, botId))?.seq;
  }

  /** What to show of a Bot from the answer to a call. */
  answered(bot: BotView): BotView {
    const shown = this.sources.get(keyOf(bot));
    // Answers can overtake each other too.
    if (shown !== undefined && shown.ahead && changedAt(bot) < changedAt(shown.bot)) {
      return this.withHostChats(bot);
    }
    return this.take(bot, shown === undefined || shown.ahead || !sameChats(bot, shown.bot));
  }

  /** What to show of a Bot from its host's own `bot.changed`. */
  pushed(bot: BotView): BotView {
    const shown = this.sources.get(keyOf(bot));
    if (shown !== undefined && shown.ahead && hasOlderChats(bot, shown.bot)) return this.withHostChats(bot);
    return this.take(bot, false);
  }

  /** What to show of a Bot from a list; `askedAt` is what `taken` was when it was asked for. */
  listed(bot: BotView, askedAt: number): BotView {
    const shown = this.sources.get(keyOf(bot));
    if (shown !== undefined && shown.seq > askedAt && hasOlderChats(bot, shown.bot)) {
      return this.withHostChats(bot);
    }
    return this.take(bot, shown !== undefined && shown.ahead);
  }

  /** The Bot with the newest chats its host has given, including loaded older pages. */
  withHostChats(bot: BotView): BotView {
    const source = this.sources.get(keyOf(bot));
    if (source === undefined) return bot;
    return withBotChatsOf(bot, source.loaded ?? source.bot);
  }

  /** Appends an older page when no newer state arrived for this Bot since `askedAt`. */
  append(
    hostId: string,
    botId: string,
    result: BotChatsResult,
    archived: boolean,
    before: BotChatPageCursor,
    askedAt: number,
  ): boolean {
    const source = this.sources.get(botKey(hostId, botId));
    if (source === undefined || source.seq > askedAt || source.loaded === undefined) return false;
    const next = appendChats(source.loaded, result, archived, before);
    if (next === undefined) return false;
    source.loaded = next;
    return true;
  }

  /** The host is on a new connection. */
  reconnected(hostId: string): void {
    this.sources.forEach((shown: BotChatsSource): void => {
      if (shown.bot.hostId === hostId) {
        shown.ahead = false;
        shown.loaded = undefined;
      }
    });
  }

  /** Forgets every Bot that is not among `bots`. */
  keepOnly(bots: BotView[]): void {
    const kept = new Set<string>();
    for (let i = 0; i < bots.length; i++) kept.add(keyOf(bots[i]));
    const known = Array.from(this.sources.keys());
    for (let i = 0; i < known.length; i++) {
      if (!kept.has(known[i])) this.sources.delete(known[i]);
    }
  }

  private take(bot: BotView, ahead: boolean): BotView {
    this.takes++;
    const key = keyOf(bot);
    const previous = this.sources.get(key)?.loaded;
    const loaded = keepingPages(bot, previous);
    this.sources.set(key, {
      bot,
      loaded: bot.chatPage === undefined ? undefined : loaded,
      seq: this.takes,
      ahead,
    });
    return loaded;
  }
}
