import type { AttachmentRecord, ContentRefItem } from '../../../../../yuyu_kit/src/main/ets/index';
import type { HeldMessage, RawSessionThreadState, SessionDraft, SessionSwitchPick } from './DraftTypes';
import { handoverMessageOf } from './DraftTypes';
import { HostCallError } from './HostSessions';
import { couldBePriorEcho, createSentMark, locateSentDelivery, messageContent, recordQueueBefore } from './OptimisticSend';
import type { OptimisticReceipt, WireEntry } from './OptimisticSend';
import { afterFailure, cannotCheck, mayHaveArrived } from './PendingSend';
import type { PendingSend } from './PendingSend';
import { withSessionChanges } from './SessionUpdates';

const AUTO_RETRY_MS = 24 * 60 * 60 * 1000;

export type PendingSendStatus = 'arrived' | 'missing' | 'unsupported';

export type { RawSessionThreadState } from './DraftTypes';

export interface SendRequestInput {
  text: string;
  attachments?: AttachmentRecord[];
  refs?: ContentRefItem[];
  action?: 'send' | 'now' | 'deny';
  denyRequestId?: string;
  explicitSwitch?: SessionSwitchPick;
  /** When true, reads and clears `draft.text` directly to prevent stale rapid double-taps. */
  fromDraft?: boolean;
  /** Queue a standalone summary before sending this message. */
  compactBeforeSend?: boolean;
  /** Whether to consume a staged `draft.switchTo` if `explicitSwitch` is omitted (defaults to `fromDraft === true`). */
  consumeStagedSwitch?: boolean;
  onTaken?: () => void;
  onPutBackAttachments?: () => void;
  onReleaseAttachments?: () => void;
}

export interface SessionSendAdapter {
  now(): number;
  nextId(): string;
  isLive(sessionId: string): boolean;
  canSend(sessionId: string): boolean;
  isRunning(sessionId: string): boolean;
  hasOptimistic(sessionId: string): boolean;
  ownDeviceId(sessionId: string): string;
  rawThread(sessionId: string): RawSessionThreadState | undefined;
  loadDraft(sessionId: string): SessionDraft;
  updateDraft(sessionId: string, draft: SessionDraft): void;
  persistDraft(sessionId: string): Promise<boolean>;
  clearIssue(sessionId: string): void;
  setIssue(sessionId: string, code: string): void;
  onSummaryFailure?(): void;
  onStillQueued?(): void;
  putBackDraft(
    sessionId: string,
    text: string,
    attachments: AttachmentRecord[],
    refs: ContentRefItem[],
    switchTo?: SessionSwitchPick,
  ): void;
  beginOptimistic(
    sessionId: string,
    id: string,
    text: string,
    steered: boolean,
    at: number,
    receipt: OptimisticReceipt,
    attachments: AttachmentRecord[],
    refs: ContentRefItem[],
  ): void;
  rollbackOptimistic(sessionId: string, id: string): void;
  createPendingSend?(sessionId: string, item: HeldMessage): PendingSend | undefined;
  checkPendingSend?(sessionId: string, send: PendingSend): Promise<PendingSendStatus>;
  sendSwitchAgent(
    sessionId: string,
    switchTo: SessionSwitchPick,
    text: string,
    attachments: AttachmentRecord[],
    refs: ContentRefItem[],
    requestId?: string,
  ): Promise<void>;
  sendQueue(
    sessionId: string,
    text: string,
    attachments: AttachmentRecord[],
    refs: ContentRefItem[],
    requestId?: string,
  ): Promise<string | null>;
  sendNow(sessionId: string, itemId: string): Promise<void>;
  /** Bind the open request before taking the draft. True means the denial carried the text as a note. */
  prepareDeny?(
    sessionId: string,
    requestId: string,
    text: string,
    attachments: AttachmentRecord[],
    refs: ContentRefItem[],
  ): (() => Promise<boolean>) | undefined;
  resyncSession?(sessionId: string): void;
  onStateChanged?(sessionId: string): void;
  lateDelayMs?: number;
}

export function isLostConnectionError(error: unknown): boolean {
  if (error instanceof HostCallError) return false;
  if (!(error instanceof Error)) return false;
  return error.message === 'offline' || error.message === 'transport' || mayHaveArrived(error);
}

export function sessionHasSwitch(
  raw: RawSessionThreadState | undefined,
  switchTo: SessionSwitchPick,
): boolean {
  if (raw === undefined || raw.agentId !== switchTo.agentId) return false;
  if (switchTo.provider === undefined) return true;
  if (switchTo.provider === null) return raw.provider === null || raw.provider === undefined;
  return raw.provider?.providerId === switchTo.provider.providerId &&
    raw.provider?.model === switchTo.provider.model;
}

