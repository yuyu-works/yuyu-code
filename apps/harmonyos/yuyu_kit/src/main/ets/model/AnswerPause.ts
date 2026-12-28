// Holds answer buttons back for a moment when they have only just come up: a tap or a key meant
// for what stood there, or the second tap on what opened them, must not answer.
//
// They work at once only from one settled request to the next: when the user turned to it by hand,
// or answered the settled one before it on this device (unless an intervening waiting request came
// up, or the next one is a Bot approval, decision, or task step). Everything else waits: a page or
// a sheet that opens, a request that takes the composer's place, a command expanded to be read
// whole, cards that moved when one arrived on top or went unhandled, and answers replacing a
// loading placeholder once read.

import type { OpenRequest } from './OpenRequests';

/** How long the answer buttons take no taps when one request takes another's place. Same on every platform. */
export const ANSWER_PAUSE_MS: number = 600;

/** Extra room while a sheet, page, or dock slides into place. Same on every platform. */
export const SLIDE_PAUSE_MS: number = 250;

/** How long newly opened or revealed answer buttons wait (0.85s, matching iOS). */
export const OPEN_PAUSE_MS: number = ANSWER_PAUSE_MS + SLIDE_PAUSE_MS;

/** The same for a request that comes up while a message is written, counted once the keyboard has gone. */
export const WRITING_PAUSE_MS: number = 1000;

/** Counting starts after this long at the latest, should nothing tell that the keyboard has gone. */
export const KEYBOARD_LIMIT_MS: number = 1000;

/** How long an answer that arrived still explains why its request went away. */
export const OWN_ANSWER_MS: number = 10000;

/** A request as a page shows it. */
export interface AskedRequest {
  /** Differs whenever the buttons answer something else. */
  key: string;
  /** The names an answer to it is sent under; see `answerNameOf`. */
  answers: string[];
  /** The page has moved to it but cannot show yet what it asks. */
  loading?: boolean;
  /** True when an own answer to the prior request must not let this one through without waiting. */
  waitsAfterAnswer?: boolean;
}

/** An entry's id is only known to be unique within its session. */
function entryAnswerName(sessionId: string, entryId: string): string {
  return `${sessionId.substring(sessionId.indexOf('/') + 1)}\n${entryId}`;
}

/** The names under which an answer to `request` may be sent. `sessionId` with or without its computer. */
export function answerNamesOf(sessionId: string, request: OpenRequest): string[] {
  const names: string[] = [entryAnswerName(sessionId, request.entryId)];
  const entry = request.entry;
  const ids: (string | undefined)[] = [
    entry?.permission?.requestId,
    entry?.question?.requestId,
    entry?.botWorkRequest?.permission?.requestId,
    entry?.botDelivery?.requestId,
    entry?.botChannelReply?.replyId,
    request.suggestion?.id,
  ];
  for (const id of ids) {
    if (id !== undefined && id.length > 0) names.push(id);
  }
  return names;
}

export function askedRequestOf(sessionId: string, request: OpenRequest, waitsAfterAnswer?: boolean): AskedRequest {
  const asked: AskedRequest = { key: `${sessionId}\n${request.id}`, answers: answerNamesOf(sessionId, request) };
  if (waitsAfterAnswer === true) asked.waitsAfterAnswer = true;
  return asked;
}

const ANSWER_METHODS: string[] = [
  'permissions.respond', 'agentInbox.archive', 'agentInbox.later', 'bots.deliveryAction',
  'bots.channelReplyAnswer', 'computer.declineSetup', 'fileAccess.decline', 'fileAccess.dismissFallback',
  'genui.submit', 'genui.dismiss',
];

/** What a call to the computer answers, or an empty string when it answers nothing. */
export function answerNameOf(method: string, params: Record<string, unknown> | null): string {
  if (params === null) return '';
  if (!ANSWER_METHODS.includes(method) && !/\.answer([A-Z]|$)/.test(method)) return '';
  if (typeof params.sessionId === 'string' && typeof params.entryId === 'string') {
    return entryAnswerName(params.sessionId, params.entryId);
  }
  for (const id of [params.requestId, params.replyId, params.id]) {
    if (typeof id === 'string') return id;
  }
  return '';
}

/** The answers given on this phone: they tell a request answered here from one handled elsewhere. */
export class OwnAnswers {
  /** When each one arrived; 0 while it is on its way. */
  private readonly arrived: Map<string, number> = new Map();

