import type { AttachmentRecord, ContentRefItem, SessionProviderView } from '../../../../../yuyu_kit/src/main/ets/index';
import type { SentDeliveryThread, SentMark, WireEntry } from './OptimisticSend';
import type { PendingSend } from './PendingSend';

/** Raw host thread state inspected for reconnect delivery verification and switch settling. */
export interface RawSessionThreadState extends SentDeliveryThread {
  entries: WireEntry[];
  queue: WireEntry[];
  older?: number;
  agentId?: string;
  provider?: SessionProviderView | null;
}

/** Agent switch picked to take over on the next message. */
export interface SessionSwitchPick {
  agentId: string;
  options?: Record<string, string | boolean>;
  summarize?: boolean;
  provider?: SessionProviderView | null;
}

/** A message the host has not confirmed yet: queued offline, awaiting reconnect check, or in flight. */
export interface HeldMessage {
  id: string;
  text: string;
  sending?: boolean;
  /** If the host queues this message, send that queue item into the turn. */
  sendNow?: boolean;
  compactBeforeSend?: boolean;
  /** This draft belongs to a permission answer until that answer is confirmed. */
  denyRequestId?: string;
  /** Runtime-only: true once an in-flight non-bubble send has waited long enough to show "Sending…". */
  late?: boolean;
  /** Runtime-only: local optimistic bubble ID while shown directly in the thread. */
  bubbleId?: string;
  attachments?: AttachmentRecord[];
  refs?: ContentRefItem[];
  switchTo?: SessionSwitchPick;
  /** Where the thread stood when this message went on the wire; undefined before first dispatch. */
  sent?: SentMark;
  /** Absent for one no computer was sent yet, and for one an earlier version saved. */
  send?: PendingSend;
}

export interface SessionDraft {
  text: string;
  held: HeldMessage[];
  attachments?: AttachmentRecord[];
  attachmentHost?: string;
  switchTo?: SessionSwitchPick;
}

export interface NormalizedLoadedDraft {
  draft: SessionDraft;
  legacyUncertain: boolean;
}

/**
 * Normalizes a persisted draft read on startup.
 * - Messages that were in flight WITH a `SentMark` stay in `held` (`sending: false`) so reconnect
 *   verifies against the host thread before deciding whether they arrived or need resending.
 * - Legacy `sending: true` entries without a `SentMark` fall back to restoring into `text`.
 * - A persisted handover message restores `draft.switchTo` if missing.
 */
export function normalizeLoadedDraft(draft: SessionDraft): NormalizedLoadedDraft {
  const legacyUncertain: HeldMessage[] = [];
  const held: HeldMessage[] = [];
  for (const item of draft.held) {
    if (item.denyRequestId !== undefined) {
      held.push({ id: item.id, text: item.text, sending: false, denyRequestId: item.denyRequestId,
        attachments: item.attachments, refs: item.refs });
    } else if (item.sending === true) {
      if (item.sent !== undefined || item.send !== undefined) {
        held.push({
          id: item.id,
          text: item.text,
          sending: false,
          sendNow: item.sendNow,
          attachments: item.attachments,
          refs: item.refs,
          switchTo: item.switchTo,
          sent: item.sent,
          send: item.send !== undefined ? { ...item.send, unsure: true } : undefined,
        });
      } else {
        legacyUncertain.push(item);
      }
    } else {
      held.push({
        id: item.id,
        text: item.text,
        sending: false,
        sendNow: item.sendNow,
        compactBeforeSend: item.compactBeforeSend,
        attachments: item.attachments,
        refs: item.refs,
        switchTo: item.switchTo,
        sent: item.sent,
        send: item.send,
      });
    }
  }

  let nextText = draft.text;
  let nextAttachments = draft.attachments;
  if (legacyUncertain.length > 0) {
    nextText = legacyUncertain
      .map((item: HeldMessage): string => item.text)
      .concat([draft.text])
      .filter((part: string): boolean => part.length > 0)
      .join('\n\n');
    const mergedAttachments = legacyUncertain
      .flatMap((item: HeldMessage): AttachmentRecord[] => item.attachments ?? [])
      .concat(draft.attachments ?? []);
    nextAttachments = mergedAttachments.length > 0 ? mergedAttachments : undefined;
  }

  const handover = handoverMessageOf(held);
  const switchTo = draft.switchTo ?? handover?.switchTo;
  const next: SessionDraft = {
    text: nextText,
    held,
    ...(nextAttachments !== undefined ? { attachments: nextAttachments } : {}),
    ...(draft.attachmentHost !== undefined ? { attachmentHost: draft.attachmentHost } : {}),
    ...(switchTo !== undefined ? { switchTo } : {}),
  };
  return { draft: next, legacyUncertain: legacyUncertain.length > 0 };
}

/** Strips runtime-only UI fields before writing a draft to preferences. */
export function serializeDraftForStorage(draft: SessionDraft): SessionDraft {
  const held: HeldMessage[] = draft.held.map((item: HeldMessage): HeldMessage => {
    const out: HeldMessage = { id: item.id, text: item.text };
    if (item.sending === true) out.sending = true;
    if (item.sendNow === true) out.sendNow = true;
    if (item.compactBeforeSend === true) out.compactBeforeSend = true;
    if (item.denyRequestId !== undefined) out.denyRequestId = item.denyRequestId;
    if (item.attachments !== undefined && item.attachments.length > 0) out.attachments = item.attachments;
    if (item.refs !== undefined && item.refs.length > 0) out.refs = item.refs;
    if (item.switchTo !== undefined) out.switchTo = item.switchTo;
    if (item.sent !== undefined) out.sent = item.sent;
    if (item.send !== undefined) out.send = item.send;
    return out;
  });
  const out: SessionDraft = { text: draft.text, held };
  if (draft.attachments !== undefined && draft.attachments.length > 0) out.attachments = draft.attachments;
  if (draft.attachmentHost !== undefined) out.attachmentHost = draft.attachmentHost;
  if (draft.switchTo !== undefined) out.switchTo = draft.switchTo;
  return out;
}

/** Adds text below what a draft already says. */
export function joinDraftText(current: string, added: string): string {
  if (added.trim().length === 0) return current;
  return current.trim().length > 0 ? `${current}\n\n${added}` : added;
}

export function isDraftEmpty(draft: SessionDraft): boolean {
  return draft.text.length === 0 &&
    draft.held.length === 0 &&
    (draft.attachments?.length ?? 0) === 0 &&
    draft.switchTo === undefined;
}

/** Held cards shown above the composer: excludes items already rendered as optimistic bubbles or fresh sends. */
export function visibleHeldCards(held: readonly HeldMessage[]): HeldMessage[] {
  return held.filter((item: HeldMessage): boolean =>
    item.bubbleId === undefined && (item.sending !== true || item.late === true));
}

/** The message that hands the session to another agent, if one is in flight or waiting. */
export function handoverMessageOf(held: readonly HeldMessage[]): HeldMessage | undefined {
  return held.find((item: HeldMessage): boolean => item.switchTo !== undefined);
}