interface LateTimerEntry {
  sessionId: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Coordinates optimistic sends, agent handovers, slow-connection holding, reconnect delivery
 * verification via `SentMark`, and duplicate-send prevention across sessions.
 */
export class SessionSendCoordinator {
  private readonly adapter: SessionSendAdapter;
  private readonly switchedSessions: Set<string> = new Set();
  private readonly pendingResync: Set<string> = new Set();
  private readonly sessionEpoch: Map<string, number> = new Map();
  private readonly flushing: Set<string> = new Set();
  private readonly inFlightIds: Set<string> = new Set();
  private readonly receipts: Map<string, OptimisticReceipt> = new Map();
  // Bridge the gap between a queue receipt and its patch. Only IDs go into later sent marks.
  private readonly unseenQueue = new Map<string, Map<string, WireEntry[]>>();
  private readonly lateTimers: Map<string, LateTimerEntry> = new Map();

  constructor(adapter: SessionSendAdapter) {
    this.adapter = adapter;
  }

  handover(sessionId: string): HeldMessage | undefined {
    return handoverMessageOf(this.adapter.loadDraft(sessionId).held);
  }

  isHandingOver(sessionId: string): boolean {
    return this.handover(sessionId)?.sending === true;
  }

  isSwitchTaken(sessionId: string): boolean {
    return this.handover(sessionId) !== undefined;
  }

  isSwitched(sessionId: string): boolean {
    return this.switchedSessions.has(sessionId);
  }

  stagedSwitch(sessionId: string): SessionSwitchPick | undefined {
    return this.adapter.loadDraft(sessionId).switchTo;
  }

  canAcceptSend(sessionId: string): boolean {
    return this.adapter.canSend(sessionId) && !this.isHandingOver(sessionId);
  }

  hasUnverifiedHeld(sessionId: string): boolean {
    return this.adapter.loadDraft(sessionId).held.some(
      (item: HeldMessage): boolean => item.sending !== true && item.sent !== undefined,
    );
  }

  isItemInFlight(itemId: string): boolean {
    return this.inFlightIds.has(itemId);
  }

  stageSwitch(sessionId: string, switchTo: SessionSwitchPick): void {
    if (this.isSwitchTaken(sessionId)) return;
    this.switchedSessions.delete(sessionId);
    const current = this.adapter.loadDraft(sessionId);
    this.adapter.updateDraft(sessionId, { ...current, switchTo });
    void this.adapter.persistDraft(sessionId);
    this.adapter.onStateChanged?.(sessionId);
  }

  setSwitchSummarize(sessionId: string, summarize: boolean): void {
    if (this.isSwitchTaken(sessionId)) return;
    const current = this.adapter.loadDraft(sessionId);
    if (current.switchTo === undefined) return;
    this.adapter.updateDraft(sessionId, {
      ...current,
      switchTo: { ...current.switchTo, summarize },
    });
    void this.adapter.persistDraft(sessionId);
    this.adapter.onStateChanged?.(sessionId);
  }

  cancelSwitch(sessionId: string): void {
    if (this.isSwitchTaken(sessionId)) return;
    this.clearSwitch(sessionId);
  }

  clearSwitch(sessionId: string): void {
    const wasSwitched = this.switchedSessions.delete(sessionId);
    const current = this.adapter.loadDraft(sessionId);
    if (current.switchTo === undefined && !wasSwitched) return;
    const next: SessionDraft = { ...current };
    delete next.switchTo;
    this.adapter.updateDraft(sessionId, next);
    void this.adapter.persistDraft(sessionId);
    this.adapter.onStateChanged?.(sessionId);
  }