  sending(name: string): void {
    if (name.length === 0) return;
    const now = Date.now();
    this.arrived.forEach((at: number, key: string): void => {
      if (at > 0 && now - at > OWN_ANSWER_MS) this.arrived.delete(key);
    });
    this.arrived.set(name, 0);
  }

  sent(name: string): void {
    if (this.arrived.has(name)) this.arrived.set(name, Date.now());
  }

  /** It did not count, so whatever takes the request away now is not this phone. */
  failed(name: string): void {
    this.arrived.delete(name);
  }

  has(names: string[]): boolean {
    return names.some((name: string): boolean => {
      const at = this.arrived.get(name);
      return at !== undefined && (at === 0 || Date.now() - at <= OWN_ANSWER_MS);
    });
  }
}

/**
 * Whether requests on cards under one another, from the top, still stand where the user looked at
 * them: those that went were answered on this device, and what came is only under the others.
 */
export function cardsStand(before: AskedRequest[], next: AskedRequest[], own: OwnAnswers): boolean {
  const nextKeys = new Set<string>();
  for (let i = 0; i < next.length; i++) nextKeys.add(next[i].key);
  const kept: AskedRequest[] = [];
  for (let i = 0; i < before.length; i++) {
    const card = before[i];
    if (nextKeys.has(card.key)) {
      kept.push(card);
    } else if (!own.has(card.answers)) {
      return false;
    }
  }
  if (kept.length === 0) return false;
  for (let i = 0; i < kept.length; i++) {
    if (next[i].key !== kept[i].key) return false;
  }
  return true;
}

function sameCardKeys(a: AskedRequest[], b: AskedRequest[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].key !== b[i].key) return false;
  }
  return true;
}

/** How a request came to stand where messages are written. */
export type DockEntry = 'asked' | 'cameUp' | 'cameUpWriting';

/**
 * The place at the bottom of a session, a Bot's chat, or a task, which holds either the composer
 * or the requests that wait. Tells a request that took the composer's place by itself from one the
 * user opened or returned to (which still waits `OPEN_PAUSE_MS` in `AnswerPause`).
 */
export class DockPlace {
  /** How the requests that stand there now, or did last, came up. */
  entry: DockEntry = 'asked';
  private shown: boolean = false;
  private composerStood: boolean = false;
  private read: boolean = false;

  /** The user opened this session, chat, or task. */
  open(): void {
    this.entry = 'asked';
    this.shown = false;
    this.composerStood = false;
    this.read = false;
  }

  /** The user goes back to the requests they had put aside. */
  ask(): void {
    this.entry = 'asked';
    this.shown = true;
  }

  /**
   * Told whenever something changed, before it is drawn. `read`: what waits is known from the computer
   * by now, so what comes after is new. `writing`: the composer has the focus.
   */
  update(shown: boolean, read: boolean, writing: boolean): void {
    if (shown && !this.shown) {
      const opened = !this.composerStood || (!this.read && !writing);
      this.entry = opened ? 'asked' : (writing ? 'cameUpWriting' : 'cameUp');
    }
    if (!shown) this.composerStood = true;
    this.shown = shown;
    // It stays true: a request that came while the connection was lost is a new one as well.
    if (read) this.read = true;
  }
}

type PauseStage = 'opening' | 'empty' | 'request';

/** The pause of one place that shows requests. */
export class AnswerPause {
  /** Taps on the answer buttons are dropped now. */
  waits: boolean = false;
  /** The request came up by itself where messages are written, and could not be answered yet. */
  comesUp: boolean = false;
  private readonly own: OwnAnswers;
  private readonly changed: (waits: boolean) => void;
  private stage: PauseStage = 'opening';
  /** The request the user has actually had time to read. */
  private settled: AskedRequest | undefined = undefined;
  /** The request currently on screen. */
  private shown: AskedRequest | undefined = undefined;
  /** A waiting request came up after `settled`, so answering `settled` no longer lets later ones through. */
  private passed: boolean = false;
  /** The user turned by hand to the next request while already settled. */
  private chose: boolean = false;
  private cardsSettled: boolean = false;
  private settledCards: AskedRequest[] = [];
  private cards: AskedRequest[] = [];
  /** How long the pause that is on lasts once it is counted. */
  private lasts: number = ANSWER_PAUSE_MS;
  /** The keyboard a message was written with is still going away. */
  private keyboardUp: boolean = false;
  /** True while holding answers after expanding the same request's hidden target text. */
  private revealing: boolean = false;
  /** False while the app is in the background; timers resume on foreground so answers never stick. */
  private active: boolean = true;
  /** When the current wait began, bounding `buttonsMoved` extensions against continuous layout loops. */
  private startedAt: number = 0;
  private deadline: number = 0;
  private timer: ReturnType<typeof setTimeout> | undefined = undefined;

