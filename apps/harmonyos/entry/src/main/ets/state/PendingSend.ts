// A message on its way to a computer, and what is kept of it when no answer comes.

import { HostResponseError } from '../../../../../yuyu_kit/src/main/ets/protocol/HostConnection';
import type { AttachmentRecord, ContentRefItem } from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import { withSessionChanges } from './SessionUpdates';

/**
 * A message sent to a session or a Bot. Its `requestId` is kept with what was sent until an answer
 * comes, so the same message sent again carries it and the computer runs it once, and the computer
 * can be asked whether the first one arrived.
 */
export interface PendingSend {
  requestId: string;
  /** What it was to, as its computer knows it: the id of a session or a Bot. */
  scope: string;
  /** What was sent, and what else the user chose for how it runs. */
  message: string;
  options: string;
  /** It went out and no answer came, so it is neither done nor failed. */
  unsure?: boolean;
  /** The computer started replying. Check the receipt, even if an earlier check came back empty. */
  replyStarted?: boolean;
  /** The body is already queued. Only Send now can still be outstanding. */
  queuedItemId?: string;
  /** An older computer could not confirm this send. Only the user can put it back in the composer. */
  needsReview?: boolean;
  /** Text joined to the first Bot message. Absent for the original alone, null once cleared. */
  firstFollowUp?: string | null;
}

/** A failed call's `code` is the computer's own, or the link's as the message. */
interface FailedCall {
  code?: string;
  message: string;
}

const UNANSWERED: string[] = ['timeout', 'host_restarted', 'host_offline', 'unavailable'];
const CHANGED = 'changed';

/** How long to wait before each time the computer is asked, for half an hour in all. */
export const SEND_CHECK_WAITS_MS: number[] = [0, 2000, 5000, 10000, 30000].concat(new Array<number>(30).fill(60000));

/**
 * Whether the message went out and nothing is known of what became of it. `offline` is said before
 * anything is sent. An answer that cannot be read is one the computer gave.
 */
export function mayHaveArrived(error: Error): boolean {
  if (error instanceof HostResponseError) return true;
  const failed = error as FailedCall;
  return UNANSWERED.includes(failed.code ?? failed.message) ||
    (failed.code === undefined && failed.message === 'invalid_message');
}

/** What the user wrote and put in a box: the text but for the white space around it, and the rest by id. */
export function sentMessage(text: string, attachments: AttachmentRecord[] = [], refs: ContentRefItem[] = []): string {
  return JSON.stringify([
    text.trim(),
    attachments.map((record: AttachmentRecord): string => record.id),
    refs.map((ref: ContentRefItem): string => `${ref.kind}:${ref.id}:${ref.pluginId ?? ''}:${ref.source ?? ''}`),
  ]);
}

/** The send of a message: the one without an answer when nothing of it changed, else a new one. */
export function nextSend(before: PendingSend | undefined, scope: string, message: string, options: string,
  newId: () => string): PendingSend {
  if (!before || before.scope !== scope || before.message !== message || before.options !== options) {
    return { requestId: newId(), scope, message, options };
  }
  // An explicit resend reuses the request ID but takes ownership of the current text again.
  return before.firstFollowUp === undefined ? before : withSessionChanges(before, { firstFollowUp: undefined });
}

/**
 * What to keep of a send after it failed, for the message sent again; undefined once the computer
 * refused it, since it did not run. One that may have arrived before is kept whatever the next try
 * ends with: the computer can refuse that one and still have run the first.
 */
export function afterFailure(send: PendingSend, error: Error): PendingSend | undefined {
  if (error instanceof HostResponseError) return { ...send, unsure: true, replyStarted: true };
  if (mayHaveArrived(error)) return { ...send, unsure: true };
  return send.unsure === true ? send : undefined;
}

/** The user chose something else for the message, so sending it again is a new send. */
export function withOtherOptions(send: PendingSend): PendingSend {
  return { ...send, options: CHANGED };
}