  /**
   * Sends a message (or holds it while disconnected / behind waiting messages).
   * Draft is emptied synchronously before any await and tracked in `held` until the host confirms
   * it or explicitly refuses it.
   */
  async send(sessionId: string, input: SendRequestInput): Promise<boolean> {
    const action = input.action ?? 'send';
    const live = this.adapter.isLive(sessionId);
    if (action === 'deny' && !live) {
      this.adapter.setIssue(sessionId, 'denyOffline');
      return false;
    }
    if (!this.canAcceptSend(sessionId)) return false;
    const attachments = input.attachments ?? [];
    const refs = input.refs ?? [];
    const initialDraft = this.adapter.loadDraft(sessionId);
    const sourceText = input.fromDraft === true ? initialDraft.text : input.text;
    if (input.compactBeforeSend && input.fromDraft && sourceText !== input.text) return false;
    const trimmed = sourceText.trim();
    if (trimmed.length === 0 && attachments.length === 0 && refs.length === 0) return false;
    if (input.explicitSwitch !== undefined && this.isSwitchTaken(sessionId)) return false;

    const hasWaitingAhead = initialDraft.held.some((entry: HeldMessage): boolean =>
      entry.sending !== true && entry.denyRequestId === undefined && !entry.send?.needsReview);
    let deny: (() => Promise<boolean>) | undefined;
    if (action === 'deny') {
      if (hasWaitingAhead) {
        this.adapter.setIssue(sessionId, 'denyWaiting');
        return false;
      }
      deny = this.adapter.prepareDeny?.(sessionId, input.denyRequestId ?? '', trimmed, attachments, refs);
      if (deny === undefined) {
        this.adapter.setIssue(sessionId, 'denyChanged');
        return false;
      }
    }

    const shouldConsumeSwitch = input.consumeStagedSwitch ?? (input.fromDraft === true);
    const switchTo: SessionSwitchPick | undefined = input.explicitSwitch !== undefined
      ? input.explicitSwitch
      : (shouldConsumeSwitch &&
          initialDraft.switchTo !== undefined &&
          !this.isSwitchTaken(sessionId) &&
          !this.isSwitched(sessionId) &&
          !this.adapter.isRunning(sessionId) &&
          action === 'send'
        ? initialDraft.switchTo
        : undefined);

    this.adapter.clearIssue(sessionId);
    const putBackText = initialDraft.text.trim() === trimmed ? initialDraft.text : trimmed;
    const epoch = this.sessionEpoch.get(sessionId) ?? 0;
    input.onTaken?.();
    // Reload draft after onTaken() so synchronous attachment-box updates (clearing draft.attachments)
    // are preserved instead of overwritten by the pre-take snapshot.
    const postTakeDraft = this.adapter.loadDraft(sessionId);

    const item: HeldMessage = {
      id: this.adapter.nextId(),
      text: trimmed,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(refs.length > 0 ? { refs } : {}),
      ...(switchTo !== undefined ? { switchTo } : {}),
    };

    const nextText = postTakeDraft.text.trim() === trimmed ? '' : postTakeDraft.text;
    let nextSwitch: SessionSwitchPick | undefined = switchTo ?? postTakeDraft.switchTo;
    if (switchTo === undefined && this.isSwitched(sessionId)) {
      this.switchedSessions.delete(sessionId);
      nextSwitch = undefined;
    }
    const restoreTaken = (): void => {
      const latest = this.adapter.loadDraft(sessionId);
      this.adapter.updateDraft(sessionId, {
        ...latest,
        held: latest.held.filter((entry: HeldMessage): boolean => entry.id !== item.id),
      });
      input.onPutBackAttachments?.();
      this.adapter.putBackDraft(
        sessionId, putBackText,
        input.onPutBackAttachments !== undefined ? [] : attachments,
        input.onPutBackAttachments !== undefined ? [] : refs,
        switchTo,
      );
      this.adapter.onStateChanged?.(sessionId);
    };

    if (action === 'now') item.sendNow = true;
    if (!live || hasWaitingAhead) {
      const queuedItem: HeldMessage = { ...item, sending: false };
      if (input.compactBeforeSend) queuedItem.compactBeforeSend = true;
      const updatedDraft: SessionDraft = {
        ...postTakeDraft,
        text: nextText,
        held: postTakeDraft.held.concat([queuedItem]),
      };
      if (nextSwitch !== undefined) updatedDraft.switchTo = nextSwitch;
      else delete updatedDraft.switchTo;
      this.adapter.updateDraft(sessionId, updatedDraft);
      this.adapter.onStateChanged?.(sessionId);
      const saved = await this.adapter.persistDraft(sessionId);
      if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) {
        input.onReleaseAttachments?.();
        return false;
      }
      if (!saved) {
        restoreTaken();
        return false;
      }
      input.onReleaseAttachments?.();
      if (this.adapter.isLive(sessionId)) void this.flushHeld(sessionId);
      return true;
    }

