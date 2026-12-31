// What is typed to a workflow's steps and has not gone.

import { boxIsUnedited } from './ComposerDrafts';
import type { ComposerDrafts } from './ComposerDrafts';
import { afterFailure, cannotCheck, confirmSend, nextSend, pause, sentMessage } from './PendingSend';
import type { Pause, PendingSend, SendCheck } from './PendingSend';
import { withSessionChanges } from './SessionUpdates';

/**
 * Its place among the drafts: with those of its computer, which go when that is removed, and apart
 * for each server and account that uses the computer.
 */
export function workflowNoteId(hostId: string, workflowId: string, owner: string): string {
  return `${hostId}/workflow/${workflowId}/${owner}`;
}

/** The step it was typed to is over, so it was not sent. */
export class WorkflowStepOver extends Error {}

/**
 * What is typed to a workflow's steps. This device keeps it as it keeps a session's draft, with the
 * send whose answer never came, so the same words sent again run once, also after the app was closed.
 */
export class WorkflowNote {
  private readonly id: string;
  private readonly drafts: ComposerDrafts;
  private readonly check: SendCheck;
  private readonly newId: () => string;
  /** Told of every change that was not typed. */
  private readonly changed: () => void;
  private sending: boolean = false;
  private asked: number = 0;

  constructor(id: string, drafts: ComposerDrafts, check: SendCheck, newId: () => string, changed: () => void) {
    this.id = id;
    this.drafts = drafts;
    this.check = check;
    this.newId = newId;
    this.changed = changed;
  }

  private retired: boolean = false;

  retire(): void {
    this.retired = true;
    this.asked++;
  }

  text(): string { return this.retired ? '' : this.drafts.load(this.id).text; }

  isSending(): boolean { return this.sending; }

  /** The send that may have arrived: its answer is on its way or never came. */
  unanswered(): PendingSend | undefined { return this.retired ? undefined : this.drafts.load(this.id).pending; }

  write(text: string): void {
    if (this.retired || text === this.text()) return;
    // With nothing left to send there is nothing to ask about either.
    this.drafts.change(this.id, text.trim().length > 0 ? { text } : { text, pending: undefined });
  }

  /**
   * Sends it to what `find` says it goes to now, a step's session or the workflow itself. Returns
   * where it went, undefined with nothing to send, and throws why it did not; it stays then.
   */
  async send(find: () => Promise<string>,
    run: (words: string, requestId: string) => Promise<void>): Promise<string | undefined> {
    const words = this.text().trim();
    if (this.sending || words.length === 0) return undefined;
    this.sending = true;
    this.changed();
    try {
      const message = sentMessage(words);
      const before = this.unanswered();
      // The step it went to can be over by now, and the next one must not get it as well.
      if (before !== undefined && before.message === message && await this.arrived(before)) {
        this.finish(before);
        return before.scope;
      }
      if (this.retired) return undefined;
      const scope = await find();
      if (this.retired) return undefined;
      const send = nextSend(before, scope, message, '', this.newId);
      // On the disk before it goes, for an app that is closed before the answer comes.
      this.drafts.change(this.id, { pending: withSessionChanges(send, { unsure: true }) });
      await this.drafts.save(this.id);
      if (this.retired) return undefined;
      try {
        await run(words, send.requestId);
      } catch (error) {
        if (this.unanswered()?.requestId === send.requestId) {
          this.drafts.change(this.id, { pending: afterFailure(send, error as Error) });
          void this.drafts.save(this.id);
        }
        throw error as Error;
      }
      this.finish(send);
      return scope;
    } finally {
      this.sending = false;
      this.changed();
    }
  }

  /** Asks the computer about a send without an answer, while `isCurrent`, until it says that it arrived. */
  async confirm(isCurrent: () => boolean, wait: Pause = pause): Promise<void> {
    const send = this.sending ? undefined : this.unanswered();
    if (send === undefined) return;
    const turn = ++this.asked;
    const open = (): boolean => !this.sending && this.unanswered()?.requestId === send.requestId;
    if (await confirmSend(send, this.check, (): boolean => turn === this.asked && isCurrent() && open(), wait, open)) {
      this.finish(send);
    }
  }

  private async arrived(send: PendingSend): Promise<boolean> {
    try {
      return await this.check(send.scope, send.requestId);
    } catch (error) {
      if (cannotCheck(error as Error)) return false;
      throw error as Error;
    }
  }

  /** The computer has it, so it goes, unless something else is written by now. */
  private finish(send: PendingSend): void {
    if (this.retired) return;
    const draft = this.drafts.load(this.id);
    if (draft.pending?.requestId !== send.requestId) return;
    this.drafts.change(this.id, boxIsUnedited(draft) ? { text: '', pending: undefined } : { pending: undefined });
    void this.drafts.save(this.id);
    this.changed();
  }
}