  constructor(own: OwnAnswers, changed: (waits: boolean) => void) {
    this.own = own;
    this.changed = changed;
  }

  /** Nothing had settled on this page yet, so what comes up is what the user opened it for. */
  get isOpening(): boolean {
    return this.stage === 'opening' && !this.cardsSettled && !this.comesUp;
  }

  /** The current pause holds newly revealed answers for the same request, not a switched request. */
  get isRevealing(): boolean {
    return this.revealing;
  }

  /**
   * The user turned to another request by hand (e.g. pager arrows or swipe). Works at once only
   * from a settled request; while opening or empty, the newly shown answers still wait.
   */
  choose(): void {
    if (this.stage !== 'request') return;
    this.chose = true;
    this.passed = false;
    this.endKeepSettled();
  }

  /** The user left the page, or opened a different session, Bot, or item: the next one waits afresh. */
  leave(): void {
    this.stage = 'opening';
    this.settled = undefined;
    this.shown = undefined;
    this.passed = false;
    this.chose = false;
    this.cardsSettled = false;
    this.settledCards = [];
    this.cards = [];
    this.end();
  }

  /**
   * The user tapped to reveal the whole command or opened an inline approval detail: hold answers
   * briefly so a second tap meant for opening does not immediately allow what just appeared.
   */
  reveal(): void {
    this.comesUp = false;
    this.keyboardUp = false;
    this.revealing = true;
    this.lasts = OPEN_PAUSE_MS;
    this.start(OPEN_PAUSE_MS);
  }

  /** The request shown next came up as `entry` says; called before `show`. */
  comeUp(entry: DockEntry, keyboardUp: boolean): void {
    if (entry === 'asked') return;
    const writing = entry === 'cameUpWriting';
    this.comesUp = true;
    this.revealing = false;
    this.lasts = writing ? WRITING_PAUSE_MS : OPEN_PAUSE_MS;
    this.keyboardUp = writing && keyboardUp;
    this.start(this.keyboardUp ? KEYBOARD_LIMIT_MS + this.lasts : this.lasts);
  }

  keyboardGone(): void {
    if (!this.keyboardUp) return;
    this.keyboardUp = false;
    if (this.waits) this.start(this.lasts);
  }

  /** The buttons stand elsewhere than a moment ago: a request that comes up is counted from when they rest. */
  buttonsMoved(): void {
    if (!this.waits || !this.comesUp || this.keyboardUp) return;
    const now = Date.now();
    if (this.startedAt > 0 && now - this.startedAt >= KEYBOARD_LIMIT_MS) return;
    const restMs = this.lasts === OPEN_PAUSE_MS ? ANSWER_PAUSE_MS : this.lasts;
    this.schedule(restMs);
  }

