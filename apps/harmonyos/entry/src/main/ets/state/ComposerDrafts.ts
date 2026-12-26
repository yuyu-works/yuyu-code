// What the composers hold and have not sent, by session: kept in memory while the app runs and
// saved on the device until it is sent or emptied.

import type { AttachmentRecord, ContentRefItem } from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import type { ProviderProtocol, SessionProviderView } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { StepPick, WorkflowPace } from '../../../../../yuyu_kit/src/main/ets/model/WorkflowModels';
import type { HeldMessage, SessionSwitchPick } from './DraftTypes';
import { savedSend, sentMessage } from './PendingSend';
import type { PendingSend } from './PendingSend';
import { withSessionChanges } from './SessionUpdates';

export type { HeldMessage } from './DraftTypes';

export interface DraftWorktree {
  mode: 'local' | 'worktree';
  base: string;
  branch: string;
}

/** What was chosen next to the text: where it goes and how it runs. */
export interface DraftOptions {
  hostId?: string;
  agentId?: string;
  projectPath?: string;
  noProject?: boolean;
  /** Option values by id, as New session sends them. */
  picks?: Record<string, string | boolean>;
  /** Absent: not chosen. Null: the agent's own account. */
  provider?: SessionProviderView | null;
  worktree?: DraftWorktree;
  model?: string;
  effort?: string;
  mode?: string;
  /** Server and sign-in that chose the workflow, pace and step overrides. */
  workflowOwner?: string;
  workflowId?: string;
  pace?: WorkflowPace;
  /** The workflow's steps that run with another agent than it says. */
  pins?: Record<string, StepPick>;
  /** Summarize the thread for the agent the session is switched to. */
  summarize?: boolean;
}

export interface DraftShare {
  id: string;
  fileIds: string[];
}

export interface SharedSessionSend {
  hostId: string;
  projectPath: string;
  // Older drafts can have a warning without a request ID.
  message?: string;
  requestId?: string;
}

export interface SessionDraft {
  /** A write may succeed even when its flush fails. Match retries by inbox item. */
  importedShares?: DraftShare[];
  text: string;
  held: HeldMessage[];
  attachments?: AttachmentRecord[];
  attachmentHost?: string;
  /** Index in the private share, even after a tile is removed. Empty entries stay removed on a move. */
  sharedFileIds?: string[];
  /** Still in the draft, but the host no longer holds these attachments. */
  expiredFileIds?: string[];
  /** Unanswered starts for this inbox item, including destinations the user left. */
  shareSends?: SharedSessionSend[];
  refs?: ContentRefItem[];
  options?: DraftOptions;
  /** The send of what is in the box, when no answer came to it. Dropped once the box is empty. */
  pending?: PendingSend;
  /** Messages on their way from the box, saved so that none is lost when the app is stopped now. */
  outgoing?: HeldMessage[];
  /** Staged agent switch for the next message in this session. */
  switchTo?: SessionSwitchPick;
}

export interface DraftStorage {
  /** The saved draft, or '' without one. */
  read(id: string): string;
  /** Null removes the saved draft. */
  write(id: string, encoded: string | null): Promise<void>;
}

/** `draft`: it could not be read or saved. `delivery`: a held message may or may not have arrived. */
export type DraftProblem = 'draft' | 'delivery';

export function firstMessageDraftId(hostId: string, botId: string, chatId: string): string {
  return `${hostId}/bot-chat/${botId}/${chatId}`;
}

export function refKey(ref: ContentRefItem): string {
  return `${ref.kind}:${ref.id}:${ref.pluginId ?? ''}:${ref.source ?? ''}`;
}

export function withRefs(current: ContentRefItem[], added: ContentRefItem[]): ContentRefItem[] {
  const known = new Set(current.map(refKey));
  return current.concat(added.filter((ref: ContentRefItem): boolean => !known.has(refKey(ref))));
}

/** Options alone are not a draft: nothing was written that could be lost. */
export function draftHasContent(draft: SessionDraft): boolean {
  return draft.sharedFileIds !== undefined || !boxIsEmpty(draft) || draft.held.length > 0 || (draft.outgoing?.length ?? 0) > 0 || draft.switchTo !== undefined;
}