    const clearedDraft: SessionDraft = {
      ...postTakeDraft,
      text: nextText,
    };
    if (nextSwitch !== undefined) clearedDraft.switchTo = nextSwitch;
    else delete clearedDraft.switchTo;
    if (input.compactBeforeSend || deny !== undefined) {
      // Only a separate message after a confirmed denial gets a message receipt.
      const waiting: HeldMessage = { ...item, sending: true };
      if (deny !== undefined) waiting.denyRequestId = input.denyRequestId;
      clearedDraft.held = clearedDraft.held.concat([waiting]);
    }
    this.adapter.updateDraft(sessionId, clearedDraft);
    if (input.compactBeforeSend || deny !== undefined) {
      this.adapter.onStateChanged?.(sessionId);
      void this.adapter.persistDraft(sessionId);
      const stillTaken = (): boolean => (this.sessionEpoch.get(sessionId) ?? 0) === epoch &&
        this.adapter.loadDraft(sessionId).held.some((entry: HeldMessage): boolean => entry.id === item.id);
      if (input.compactBeforeSend) {
        await this.summarize(sessionId);
        if (!stillTaken()) {
          input.onReleaseAttachments?.();
          return false;
        }
      }
      if (deny !== undefined) {
        let byNote: boolean;
        try {
          byNote = await deny();
        } catch (error) {
          if (stillTaken()) {
            restoreTaken();
            this.adapter.setIssue(sessionId, isLostConnectionError(error) ? 'delivery' : 'action');
          } else input.onReleaseAttachments?.();
          return false;
        }
        if (!stillTaken()) {
          input.onReleaseAttachments?.();
          return false;
        }
        if (byNote) {
          input.onReleaseAttachments?.();
          this.markArrived(sessionId, [item.id], false, false);
          return true;
        }
        item.sendNow = true;
      }
    }
    return this.deliverItem(
      sessionId,
      item,
      putBackText,
      input.onPutBackAttachments,
      input.onReleaseAttachments,
      false,
    );
  }

  private async summarize(sessionId: string): Promise<void> {
    try {
      await this.adapter.sendQueue(sessionId, '/compact', [], []);
    } catch {
      this.adapter.onSummaryFailure?.();
    }
  }