  /** Pauses timers in background and reschedules on return so answers always become clickable again. */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.clearTimer();
      return;
    }
    if (this.waits) {
      const ms = this.keyboardUp ? KEYBOARD_LIMIT_MS + this.lasts : this.lasts;
      this.startedAt = Date.now();
      this.schedule(ms);
    }
  }

  /** For a page with one request at a time: the one it shows now, or none. */
  show(next: AskedRequest | undefined): void {
    if (next === undefined) {
      this.shown = undefined;
      this.settled = undefined;
      this.stage = 'empty';
      this.passed = false;
      this.chose = false;
      this.end();
      return;
    }

    if (next.loading === true) {
      this.shown = next;
      this.settled = undefined;
      this.stage = 'empty';
      this.passed = false;
      this.chose = false;
      if (!this.comesUp) this.end();
      return;
    }

    // Same concrete request redrawn: never start or extend a pause, but recover if a timer was dropped.
    if (this.shown !== undefined && this.shown.loading !== true && this.shown.key === next.key) {
      this.shown = next;
      this.chose = false;
      if (this.waits) {
        if (this.active && this.timer === undefined) this.schedule(this.remainingMs());
      } else if (this.stage === 'request') {
        this.settled = next;
      }
      return;
    }

    // Returned to the request the user already read (e.g. an answer did not go through).
    if (this.stage === 'request' && this.settled !== undefined && this.settled.key === next.key) {
      this.shown = next;
      this.settled = next;
      this.passed = false;
      this.chose = false;
      this.endKeepSettled();
      return;
    }

    this.shown = next;
    const skipWait = this.stage === 'request' && this.settled !== undefined && (
      this.chose ||
      (!this.passed && next.waitsAfterAnswer !== true && this.own.has(this.settled.answers))
    );
    if (skipWait) {
      this.settled = next;
      this.passed = false;
      this.chose = false;
      this.endKeepSettled();
      return;
    }

    this.chose = false;
    this.revealing = false;
    if (this.stage === 'request') {
      this.passed = true;
      if (this.comesUp) {
        const ms = this.keyboardUp ? KEYBOARD_LIMIT_MS + this.lasts : this.lasts;
        if (!this.waits || (this.active && this.timer === undefined)) this.start(ms);
      } else {
        this.lasts = ANSWER_PAUSE_MS;
        this.start(ANSWER_PAUSE_MS);
      }
      return;
    }

    // Opening or empty stage: newly appearing answers always wait.
    if (this.comesUp) {
      const ms = this.keyboardUp ? KEYBOARD_LIMIT_MS + this.lasts : this.lasts;
      if (!this.waits || (this.active && this.timer === undefined)) this.start(ms);
      return;
    }
    this.lasts = OPEN_PAUSE_MS;
    this.start(OPEN_PAUSE_MS);
  }

  /**
   * For stacked cards from top to bottom. Waits on open and whenever cards do not stand where
   * the user looked at them (a card arrived on top, moved, or went without being answered here).
   */
  showCards(next: AskedRequest[]): void {
    if (next.length === 0) {
      this.cards = [];
      this.settledCards = [];
      this.cardsSettled = false;
      this.passed = false;
      this.end();
      return;
    }

    if (sameCardKeys(this.cards, next)) {
      this.cards = next;
      if (!this.waits && this.cardsSettled) {
        this.settledCards = next;
      } else if (this.waits && this.active && this.timer === undefined) {
        this.schedule(this.remainingMs());
      }
      return;
    }

    this.cards = next;
    this.revealing = false;
    if (!this.cardsSettled) {
      this.lasts = OPEN_PAUSE_MS;
      this.start(OPEN_PAUSE_MS);
      return;
    }

    if (sameCardKeys(this.settledCards, next) || (!this.passed && cardsStand(this.settledCards, next, this.own))) {
      this.settledCards = next;
      this.passed = false;
      this.endKeepSettled();
      return;
    }

    this.passed = true;
    this.lasts = ANSWER_PAUSE_MS;
    this.start(ANSWER_PAUSE_MS);
  }

  /** Once the page is gone. */
  dispose(): void {
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private remainingMs(): number {
    const left = this.deadline - Date.now();
    if (left > 0) return left;
    return this.lasts;
  }

  private schedule(ms: number): void {
    this.clearTimer();
    this.deadline = Date.now() + ms;
    if (!this.active) return;
    this.timer = setTimeout((): void => this.finish(), ms);
  }

  private start(ms: number): void {
    this.startedAt = Date.now();
    this.schedule(ms);
    if (this.waits) return;
    this.waits = true;
    this.changed(true);
  }

  private finish(): void {
    this.clearTimer();
    this.comesUp = false;
    this.keyboardUp = false;
    this.revealing = false;
    this.passed = false;
    this.chose = false;
    this.startedAt = 0;
    this.deadline = 0;
    if (this.shown !== undefined && this.shown.loading !== true) {
      this.stage = 'request';
      this.settled = this.shown;
    }
    if (this.cards.length > 0) {
      this.cardsSettled = true;
      this.settledCards = this.cards;
    }
    this.lasts = ANSWER_PAUSE_MS;
    if (!this.waits) return;
    this.waits = false;
    this.changed(false);
  }

  private endKeepSettled(): void {
    this.clearTimer();
    this.comesUp = false;
    this.keyboardUp = false;
    this.revealing = false;
    this.startedAt = 0;
    this.deadline = 0;
    this.lasts = ANSWER_PAUSE_MS;
    if (!this.waits) return;
    this.waits = false;
    this.changed(false);
  }

  private end(): void {
    this.clearTimer();
    this.comesUp = false;
    this.lasts = ANSWER_PAUSE_MS;
    this.keyboardUp = false;
    this.revealing = false;
    this.startedAt = 0;
    this.deadline = 0;
    if (!this.waits) return;
    this.waits = false;
    this.changed(false);
  }
}
