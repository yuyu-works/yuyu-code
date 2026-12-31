// Which request each notification of the app shows, so that its buttons answer that one and no other.

import { currentCryptoPrimitives, utf8Encode } from '../../../../../yuyu_kit/src/main/ets/index';
import type { AgentQuestion, HomeMessageDraft, NotificationActionKind, QuestionAnswer } from '../../../../../yuyu_kit/src/main/ets/index';
import type { NeedItem } from './RequestStore';
export { evaluateAnswerOutcome } from './RequestAnswerFeedback';

/** What a notification with buttons shows. */
export interface NoticeSubject {
  /** Its id in the shade. */
  id: number;
  /** Full host-prefixed session id. */
  sessionId: string;
  /** Empty for a notification of a turn. */
  requestId: string;
  entryId: string;
  itemId?: string;
  digest?: string;
  /** What its buttons offer. */
  actions: NotificationActionKind[];
  /** Trimmed quick-option labels shown on the notification, indexed by choice index. */
  options?: string[];
}

interface KeptNotice {
  key: string;
  subject: NoticeSubject;
}

/** A button of a notification that was pressed. */
export interface NoticePress {
  action: NotificationActionKind;
  sessionId: string;
  requestId: string;
  entryId: string;
  itemId?: string;
  digest?: string;
  replyText: string;
  /** Which choice of the question, for the button of one. */
  optionIndex?: number;
  /** The exact choice label shown on the notification button when it was posted. */
  optionLabel?: string;
}

export const PENDING_NOTIFICATION_ACTION_KEY: string = 'kettu_pending_notification_action';

/** Maximum time a notification 'allow' queued while locked remains eligible after unlocking. */
export const LOCKED_ALLOW_TTL_MS: number = 30_000;

export interface PendingPressEnvelope {
  seq: number;
  press: NoticePress;
  queuedAt?: number;
  queuedLocked?: boolean;
}

function openOnlyPress(press: NoticePress): NoticePress {
  return {
    action: 'open',
    sessionId: press.sessionId,
    requestId: press.requestId,
    entryId: press.entryId,
    itemId: press.itemId,
    replyText: '',
  };
}

/** Downgrades a queued 'allow' press envelope to session navigation only; all other actions stay intact. */
export function downgradePendingAllowEnvelope(raw: string): string {
  if (raw.length === 0) return raw;
  let parsed: PendingPressEnvelope;
  try {
    parsed = JSON.parse(raw) as PendingPressEnvelope;
  } catch {
    return raw;
  }
  const press = parsed?.press;
  if (press === undefined || press.action !== 'allow') return raw;
  const downgraded: PendingPressEnvelope = {
    seq: parsed.seq,
    press: openOnlyPress(press),
  };
  return JSON.stringify(downgraded);
}

/**
 * Extracts the press from a queued notification envelope, downgrading 'allow' to 'open'
 * if it was queued while locked and is missing a timestamp, older than LOCKED_ALLOW_TTL_MS,
 * or the clock moved backwards.
 */
export function resolvePendingPressEnvelope(raw: string, nowMs: number): NoticePress | undefined {
  if (raw.length === 0) return undefined;
  let parsed: PendingPressEnvelope;
  try {
    parsed = JSON.parse(raw) as PendingPressEnvelope;
  } catch {
    return undefined;
  }
  const press = parsed?.press;
  if (press === undefined) return undefined;
  if (press.action === 'allow' && (parsed.queuedLocked === true || typeof parsed.queuedAt === 'number')) {
    const queuedAt = parsed.queuedAt;
    const expired = typeof queuedAt !== 'number' || !Number.isFinite(queuedAt) ||
      nowMs < queuedAt || (nowMs - queuedAt) >= LOCKED_ALLOW_TTL_MS;
    if (expired) {
      return openOnlyPress(press);
    }
  }
  return press;
}

/** More than the shade holds; the oldest go first. */
const KEPT_NOTICES: number = 200;

