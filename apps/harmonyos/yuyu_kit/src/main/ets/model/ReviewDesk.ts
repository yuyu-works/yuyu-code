// Which waiting item the Overview detail page shows, and whether an answer given on the page may
// still be sent. The page draws `view` and nothing else, so the position, the text and the buttons
// always come from the same item.

import type { OverviewReviewFilter } from './AgentInboxModels';

/** What the page draws at one moment. */
export interface ReviewView<T> {
  /** The item shown; none when nothing waits, or when the one shown waits no longer. */
  item?: T;
  /** Its place in the queue from 0, or -1 without an item. */
  index: number;
  count: number;
  /** The item shown before is no longer waiting, and the user has not moved on yet. */
  gone: boolean;
}

/**
 * Which item is drawn. The title of the item says so itself, from the values it draws, so this stays
 * behind with the title when ArkUI leaves an old one on the page while the buttons are new.
 */
export class DrawnItem {
  /** What `ReviewDesk.idOf` gives for the item; undefined while none is drawn. */
  id: string | undefined = undefined;
  private title: number = 0;
  private titles: number = 0;

  /** A title appeared; the returned number names it in the calls below. */
  enter(id: string): number {
    this.titles += 1;
    this.title = this.titles;
    this.id = id;
    return this.title;
  }

  /** The title draws another item now. */
  change(title: number, id: string): void {
    if (title === this.title) this.id = id;
  }

  /** The title is gone. The next one may have appeared before. */
  leave(title: number): void {
    if (title === this.title) this.id = undefined;
  }
}

/** Nothing was sent: the item on the screen is not the one the answer goes to. */
export class AnswerNotShown extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnswerNotShown';
  }
}

/** Throws `AnswerNotShown` unless the item on the screen is the one `sentTo`, a request, belongs to. */
export type AnswerCheck = (sentTo: string) => void;

/** The last step of an answer: checks it, then sends it at once, with nothing in between. */
export async function sendAnswer<R>(sentTo: string, check: AnswerCheck | undefined, send: () => Promise<R>): Promise<R> {
  if (check !== undefined) check(sentTo);
  return await send();
}

/** How long a request that took the place of another one by itself takes no answer. */
export const SECOND_TAP_MS: number = 600;

/**
 * Keeps the second tap of a quick double tap from answering the request that came up in between,
 * which nobody has read. One per place that goes on to the next request by itself.
 */
export class SecondTap {
  private id: string | undefined = undefined;
  private since: number = Number.NEGATIVE_INFINITY;

  /** `id`, a request, is shown now. Another one than before came up by itself. */
  show(id: string, now: number): void {
    if (this.id === id) return;
    if (this.id !== undefined) this.since = now;
    this.id = id;
  }

  /** `id` appeared in place by itself (first popup or Allow replacing Expand), so taps pause. */
  appear(id: string, now: number): void {
    this.id = id;
    this.since = now;
  }

  /** The user went to `id` themselves, so it can be answered at once. */
  choose(id: string): void {
    this.id = id;
    this.since = Number.NEGATIVE_INFINITY;
  }

  /** Remaining milliseconds while taps on `id` are paused; 0 when ready to answer. */
  remainingMs(id: string, now: number): number {
    if (id.length === 0 || id !== this.id) return 0;
    const left = SECOND_TAP_MS - (now - this.since);
    return left > 0 ? left : 0;
  }

  /** Whether `id` is currently in its cooldown window without mutating state. */
  isCooling(id: string, now: number): boolean {
    return this.remainingMs(id, now) > 0;
  }

  /** Whether a tap that answers `id` now is dropped. */
  drops(id: string, now: number): boolean {
    this.show(id, now);
    return now - this.since < SECOND_TAP_MS;
  }
}

/**
 * Where a pager stands once its list changed: still on the item shown, or, when that one is gone, on
 * the item that took its place.
 */
export function pagerIndex(ids: string[], shownId: string, index: number): number {
  const at = ids.indexOf(shownId);
  return at >= 0 ? at : Math.max(0, Math.min(index, ids.length - 1));
}

export class ReviewDesk<T> {
  view: ReviewView<T> = { index: -1, count: 0, gone: false };
  /** The key of the item to show; empty for the first one. */
  key: string = '';
  private readonly keyOf: (item: T) => string;
  private readonly answerIdOf: (item: T) => string;
  private readonly takes: (item: T, sentTo: string) => boolean;
  /** The queue when it last held the item shown. */
  private order: string[] = [];
  private lastIndex: number = 0;