export function boxIsEmpty(draft: SessionDraft): boolean {
  return draft.text.length === 0 && (draft.attachments?.length ?? 0) === 0 && (draft.refs?.length ?? 0) === 0;
}

/** Whether the box still holds the message of its unanswered send, not edited since. */
export function boxIsUnedited(draft: SessionDraft): boolean {
  return draft.pending !== undefined &&
    draft.pending.message === sentMessage(draft.text, draft.attachments, draft.refs);
}

/** Only a plain message can go again on its own: a held one does not keep what else was chosen for it. */
export function canHold(item: HeldMessage): boolean {
  return item.send !== undefined && item.send.options.length === 0;
}

// What was on its way when the app was stopped, or taken from the outbox, may have arrived.
function withUnanswered(draft: SessionDraft): SessionDraft {
  const unsure = (item: HeldMessage): HeldMessage => withSessionChanges(item, {
    sending: false, send: item.send === undefined ? undefined : withSessionChanges(item.send, { unsure: true }) });
  const outgoing = (draft.outgoing ?? []).map(unsure);
  const next = withSessionChanges(draft, { outgoing: undefined,
    held: draft.held.map((item: HeldMessage): HeldMessage =>
      item.sending === true && item.send !== undefined ? unsure(item) : item) });
  if (outgoing.length === 0) return next;
  const first = outgoing[0];
  if (outgoing.length === 1 && boxIsEmpty(next)) {
    return withSessionChanges(next, { text: first.text, attachments: first.attachments, refs: first.refs, pending: first.send });
  }
  // The rest wait in the outbox. One that cannot is put back as text, which `load` reports.
  return withSessionChanges(next, { held: outgoing.map((item: HeldMessage): HeldMessage => canHold(item) ? item
    : withSessionChanges(item, { sending: true, send: undefined })).concat(next.held) });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validRecords(records: unknown): boolean {
  return records === undefined || (Array.isArray(records) && records.every((record: unknown): boolean =>
    isObject(record) && typeof record.id === 'string' && record.id.length > 0 &&
    typeof record.name === 'string' && typeof record.type === 'string'));
}

function savedRefs(value: unknown): ContentRefItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter((ref: unknown): boolean => isObject(ref) && typeof ref.id === 'string' && ref.id.length > 0 &&
    typeof ref.name === 'string' && ['terminal', 'device', 'page', 'plugin'].includes(ref.kind as string));
}

function savedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// An option that cannot be read is left out: it must not take the text with it.
function savedOptions(value: unknown): DraftOptions | undefined {
  if (!isObject(value)) return undefined;
  const options: DraftOptions = {
    hostId: savedString(value.hostId),
    agentId: savedString(value.agentId),
    projectPath: savedString(value.projectPath),
    model: savedString(value.model),
    effort: savedString(value.effort),
    mode: savedString(value.mode),
    workflowOwner: savedString(value.workflowOwner),
    workflowId: savedString(value.workflowId),
  };
  if (value.pace === 'quick' || value.pace === 'balanced' || value.pace === 'thorough') options.pace = value.pace;
  if (value.noProject === true) options.noProject = true;
  if (value.summarize === true) options.summarize = true;
  if (isObject(value.picks)) {
    const picks: Record<string, string | boolean> = {};
    for (const key of Object.keys(value.picks)) {
      const pick = value.picks[key];
      if (typeof pick === 'string' || typeof pick === 'boolean') picks[key] = pick;
    }
    options.picks = picks;
  }
  if (isObject(value.pins)) {
    const pins: Record<string, StepPick> = {};
    for (const key of Object.keys(value.pins)) {
      const pin = value.pins[key];
      if (isObject(pin) && typeof pin.agentId === 'string') {
        pins[key] = { agentId: pin.agentId, model: savedString(pin.model) ?? null, effort: savedString(pin.effort) ?? null };
      }
    }
    options.pins = pins;
  }
  const provider = value.provider;
  if (provider === null) {
    options.provider = null;
  } else if (isObject(provider) && typeof provider.providerId === 'string' && typeof provider.model === 'string') {
    options.provider = {
      providerId: provider.providerId,
      model: provider.model,
      protocol: savedString(provider.protocol) as ProviderProtocol | undefined,
    };
  }
  const worktree = value.worktree;
  if (isObject(worktree) && (worktree.mode === 'local' || worktree.mode === 'worktree') &&
    typeof worktree.base === 'string' && typeof worktree.branch === 'string') {
    options.worktree = { mode: worktree.mode, base: worktree.base, branch: worktree.branch };
  }
  return options;
}