export function savedSend(value: unknown): PendingSend | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const send = value as PendingSend;
  if (typeof send.requestId !== 'string' || send.requestId.length === 0 || typeof send.scope !== 'string' ||
    typeof send.message !== 'string' || typeof send.options !== 'string') return undefined;
  const saved: PendingSend = { requestId: send.requestId, scope: send.scope, message: send.message,
    options: send.options, unsure: send.unsure === true };
  if (typeof send.queuedItemId === 'string' && send.queuedItemId.length > 0) saved.queuedItemId = send.queuedItemId;
  if (saved.unsure && send.replyStarted === true) saved.replyStarted = true;
  if (saved.unsure && send.needsReview === true) saved.needsReview = true;
  if (saved.unsure && (send.firstFollowUp === null || typeof send.firstFollowUp === 'string')) {
    saved.firstFollowUp = send.firstFollowUp;
  }
  return saved;
}

/** Asks the computer whether the message with this `requestId` arrived. */
export type SendCheck = (scope: string, requestId: string) => Promise<boolean>;
export type Pause = (millis: number) => Promise<void>;

export function pause(millis: number): Promise<void> {
  return new Promise<void>((resolve): void => { setTimeout((): void => resolve(), millis); });
}

/** The computer's Kettu is too old to say whether a message arrived. */
export function cannotCheck(error: Error): boolean {
  const code = (error as FailedCall).code;
  return code === 'unknown_method' || code === 'method_not_found';
}

/**
 * Asks the computer until it says the message arrived. False once `isCurrent` says nobody waits for
 * it any more, the computer is too old to tell, or it took too long. A computer that has not got the
 * message is asked again, since it can still be on its way.
 */
export async function confirmSend(send: PendingSend, check: SendCheck, isCurrent: () => boolean,
  wait: Pause = pause, stillPending: () => boolean = isCurrent): Promise<boolean> {
  for (const millis of SEND_CHECK_WAITS_MS) {
    if (millis > 0) await wait(millis);
    if (!isCurrent()) return false;
    try {
      // A newer poll can stop this loop without invalidating proof for the same request.
      if (await check(send.scope, send.requestId)) return stillPending();
    } catch (error) {
      if (cannotCheck(error as Error)) return false;
      // Not reached now; asked again.
    }
  }
  return false;
}

/**
 * Sends to one computer from places that keep no draft, each message once: one whose answer never
 * came keeps its `requestId` while the app runs, which the same message sent again from there carries.
 */
export class SendOnce {
  private readonly check: SendCheck;
  private readonly newId: () => string;
  private readonly wait: Pause;
  private readonly kept: Map<string, PendingSend> = new Map();

  constructor(check: SendCheck, newId: () => string, wait: Pause = pause) {
    this.check = check;
    this.newId = newId;
    this.wait = wait;
  }

  /**
   * Runs `send` with the message's `requestId`. `place` is the control it is sent from, `to` the id
   * of what it is to, and `sent` holds everything that decides what runs. `arrived` is called when
   * the send failed for want of an answer and the computer said later that it had come. Without it
   * the id stays until an answer comes, for a send whose answer the caller needs, such as the
   * session it made: the computer gives it to the same send again.
   */
  async send<T>(place: string, to: string, sent: string[], send: (requestId: string) => Promise<T>,
    arrived?: () => void): Promise<T> {
    const message = JSON.stringify(sent);
    const key = JSON.stringify([place, to, message]);
    const made = nextSend(this.kept.get(key), to, message, '', this.newId);
    // Held while it is on its way too: the caller can be gone before the answer comes.
    this.kept.set(key, made);
    try {
      const answer = await send(made.requestId);
      this.kept.delete(key);
      return answer;
    } catch (error) {
      const pending = afterFailure(made, error as Error);
      if (pending === undefined) this.kept.delete(key);
      else {
        this.kept.set(key, pending);
        if (made.unsure !== true && arrived !== undefined) void this.ask(pending, key, arrived);
      }
      throw error as Error;
    }
  }

  private async ask(pending: PendingSend, key: string, arrived: () => void): Promise<void> {
    const came = await confirmSend(pending, this.check,
      (): boolean => this.kept.get(key)?.requestId === pending.requestId, this.wait);
    if (!came) return;
    this.kept.delete(key);
    arrived();
  }
}