  /**
   * `answerIdOf` names what an answer on the item goes to; it differs once the computer asks
   * something else under the same key. `takes` tells whether a request is the one of the item.
   */
  constructor(
    keyOf: (item: T) => string,
    answerIdOf: (item: T) => string,
    takes: (item: T, sentTo: string) => boolean,
  ) {
    this.keyOf = keyOf;
    this.answerIdOf = answerIdOf;
    this.takes = takes;
  }

  /** Names the item together with what it asks; the title drawn for it carries this. */
  idOf(item: T): string {
    return `${this.keyOf(item)}\u0001${this.answerIdOf(item)}`;
  }

  /** Shows the item with this key. */
  open(key: string, items: T[]): void {
    this.key = key;
    this.refresh(items);
  }

  /**
   * Takes the queue as it is now. An item that waits no longer is never replaced by another one
   * here: a finger on its way to a button would answer the wrong one. While an answer to it is
   * being sent (`answering`) the item stays, as the list may drop it before the answer is back.
   */
  refresh(items: T[], answering: boolean = false): void {
    let index = -1;
    if (this.key.length === 0) {
      index = items.length > 0 ? 0 : -1;
    } else {
      index = items.findIndex((item: T): boolean => this.keyOf(item) === this.key);
      if (index < 0) {
        // A session's row is split into its requests once they are read.
        index = items.findIndex((item: T): boolean => this.keyOf(item).startsWith(`${this.key}::`));
      }
    }
    if (index >= 0) {
      this.key = this.keyOf(items[index]);
      this.lastIndex = index;
      this.order = items.map((item: T): string => this.keyOf(item));
      this.view = { item: items[index], index, count: items.length, gone: false };
      return;
    }
    const shown = this.view.item;
    if (answering && shown !== undefined && this.keyOf(shown) === this.key) return;
    this.view = { index: -1, count: items.length, gone: this.key.length > 0 };
  }

  /** Moves to the next (1) or the previous (-1) item. */
  step(delta: number, items: T[]): void {
    if (items.length === 0) {
      this.refresh(items);
      return;
    }
    const at = items.findIndex((item: T): boolean => this.keyOf(item) === this.key);
    // Without the item shown, the one that took its place is the next.
    const from = at >= 0 ? at : (delta > 0 ? this.lastIndex - 1 : this.lastIndex);
    const next = (((from + delta) % items.length) + items.length) % items.length;
    this.open(this.keyOf(items[next]), items);
  }

  /**
   * Moves on from an item that was answered or put off, to the one that came after it. When the
   * user went to another item meanwhile, that one stays. False when nothing else waits.
   */
  moveOn(answeredKey: string, items: T[]): boolean {
    if (this.key !== answeredKey) {
      this.refresh(items);
      return true;
    }
    const rest = items.filter((item: T): boolean => this.keyOf(item) !== answeredKey);
    if (rest.length === 0) {
      this.key = '';
      this.refresh(rest);
      return false;
    }
    const at = this.order.indexOf(answeredKey);
    let next = this.keyOf(rest[0]);
    for (let i = 1; at >= 0 && i < this.order.length; i++) {
      const key = this.order[(at + i) % this.order.length];
      if (rest.some((item: T): boolean => this.keyOf(item) === key)) {
        next = key;
        break;
      }
    }
    this.open(next, items);
    return true;
  }

  /**
   * Whether the buttons of `tapped` may answer: `drawn`, the item on the screen, is that item, and in
   * `live`, the queue read just now, it still asks the same.
   */
  mayAnswer(tapped: T, drawn: string | undefined, live: T[]): boolean {
    const id = this.idOf(tapped);
    return this.isShown(id, drawn) && live.some((item: T): boolean => this.idOf(item) === id);
  }

  /** Whether an answer of `tapped` may go to the request `sentTo`; asked in the moment it is sent. */
  maySend(tapped: T, drawn: string | undefined, sentTo: string): boolean {
    return this.isShown(this.idOf(tapped), drawn) && this.takes(tapped, sentTo);
  }

  private isShown(id: string, drawn: string | undefined): boolean {
    const shown = this.view.item;
    return shown !== undefined && this.idOf(shown) === id && drawn === id;
  }
}

/** The filter bar shows from this many waiting items on. */
export const REVIEW_FILTER_MIN_ITEMS: number = 4;

/**
 * The filter in effect: the one picked, unless its chip is no longer on the page, as the list
 * would stay empty with no way to show the rest.
 */
export function activeReviewFilter(
  picked: OverviewReviewFilter,
  total: number,
  matching: number,
): OverviewReviewFilter {
  return total < REVIEW_FILTER_MIN_ITEMS || matching === 0 ? 'all' : picked;
}