// Upload IDs change when returning to a computer. Original files keep their position in the share,
// while files added in the editor are identified by the computer's own attachment ID.
export function sharedMessage(text: string, ids: string[], originals: string[]): string {
  return JSON.stringify([text.trim(), ids.map((id: string): number | string => {
    const index = originals.indexOf(id);
    return index >= 0 ? index : id;
  })]);
}

interface StoredDraft extends SessionDraft {
  shareUnconfirmed?: boolean;
  shareSend?: PendingSend;
}

function savedShareSends(draft: StoredDraft): SharedSessionSend[] | undefined {
  if (Array.isArray(draft.shareSends)) {
    return draft.shareSends.filter((row: SharedSessionSend): boolean => isObject(row) &&
      !!savedString(row.hostId) && !!savedString(row.projectPath) &&
      ((row.message === undefined && row.requestId === undefined) || (!!savedString(row.message) && !!savedString(row.requestId))));
  }
  if (draft.shareUnconfirmed !== true) return undefined;
  const send = savedSend(draft.shareSend);
  const hostId = send?.scope ?? savedString(draft.attachmentHost);
  const projectPath = send?.options ?? savedString(draft.options?.projectPath);
  if (!hostId || !projectPath) return undefined;
  const row: SharedSessionSend = { hostId, projectPath };
  if (send) {
    // Read the original sentMessage, even if the editor now contains different text.
    try {
      const parts = JSON.parse(send.message) as Object[];
      if (Array.isArray(parts) && typeof parts[0] === 'string' && Array.isArray(parts[1]) &&
        parts[1].every((id: Object): boolean => typeof id === 'string')) {
        row.message = sharedMessage(parts[0], parts[1] as string[], draft.sharedFileIds ?? []);
        row.requestId = send.requestId;
      }
    } catch { /* A missing message can still show the warning. */ }
  }
  return [row];
}

export function decodeDraft(encoded: string): SessionDraft {
  if (encoded.length === 0) return { text: '', held: [] };
  const value = JSON.parse(encoded) as StoredDraft;
  if (!isObject(value) || typeof value.text !== 'string' || !Array.isArray(value.held) ||
    !validRecords(value.attachments) ||
    (value.importedShares !== undefined && (!Array.isArray(value.importedShares) ||
      value.importedShares.some((share: DraftShare): boolean => !isObject(share) || typeof share.id !== 'string' ||
        !Array.isArray(share.fileIds) || share.fileIds.some((id: string): boolean => typeof id !== 'string')))) ||
    (value.expiredFileIds !== undefined && (!Array.isArray(value.expiredFileIds) ||
      value.expiredFileIds.some((id: string): boolean => typeof id !== 'string' ||
        !value.attachments?.some((record: AttachmentRecord): boolean => record.id === id)))) ||
    (value.sharedFileIds !== undefined && (!Array.isArray(value.sharedFileIds) ||
      value.sharedFileIds.some((id: string): boolean => typeof id !== 'string'))) ||
    (value.attachmentHost !== undefined && typeof value.attachmentHost !== 'string') ||
    (value.outgoing !== undefined && !Array.isArray(value.outgoing)) ||
    value.held.concat(value.outgoing ?? []).some((message: HeldMessage): boolean => !isObject(message) ||
      !validRecords(message.attachments) || typeof message.id !== 'string' || typeof message.text !== 'string' ||
      (message.sending !== undefined && typeof message.sending !== 'boolean'))) {
    throw new Error('Invalid session draft');
  }
  const saved = (message: HeldMessage): HeldMessage => withSessionChanges(message, {
    refs: message.refs === undefined ? undefined : savedRefs(message.refs), send: savedSend(message.send) });
  return withSessionChanges(value as StoredDraft, {
    refs: savedRefs(value.refs),
    options: savedOptions(value.options),
    held: value.held.map(saved),
    pending: savedSend(value.pending),
    shareSends: savedShareSends(value as StoredDraft), shareUnconfirmed: undefined, shareSend: undefined,
    outgoing: value.outgoing?.map(saved),
  });
}