  /**
   * Drains waiting `held` messages oldest-first once the host is live with a fresh thread.
   * Any message carrying a `SentMark` is checked against the host thread & queue first:
   * - `arrived`: never resend the body. Finish Send now only for its own queue item;
   * - on a host without receipts, a snapshot can confirm an unsure send but never authorize a retry;
   * - `missing`: resend only when safe (preserving any staged `switchTo`);
   * - `unknown`: returned to the composer with an unanswered warning.
   */
  async flushHeld(sessionId: string): Promise<void> {
    if (this.flushing.has(sessionId) || !this.adapter.isLive(sessionId) || !this.adapter.canSend(sessionId)) {
      return;
    }
    if (!this.adapter.loadDraft(sessionId).held.some((item: HeldMessage): boolean => item.sending !== true)) {
      return;
    }
    this.flushing.add(sessionId);
    const epoch = this.sessionEpoch.get(sessionId) ?? 0;
    try {
      const taken = new Set<string>();
      const skipped = new Set<string>();
      while ((this.sessionEpoch.get(sessionId) ?? 0) === epoch &&
          this.adapter.isLive(sessionId) && this.adapter.canSend(sessionId)) {
        const next = this.adapter.loadDraft(sessionId).held.find((item: HeldMessage): boolean =>
          item.sending !== true && item.denyRequestId === undefined && !skipped.has(item.id));
        if (next === undefined) break;
        const queuedId = next.sendNow ? next.send?.queuedItemId : undefined;
        let status: PendingSendStatus | undefined = queuedId ? 'arrived' : undefined;
        if (!queuedId && next.send?.unsure === true && this.adapter.checkPendingSend !== undefined) {
          try {
            status = await this.adapter.checkPendingSend(sessionId, next.send);
          } catch {
            break;
          }
          if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) break;
          if (!this.adapter.loadDraft(sessionId).held.some((item: HeldMessage): boolean => item.id === next.id)) continue;
          if (next.sendNow && (!this.adapter.isLive(sessionId) || !this.adapter.canSend(sessionId))) break;
        }
        // Once review starts, the user can queue an identical message. A late receipt
        // confirms the original body, but only its saved queue ID can authorize Send now.
        const needsQueueId = next.sendNow === true && next.send?.needsReview === true && !queuedId;
        if (status === 'arrived' && (!next.sendNow || !next.sent || needsQueueId)) {
          if (next.sendNow) this.adapter.onStillQueued?.();
          this.markArrived(sessionId, [next.id], next.switchTo !== undefined, true);
          await this.adapter.persistDraft(sessionId);
          continue;
        }
        // Receipts can expire or be evicted. A missing one still needs a fresh snapshot.
        const age = next.sent === undefined ? -1 : this.adapter.now() - next.sent.at;
        let review = next.send?.needsReview === true || (next.send?.unsure === true &&
          !(status === 'missing' && age >= 0 && age < AUTO_RETRY_MS));
        if (next.sent !== undefined && !needsQueueId) {
          if (this.pendingResync.has(sessionId)) break;
          const raw = this.adapter.rawThread(sessionId);
          if (raw === undefined) break;
          const content = messageContent(next.text, next.attachments ?? [], next.refs ?? []);
          const delivery = locateSentDelivery(next.sent, content, raw, this.adapter.ownDeviceId(sessionId), taken, queuedId);
          if (status === 'arrived' || delivery.status === 'arrived') {
            if (next.sendNow && delivery.queuedItemId) {
              const ok = await this.deliverItem(sessionId, next, undefined, undefined, undefined, true, delivery.queuedItemId);
              if (!ok) break;
              continue;
            }
            if (next.sendNow && !delivery.priorEcho && (delivery.ambiguous || delivery.status !== 'arrived')) {
              this.adapter.onStillQueued?.();
            }
            this.markArrived(sessionId, [next.id], next.switchTo !== undefined, true);
            await this.adapter.persistDraft(sessionId);
            continue;
          }
          // A departed copy can explain the entire snapshot even when the receipt is missing.
          if (delivery.priorEcho && next.send?.unsure) review = true;
          if (status !== 'missing' && !review && delivery.status === 'unknown') {
            const latest = this.adapter.loadDraft(sessionId);
            this.adapter.updateDraft(sessionId, {
              ...latest,
              held: latest.held.filter((entry: HeldMessage): boolean => entry.id !== next.id),
            });
            this.adapter.putBackDraft(sessionId, next.text, next.attachments ?? [], next.refs ?? [], next.switchTo);
            this.adapter.setIssue(sessionId, 'unanswered');
            await this.adapter.persistDraft(sessionId);
            this.adapter.onStateChanged?.(sessionId);
            continue;
          }
        }
        if (review) {
          // Keep the original, including its refs and request id, available for a later match.
          skipped.add(next.id);
          if (next.send !== undefined && !next.send.needsReview) {
            const latest = this.adapter.loadDraft(sessionId);
            const send = withSessionChanges(next.send, { needsReview: true });
            const held = latest.held.map((entry: HeldMessage): HeldMessage =>
              entry.id === next.id ? withSessionChanges(entry, { send }) : entry);
            this.adapter.updateDraft(sessionId, withSessionChanges(latest, { held }));
            this.adapter.onStateChanged?.(sessionId);
            await this.adapter.persistDraft(sessionId);
          }
          continue;
        }
        let ready = next;
        if (next.compactBeforeSend === true) {
          // Persist consumption before starting the summary. A restart mid-summary restores
          // the body to the composer like an interrupted direct send.
          ready = withSessionChanges(next, { compactBeforeSend: undefined, sending: true });
          const draft = this.adapter.loadDraft(sessionId);
          const held = draft.held.map((entry: HeldMessage): HeldMessage => entry.id === next.id ? ready : entry);
          this.adapter.updateDraft(sessionId, withSessionChanges(draft, { held }));
          this.adapter.onStateChanged?.(sessionId);
          const saved = await this.adapter.persistDraft(sessionId);
          if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) break;
          if (!saved) {
            const latest = this.adapter.loadDraft(sessionId);
            const waiting = latest.held.map((entry: HeldMessage): HeldMessage => entry.id === next.id ? next : entry);
            this.adapter.updateDraft(sessionId, withSessionChanges(latest, { held: waiting }));
            this.adapter.onStateChanged?.(sessionId);
            break;
          }
          await this.summarize(sessionId);
          if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch ||
              !this.adapter.loadDraft(sessionId).held.some((entry: HeldMessage): boolean => entry.id === next.id)) break;
        }
        const ok = await this.deliverItem(sessionId, ready, next.text, undefined, undefined, true);
        if (!ok) break;
      }
    } finally {
      this.flushing.delete(sessionId);
    }
  }

  /** Settles in-flight messages whose optimistic bubbles echoed, and clears finished switches. */
  onThreadUpdated(
    sessionId: string,
    settledBubbleIds: readonly string[],
    isLiveSnapshot: boolean = false,
  ): void {
    if (isLiveSnapshot) {
      this.pendingResync.delete(sessionId);
      this.unseenQueue.delete(sessionId);
    } else {
      const unseen = this.unseenQueue.get(sessionId);
      if (unseen) {
        for (const item of this.adapter.rawThread(sessionId)?.queue ?? []) {
          if (typeof item.id === 'string') unseen.delete(item.id);
        }
        if (unseen.size === 0) this.unseenQueue.delete(sessionId);
      }
    }
    const draft = this.adapter.loadDraft(sessionId);
    if (settledBubbleIds.length > 0 && draft.held.length > 0) {
      const settledSet = new Set(settledBubbleIds);
      // A live echo can replace the bubble before the queue patch or the request's reply arrives.
      const matched = draft.held.filter((item: HeldMessage): boolean =>
        item.bubbleId !== undefined && settledSet.has(item.bubbleId) && !couldBePriorEcho(item.sent));
      if (matched.length > 0) {
        this.markArrived(
          sessionId,
          matched.map((item: HeldMessage): string => item.id),
          matched.some((item: HeldMessage): boolean => item.switchTo !== undefined),
          isLiveSnapshot,
        );
        return;
      }
    }
    this.settleSwitch(sessionId, isLiveSnapshot);
  }

  async removeHeld(sessionId: string, itemId: string): Promise<HeldMessage | undefined> {
    if (this.inFlightIds.has(itemId)) return undefined;
    const epoch = this.sessionEpoch.get(sessionId) ?? 0;
    const current = this.adapter.loadDraft(sessionId);
    const removed = current.held.find((item: HeldMessage): boolean => item.id === itemId);
    if (removed === undefined || removed.sending === true) return undefined;
    this.clearLateTimer(itemId);
    this.adapter.updateDraft(sessionId, {
      ...current,
      held: current.held.filter((item: HeldMessage): boolean => item.id !== itemId),
    });
    this.adapter.onStateChanged?.(sessionId);
    const saved = await this.adapter.persistDraft(sessionId);
    if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) return undefined;
    if (!saved) {
      const latest = this.adapter.loadDraft(sessionId);
      this.adapter.updateDraft(sessionId, { ...latest, held: [removed].concat(latest.held) });
      this.adapter.onStateChanged?.(sessionId);
      return undefined;
    }
    return removed;
  }

  discardSession(sessionId: string): void {
    this.sessionEpoch.set(sessionId, (this.sessionEpoch.get(sessionId) ?? 0) + 1);
    this.unseenQueue.delete(sessionId);
    this.switchedSessions.delete(sessionId);
    this.pendingResync.delete(sessionId);
    this.lateTimers.forEach((entry: LateTimerEntry, itemId: string): void => {
      if (entry.sessionId === sessionId) {
        clearTimeout(entry.timer);
        this.lateTimers.delete(itemId);
      }
    });
  }

  discardHost(hostId: string): void {
    const prefix = `${hostId}/`;
    for (const sessionId of this.unseenQueue.keys()) {
      if (sessionId.startsWith(prefix)) this.discardSession(sessionId);
    }
    this.switchedSessions.forEach((sessionId: string): void => {
      if (sessionId.startsWith(prefix)) this.discardSession(sessionId);
    });
    this.pendingResync.forEach((sessionId: string): void => {
      if (sessionId.startsWith(prefix)) this.discardSession(sessionId);
    });
    this.lateTimers.forEach((entry: LateTimerEntry): void => {
      if (entry.sessionId.startsWith(prefix)) this.discardSession(entry.sessionId);
    });
  }

  disposeAll(): void {
    for (const entry of this.lateTimers.values()) clearTimeout(entry.timer);
    this.lateTimers.clear();
    this.pendingResync.clear();
    this.unseenQueue.clear();
  }

  private async deliverItem(
    sessionId: string,
    item: HeldMessage,
    putBackText: string | undefined,
    onPutBackAttachments: (() => void) | undefined,
    onReleaseAttachments: (() => void) | undefined,
    fromHeld: boolean,
    queuedItemId?: string,
  ): Promise<boolean> {
    const epoch = this.sessionEpoch.get(sessionId) ?? 0;
    const currentDraft = this.adapter.loadDraft(sessionId);
    const raw = this.adapter.rawThread(sessionId);
    const now = this.adapter.now();
    // Retrying the same request must not renew its retry window or lose its original anchor.
    const mark = (item.send?.unsure || queuedItemId) && item.sent !== undefined ? item.sent : createSentMark(raw?.entries, now);
    const hasOtherSending = currentDraft.held.some(
      (entry: HeldMessage): boolean => entry.id !== item.id && entry.sending === true,
    );
    const running = this.adapter.isRunning(sessionId) || this.adapter.hasOptimistic(sessionId) || hasOtherSending;
    const steered = item.sendNow === true;
    const showBubble = !running || steered;
    const bubbleId = showBubble ? `optimistic:${item.id}` : undefined;
    const attachments = item.attachments ?? [];
    const refs = item.refs ?? [];
    if (steered && mark !== item.sent && ((raw?.queue.length ?? 0) > 0 || this.unseenQueue.has(sessionId))) {
      recordQueueBefore(mark, raw?.queue ?? [], messageContent(item.text, attachments, refs),
        this.adapter.ownDeviceId(sessionId), this.unseenQueue.get(sessionId));
    }

    if (bubbleId !== undefined) {
      const receipt: OptimisticReceipt = { echoed: false };
      this.receipts.set(item.id, receipt);
      this.adapter.beginOptimistic(sessionId, bubbleId, item.text, steered, now, receipt, attachments, refs);
    }

    let pendingSend = item.send ?? this.adapter.createPendingSend?.(sessionId, item);
    if (queuedItemId && pendingSend) pendingSend = withSessionChanges(pendingSend, { queuedItemId });
    const inFlightItem: HeldMessage = {
      ...item,
      sending: true,
      late: fromHeld,
      bubbleId,
      sent: mark,
      ...(pendingSend !== undefined ? { send: pendingSend } : {}),
    };

    const nextHeld = currentDraft.held.some((entry: HeldMessage): boolean => entry.id === item.id)
      ? currentDraft.held.map((entry: HeldMessage): HeldMessage => (entry.id === item.id ? inFlightItem : entry))
      : currentDraft.held.concat([inFlightItem]);

    this.inFlightIds.add(item.id);
    this.adapter.updateDraft(sessionId, { ...currentDraft, held: nextHeld });
    this.adapter.onStateChanged?.(sessionId);
    void this.adapter.persistDraft(sessionId);

    if (!fromHeld && bubbleId === undefined) {
      const delay = this.adapter.lateDelayMs ?? 400;
      if (delay >= 0) {
        this.clearLateTimer(item.id);
        this.lateTimers.set(item.id, {
          sessionId,
          timer: setTimeout((): void => {
            this.lateTimers.delete(item.id);
            if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) return;
            const draftNow = this.adapter.loadDraft(sessionId);
            if (!draftNow.held.some((entry: HeldMessage): boolean => entry.id === item.id && entry.sending === true)) {
              return;
            }
            this.adapter.updateDraft(sessionId, {
              ...draftNow,
              held: draftNow.held.map((entry: HeldMessage): HeldMessage =>
                entry.id === item.id ? { ...entry, late: true } : entry),
            });
            this.adapter.onStateChanged?.(sessionId);
          }, delay),
        });
      }
    }

    try {
      if (!queuedItemId && item.switchTo !== undefined && !sessionHasSwitch(this.adapter.rawThread(sessionId), item.switchTo)) {
        await this.adapter.sendSwitchAgent(
          sessionId,
          item.switchTo,
          item.text,
          attachments,
          refs,
          pendingSend?.requestId,
        );
      } else {
        const itemId = queuedItemId ?? await this.adapter.sendQueue(
          sessionId,
          item.text,
          attachments,
          refs,
          pendingSend?.requestId,
        );
        if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) {
          this.finishInFlight(item.id);
          onReleaseAttachments?.();
          return false;
        }
        if (itemId !== null) {
          if (!queuedItemId && !this.adapter.rawThread(sessionId)?.queue.some((entry: WireEntry): boolean => entry.id === itemId)) {
            const unseen = this.unseenQueue.get(sessionId) ?? new Map<string, WireEntry[]>();
            unseen.set(itemId, messageContent(item.text, attachments, refs));
            this.unseenQueue.set(sessionId, unseen);
          }
          if (steered) {
            if (!queuedItemId && pendingSend) {
              // A restart during the second call must never queue the body again.
              pendingSend = withSessionChanges(pendingSend, { queuedItemId: itemId });
              const latest = this.adapter.loadDraft(sessionId);
              const held = latest.held.map((entry: HeldMessage): HeldMessage =>
                entry.id === item.id ? withSessionChanges(entry, { send: pendingSend }) : entry);
              this.adapter.updateDraft(sessionId, withSessionChanges(latest, { held }));
              void this.adapter.persistDraft(sessionId);
            }
            try {
              await this.adapter.sendNow(sessionId, itemId);
            } catch (error) {
              if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch || (pendingSend && isLostConnectionError(error))) {
                throw error;
              }
              if (bubbleId !== undefined) this.adapter.rollbackOptimistic(sessionId, bubbleId);
              if (cannotCheck(error as Error) || !this.adapter.onStillQueued) this.adapter.setIssue(sessionId, 'send');
              else this.adapter.onStillQueued();
            }
          } else if (bubbleId !== undefined) {
            this.adapter.rollbackOptimistic(sessionId, bubbleId);
          }
        }
      }
      this.finishInFlight(item.id);
      onReleaseAttachments?.();
      if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) return false;
      this.markArrived(sessionId, [item.id], item.switchTo !== undefined, false);
      return true;
    } catch (error) {
      const receipt = this.receipts.get(item.id);
      this.finishInFlight(item.id);
      if ((this.sessionEpoch.get(sessionId) ?? 0) !== epoch) {
        onReleaseAttachments?.();
        return false;
      }
      const stillHeld = this.adapter.loadDraft(sessionId).held.some(
        (entry: HeldMessage): boolean => entry.id === item.id,
      );
      if (!stillHeld || (receipt?.echoed === true && !couldBePriorEcho(mark))) {
        onReleaseAttachments?.();
        if (stillHeld) this.markArrived(sessionId, [item.id], item.switchTo !== undefined, false);
        return true;
      }
      if (bubbleId !== undefined) this.adapter.rollbackOptimistic(sessionId, bubbleId);

      const lostConnection = isLostConnectionError(error) ||
        (pendingSend !== undefined && error instanceof Error && mayHaveArrived(error));
      if (lostConnection) {
        // Require a fresh host snapshot before locateSentDelivery may inspect this SentMark,
        // and clear live readiness synchronously before awaiting persistDraft so no concurrent
        // send() or timer can flush against the stale thread.
        this.pendingResync.add(sessionId);
        const shouldResync = this.adapter.isLive(sessionId);
        if (shouldResync) {
          this.adapter.resyncSession?.(sessionId);
        }
        onReleaseAttachments?.();
        const latest = this.adapter.loadDraft(sessionId);
        const keptSend = pendingSend?.queuedItemId ? withSessionChanges(pendingSend, { unsure: true })
          : pendingSend !== undefined && error instanceof Error ? afterFailure(pendingSend, error) : undefined;
        const waitingItem: HeldMessage = {
          ...item,
          sending: false,
          late: false,
          bubbleId: undefined,
          sent: mark,
        };
        if (keptSend !== undefined) waitingItem.send = keptSend;
        else delete waitingItem.send;
        this.adapter.updateDraft(sessionId, {
          ...latest,
          held: latest.held.map((entry: HeldMessage): HeldMessage => (entry.id === item.id ? waitingItem : entry)),
        });
        this.adapter.onStateChanged?.(sessionId);
        await this.adapter.persistDraft(sessionId);
        return false;
      }

      // Explicit host refusal: remove this message and any waiting messages queued behind it,
      // then put them back into the composer in order.
      const latest = this.adapter.loadDraft(sessionId);
      const toPutBack = latest.held.filter(
        (entry: HeldMessage): boolean => entry.id === item.id ||
          (entry.sending !== true && entry.denyRequestId === undefined && !entry.send?.needsReview),
      );
      const putBackIds = new Set(toPutBack.map((entry: HeldMessage): string => entry.id));
      for (const entry of toPutBack) this.clearLateTimer(entry.id);
      this.adapter.updateDraft(sessionId, {
        ...latest,
        held: latest.held.filter((entry: HeldMessage): boolean => !putBackIds.has(entry.id)),
      });
      if (onPutBackAttachments !== undefined) onPutBackAttachments();
      for (let i = toPutBack.length - 1; i >= 0; i--) {
        const entry = toPutBack[i];
        const restoreText = entry.id === item.id && putBackText !== undefined ? putBackText : entry.text;
        const restored = entry.id === item.id && onPutBackAttachments !== undefined;
        this.adapter.putBackDraft(sessionId, restoreText, restored ? [] : (entry.attachments ?? []),
          restored ? [] : (entry.refs ?? []), entry.switchTo);
      }
      this.adapter.setIssue(sessionId, 'send');
      await this.adapter.persistDraft(sessionId);
      this.adapter.onStateChanged?.(sessionId);
      return false;
    }
  }

  private finishInFlight(itemId: string): void {
    this.clearLateTimer(itemId);
    this.inFlightIds.delete(itemId);
    this.receipts.delete(itemId);
  }

  private clearLateTimer(itemId: string): void {
    const entry = this.lateTimers.get(itemId);
    if (entry !== undefined) {
      clearTimeout(entry.timer);
      this.lateTimers.delete(itemId);
    }
  }

  private markArrived(
    sessionId: string,
    ids: readonly string[],
    hadSwitch: boolean,
    isLiveSnapshot: boolean,
  ): void {
    const idSet = new Set(ids);
    for (const id of ids) this.clearLateTimer(id);
    const current = this.adapter.loadDraft(sessionId);
    const nextHeld = current.held.filter((entry: HeldMessage): boolean => !idSet.has(entry.id));
    if (nextHeld.length !== current.held.length) {
      this.adapter.updateDraft(sessionId, { ...current, held: nextHeld });
      void this.adapter.persistDraft(sessionId);
    }
    if (hadSwitch) this.switchedSessions.add(sessionId);
    this.settleSwitch(sessionId, isLiveSnapshot);
    this.adapter.onStateChanged?.(sessionId);
  }

  private settleSwitch(sessionId: string, isLiveSnapshot: boolean): void {
    if (this.isSwitchTaken(sessionId)) return;
    const current = this.adapter.loadDraft(sessionId);
    if (current.switchTo === undefined) {
      this.switchedSessions.delete(sessionId);
      return;
    }
    const raw = this.adapter.rawThread(sessionId);
    const matched = sessionHasSwitch(raw, current.switchTo);
    const settledAfterSnapshot = this.switchedSessions.has(sessionId) && isLiveSnapshot;
    if (matched || settledAfterSnapshot) {
      this.clearSwitch(sessionId);
    }
  }
}