export function noticeActionOf(raw: string | undefined): NotificationActionKind | undefined {
  return raw === 'open' || raw === 'allow' || raw === 'deny' || raw === 'reply' || raw === 'mute' ? raw : undefined;
}

/** What was typed into the reply field `name`: the system hands on the name as `key` and the text as `data`. */
export function typedReply(params: Record<string, string>, name: string): string {
  return ((params['key'] === name ? params['data'] : params[name]) ?? '').trim();
}

function sameOptions(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function savedNotice(raw: KeptNotice | null | undefined): boolean {
  const subject = raw?.subject;
  const optionsOk = subject?.options === undefined ||
    (Array.isArray(subject.options) && subject.options.every((it: unknown): boolean => typeof it === 'string'));
  return typeof raw?.key === 'string' && raw.key.length > 0 && typeof subject?.id === 'number' &&
    typeof subject.sessionId === 'string' && typeof subject.requestId === 'string' &&
    typeof subject.entryId === 'string' && Array.isArray(subject.actions) && optionsOk;
}

/** The notifications whose buttons were not pressed yet, kept across restarts. */
export class NoticeSubjects {
  // Never persist a command, plan, prompt or diff to identify a button after a restart.
  static content(item: NeedItem, owner: string, pairing: (id: string) => string): string {
    const worker = pairing(item.hostId);
    const homeId = item.botHomeHostId || item.botWork?.homeHostId || item.session?.bot?.homeHostId;
    const home = homeId ? pairing(homeId) : '';
    const forwarded = item.request?.entry?.botWorkRequest;
    const targetId = forwarded?.workHostId || item.botWork?.targetHostId;
    const target = targetId ? pairing(targetId) : '';
    if (!owner || !worker || (homeId && !home) || (targetId && !target)) return '';
    const req = item.request?.asks ?? item.request;
    const job = item.botWork?.request;
    return JSON.stringify([owner, worker, home, target, item.id, item.hostId, item.sessionId, item.session?.createdAt,
      item.kind, homeId, item.botId, item.session?.bot, item.botWork?.id, job?.id,
      job?.createdAt, job?.escalatedSessionId, job?.escalatedEntryId,
      item.askedAt, item.folder, item.title, item.request?.id, item.request?.entryId, forwarded,
      req?.kind, req?.entryId, req?.entry?.permission, req?.entry?.question]);
  }

  // A reply written in the shade belongs to that particular question. A cold start may not have
  // loaded it yet. Only the original request can recover the text, never the session composer.
  static rememberReply(notes: Map<string, HomeMessageDraft>, hostId: string, press: NoticePress): void {
    if (press.action !== 'reply' || !press.digest || !press.replyText || !hostId) return;
    const key = hostId + '/notice/' + press.digest;
    const previous = notes.get(key)?.text;
    notes.set(key, { text: previous && previous !== press.replyText ? previous + '\n' + press.replyText : press.replyText });
  }

  static async replyKey(item: NeedItem, owner: string, pairing: (id: string) => string): Promise<string> {
    const question = (item.request?.asks ?? item.request)?.entry?.question;
    if (!question || question.secret || question.prompts?.some(prompt => prompt.secret)) return '';
    const digest = await NoticeSubjects.digest(NoticeSubjects.content(item, owner, pairing));
    return digest ? item.hostId + '/notice/' + digest : '';
  }

  static async digest(content: string): Promise<string> {
    if (!content) return '';
    try {
      const bytes = await currentCryptoPrimitives().sha256(utf8Encode(content));
      let hex = '';
      for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
      return hex;
    } catch {
      return '';
    }
  }

  private kept: KeptNotice[] = [];
  private readonly save: (text: string) => void;
  private readonly newKey: () => string;

  constructor(save: (text: string) => void, newKey: () => string) {
    this.save = save;
    this.newKey = newKey;
  }

  restore(text: string): void {
    try {
      const saved = JSON.parse(text) as KeptNotice[];
      this.kept = Array.isArray(saved) ? saved.filter((it: KeptNotice): boolean => savedNotice(it)) : [];
    } catch {
      this.kept = [];
    }
  }

  /** Keeps what the notification about to be posted shows, and returns the key its buttons carry. */
  keep(subject: NoticeSubject): string {
    // Posted again for the same thing, it keeps its key: buttons drawn before go on working. With
    // other choices it is another thing, as the button of one names it by its place.
    const before = this.kept.find((it: KeptNotice): boolean => it.subject.id === subject.id &&
      it.subject.sessionId === subject.sessionId && it.subject.requestId === subject.requestId &&
      it.subject.digest === subject.digest && it.subject.entryId === subject.entryId &&
      sameOptions(it.subject.options, subject.options));
    const key = before?.key ?? this.newKey();
    this.kept = this.kept.filter((it: KeptNotice): boolean => it.subject.id !== subject.id)
      .concat([{ key, subject }]).slice(-KEPT_NOTICES);
    this.store();
    return key;
  }

  /** What the notification with `key` shows, if its buttons offer `action`. A notification is acted on once. */
  take(key: string, action: NotificationActionKind | undefined): NoticeSubject | null {
    const found = this.kept.find((it: KeptNotice): boolean => it.key === key);
    if (found === undefined) return null;
    this.kept = this.kept.filter((it: KeptNotice): boolean => it.key !== key);
    this.store();
    return action !== undefined && found.subject.actions.includes(action) ? found.subject : null;
  }

  hasId(id: number): boolean {
    return this.kept.some((it: KeptNotice): boolean => it.subject.id === id);
  }

  /** Drops all tokens issued for a withdrawn notification id so stale buttons only open the session. */
  forget(id: number): void {
    const before = this.kept.length;
    this.kept = this.kept.filter((it: KeptNotice): boolean => it.subject.id !== id);
    if (this.kept.length !== before) this.store();
  }

  clear(): void {
    this.kept = [];
    this.store();
  }

  private store(): void {
    this.save(JSON.stringify(this.kept));
  }
}

/**
 * The item that asks what the notification asked, or none once that is gone. The session may ask
 * something else by now, which a button of the notification must not answer.
 */
export function noticedRequest(items: NeedItem[], sessionId: string, requestId: string): NeedItem | undefined {
  if (requestId.length === 0) return undefined;
  const found = items.filter((item: NeedItem): boolean => {
    if (item.sessionId !== sessionId) return false;
    const req = item.request?.asks ?? item.request;
    return req?.entry?.permission?.requestId === requestId ||
      req?.entry?.question?.requestId === requestId;
  });
  return found.length === 1 ? found[0] : undefined;
}


/**
 * Validates a notification quick-option button press against the currently waiting question.
 * Returns the QuestionAnswer to submit, or undefined if requestId, index, single-select state,
 * or displayed choice label no longer matches.
 */
export function noticeQuestionChoiceAnswer(
  press: NoticePress,
  question: AgentQuestion | undefined,
): QuestionAnswer | undefined {
  if (press.action !== 'reply' || press.optionIndex === undefined || question === undefined) return undefined;
  if (press.requestId.trim().length === 0 || question.requestId !== press.requestId) return undefined;
  if (question.submitted === true || question.secret === true) return undefined;
  if (question.multiSelect || (question.prompts !== undefined && question.prompts.length > 1)) return undefined;
  const idx = press.optionIndex;
  if (!Number.isInteger(idx) || idx < 0 || idx >= question.choices.length) return undefined;
  if (press.optionLabel === undefined || press.optionLabel.length === 0) return undefined;
  if (question.choices[idx].label.trim() !== press.optionLabel) return undefined;
  const answer: QuestionAnswer = { question: 0, choices: [idx] };
  return answer;
}

/** The choice a button of the notification was labelled with, or none when `question` no longer offers it there. */
export function noticedChoice(question: AgentQuestion | undefined, press: NoticePress): number | undefined {
  return noticeQuestionChoiceAnswer(press, question) !== undefined ? press.optionIndex : undefined;
}