export class ComposerDrafts {
  private readonly storage: DraftStorage;
  private readonly problem: (id: string, problem: DraftProblem) => void;
  private readonly delay: number;
  private readonly drafts: Map<string, SessionDraft> = new Map();
  private readonly timers: Map<string, number> = new Map();
  private openId: string | null = null;

  constructor(storage: DraftStorage, problem: (id: string, problem: DraftProblem) => void, delay: number = 1000) {
    this.storage = storage;
    this.problem = problem;
    this.delay = delay;
  }

  load(id: string): SessionDraft {
    const cached = this.drafts.get(id);
    if (cached !== undefined) return cached;
    let draft: SessionDraft = { text: '', held: [] };
    try { draft = withUnanswered(decodeDraft(this.storage.read(id))); } catch { this.problem(id, 'draft'); }
    const uncertain = draft.held.filter((item: HeldMessage): boolean => item.sending === true);
    if (uncertain.length > 0) {
      draft = withSessionChanges(draft, {
        text: uncertain.map((item: HeldMessage): string => item.text).concat([draft.text]).filter(Boolean).join('\n\n'),
        held: draft.held.filter((item: HeldMessage): boolean => item.sending !== true),
        attachments: uncertain.flatMap((item: HeldMessage): AttachmentRecord[] => item.attachments ?? [])
          .concat(draft.attachments ?? []),
        refs: withRefs(uncertain.flatMap((item: HeldMessage): ContentRefItem[] => item.refs ?? []), draft.refs ?? []),
      });
      this.problem(id, 'delivery');
    }
    this.drafts.set(id, draft);
    return draft;
  }

  replace(id: string, draft: SessionDraft): void {
    this.drafts.set(id, draft);
  }

  /** The session whose draft the shared composer state now shows. */
  open(id: string): SessionDraft {
    this.openId = id;
    return this.load(id);
  }

  /** Saves what is not saved yet. From here on the closing page's text area has no say. */
  close(): void {
    const id = this.openId;
    this.openId = null;
    if (id !== null) this.flush(id);
  }

  /**
   * What a session's text area reports. It reports every change of its text, not only typing: when
   * a session closes, the composer state its page still shows is cleared or filled with the next
   * session's draft, and the page passes that on under its own id. Only the open session's counts.
   */
  type(id: string, text: string): SessionDraft {
    const current = this.load(id);
    return id !== this.openId || current.text === text ? current : this.change(id, { text });
  }

  change(id: string, changes: Partial<SessionDraft>): SessionDraft {
    let next = withSessionChanges(this.load(id), changes);
    if (next.pending !== undefined && boxIsEmpty(next)) next = withSessionChanges(next, { pending: undefined });
    this.drafts.set(id, next);
    // Emptied or sent: gone at once, so that it does not come back when the app is stopped now.
    if (draftHasContent(next)) this.schedule(id);
    else void this.save(id);
    return next;
  }

  /** The options to show again with a draft. Those of a message sent or emptied since are dropped. */
  restoreOptions(id: string): DraftOptions | undefined {
    const draft = this.load(id);
    if (draftHasContent(draft)) return draft.options;
    if (draft.options !== undefined) this.drafts.set(id, withSessionChanges(draft, { options: undefined }));
    return undefined;
  }

  flush(id: string): void {
    if (this.timers.has(id)) void this.save(id);
  }

  flushAll(): void {
    for (const id of Array.from(this.timers.keys())) this.flush(id);
  }

  async save(id: string): Promise<boolean> {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    try {
      const draft = this.load(id);
      await this.storage.write(id, draftHasContent(draft) ? JSON.stringify(draft) : null);
      return true;
    } catch {
      this.problem(id, 'draft');
      return false;
    }
  }

  private schedule(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.set(id, setTimeout((): void => { void this.save(id); }, this.delay));
  }
}
