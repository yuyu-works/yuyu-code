// What the composers hold and have not sent, by session: kept in memory while the app runs and
// saved on the device until it is sent or emptied.

import { attachmentFingerprintOf, pruneHostShareSends, readStepPickExtra, SHARE_DRAFT_PREFIX } from '../../../../../yuyu_kit/src/main/ets/index';
import type { AttachmentRecord, ContentRefItem } from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import type { ProviderProtocol, SessionProviderView } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { NEW_SESSION_DRAFT_PREFIX, newSessionDraftKey } from '../../../../../yuyu_kit/src/main/ets/model/NewSessionDraft';
import type { StepPick } from '../../../../../yuyu_kit/src/main/ets/model/WorkflowModels';
import type { HeldMessage, SessionSwitchPick } from './DraftTypes';
import { savedSend, sentMessage } from './PendingSend';
import type { PendingSend } from './PendingSend';
import { withSessionChanges } from './SessionUpdates';

export type { HeldMessage } from './DraftTypes';

export interface DraftWorktree {
  mode: 'local' | 'worktree';
  base: string;
  branch: string;
  picked?: boolean;
}

/** What was chosen next to the text: where it goes and how it runs. */
export interface DraftOptions {
  hostId?: string;
  agentId?: string;
  /** The host's opaque workspace hash, never a profile or email. */
  accountId?: string;
  /** An attempted workflow retains its login for retries without becoming a manual choice. */
  automaticAgent?: boolean;
  projectPath?: string;
  noProject?: boolean;
  /** Option values by id, as New session sends them. */
  picks?: Record<string, string | boolean>;
  /** Absent: not chosen. Null: the agent's own account. */
  provider?: SessionProviderView | null;
  worktree?: DraftWorktree;
  taskWorktree?: DraftWorktree;
  model?: string;
  effort?: string;
  mode?: string;
  /** Server and sign-in that chose the workflow and step overrides. */
  workflowOwner?: string;
  workflowId?: string;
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
  /** Independent new-session drafts on other computers. */
  otherDrafts?: SessionDraft[];
  /** Identify a Bot draft across retries, even if the destination write outlives its flush. */
  botDraftVersion?: string;
  movedBotVersion?: string;
  /** The server and account using the original first-message key. */
  firstOwner?: string;
  /** A write may succeed even when its flush fails. Match retries by inbox item. */
  importedShares?: DraftShare[];
  text: string;
  held: HeldMessage[];
  attachments?: AttachmentRecord[];
  /** Content fingerprints (name, type, SHA-256) for editor-added attachments, keyed by upload ID. */
  attachmentDigests?: Record<string, string>;
  attachmentHost?: string;
  /** Index in the private share, even after a tile is removed. Empty entries stay removed on a move. */
  sharedFileIds?: string[];
  /** The inbox entry can be retired before the draft deletion reaches disk. */
  shareOwner?: string;
  /** Still in the draft, but the host no longer holds these attachments. */
  expiredFileIds?: string[];
  /** Unanswered starts for this inbox item, including destinations the user left. */
  shareSends?: SharedSessionSend[];
  refs?: ContentRefItem[];
  options?: DraftOptions;
  /** An unanswered first Bot send belongs to its chat even when the box is empty. */
  pending?: PendingSend;
  /** Messages on their way from the box, saved so that none is lost when the app is stopped now. */
  outgoing?: HeldMessage[];
  /** Staged agent switch for the next message in this session. */
  switchTo?: SessionSwitchPick;
}

export interface DraftStorage {
  /** The saved draft, or '' without one. Throws if the record cannot be read. */
  read(id: string): string;
  /** Null removes the saved draft. */
  write(id: string, encoded: string | null, interrupted?: boolean): Promise<void>;
  /** Retire this pairing before allowing its old records to be collected. */
  removePrefix(prefix: string): Promise<void>;
  /** Durable stores must isolate the old records before committing a local removal. */
  forgetPairing?(prefix: string, forget: () => Promise<boolean>): Promise<boolean>;
  /** Retry only the cleanup, without retiring the current pairing. */
  retryCleanup?(failed: (prefix: string) => void): void;
  watchRemoval?(clear: ((scope: string, shareIds: string[]) => void) | null): void;
  /** Lists stored draft keys matching a prefix (best-effort; used for share-draft cleanup). */
  listPrefix?(prefix: string): string[];
}

/** A storage failure, a draft moved aside after decoding failed, or an uncertain delivery. */
export type DraftProblem = 'draft' | 'invalid' | 'delivery';

export function firstMessageDraftId(hostId: string, botId: string, chatId: string): string {
  return `${hostId}/bot-chat/${botId}/${chatId}`;
}

export function isFirstBotSend(id: string, send: PendingSend | undefined): boolean {
  return send !== undefined && id.startsWith(firstMessageDraftId(id.split('/')[0], send.scope, ''));
}

interface FirstBotDelivery {
  remainingText: string;
  fileIds: string[];
}

/** Match the delivered part of sentMessage, even when the entire follow-up has changed. */
export function firstBotDelivery(id: string, draft: SessionDraft): FirstBotDelivery | undefined {
  const send = draft.pending;
  if (!send || !isFirstBotSend(id, send)) return undefined;
  let parts: Object[];
  try {
    parts = JSON.parse(send.message) as Object[];
  } catch {
    return undefined;
  }
  if (!Array.isArray(parts) || typeof parts[0] !== 'string' || !Array.isArray(parts[1]) ||
    !parts[1].every((key: Object): boolean => typeof key === 'string')) return undefined;
  const original = parts[0];
  let remainingText = draft.text;
  if (send.firstFollowUp !== null && remainingText.trim() === original) {
    remainingText = '';
  } else if (typeof send.firstFollowUp === 'string') {
    // The joined follow-up can be edited in full.
    const text = remainingText.trimStart();
    const split = text.indexOf('\n\n', original.length);
    if (split >= 0 && text.slice(0, split).trimEnd() === original) remainingText = text.slice(split + 2);
  }
  return { remainingText, fileIds: parts[1] as string[] };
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
  return !!draft.otherDrafts?.length || activeDraftHasContent(draft);
}

function activeDraftHasContent(draft: SessionDraft): boolean {
  return draft.sharedFileIds !== undefined || !boxIsEmpty(draft) ||
    draft.held.length > 0 || (draft.outgoing?.length ?? 0) > 0 || draft.switchTo !== undefined;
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
function withUnanswered(id: string, draft: SessionDraft): SessionDraft {
  const unsure = (item: HeldMessage): HeldMessage => withSessionChanges(item, {
    sending: false, send: item.send === undefined ? undefined : withSessionChanges(item.send, { unsure: true }) });
  const outgoing = (draft.outgoing ?? []).map(unsure);
  const next = withSessionChanges(draft, { outgoing: undefined,
    held: draft.held.map((item: HeldMessage): HeldMessage =>
      item.sending === true && (item.denyRequestId !== undefined || item.send !== undefined || item.sent !== undefined)
        ? unsure(item) : item) });
  if (outgoing.length === 0) return next;
  const first = outgoing[0];
  if (outgoing.length === 1 && boxIsEmpty(next)) {
    return withSessionChanges(next, { text: first.text, attachments: first.attachments, refs: first.refs, pending: first.send });
  }
  // Like a button timeout, a restart must keep the first Bot request out of the session queue.
  // A receipt can then retire just the original prefix and leave the follow-up in its chat.
  const send = first.send;
  if (outgoing.length === 1 && send && isFirstBotSend(id, send)) {
    const joined = first.text.length > 0 && next.text.length > 0;
    return withSessionChanges(next, {
      text: joined ? `${first.text}\n\n${next.text}` : first.text || next.text,
      attachments: (first.attachments ?? []).concat(next.attachments ?? []),
      refs: withRefs(first.refs ?? [], next.refs ?? []),
      pending: joined ? withSessionChanges(send, { firstFollowUp: next.text }) : send,
    });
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

function savedWorktree(value: unknown): DraftWorktree | undefined {
  if (isObject(value) && (value.mode === 'local' || value.mode === 'worktree') &&
    typeof value.base === 'string' && typeof value.branch === 'string') {
    const out: DraftWorktree = { mode: value.mode, base: value.base, branch: value.branch };
    if (value.picked === true) out.picked = true;
    return out;
  }
  return undefined;
}

// An option that cannot be read is left out: it must not take the text with it.
function savedOptions(value: unknown): DraftOptions | undefined {
  if (!isObject(value)) return undefined;
  const options: DraftOptions = {
    hostId: savedString(value.hostId),
    agentId: savedString(value.agentId),
    accountId: savedString(value.accountId),
    projectPath: savedString(value.projectPath),
    model: savedString(value.model),
    effort: savedString(value.effort),
    mode: savedString(value.mode),
    workflowOwner: savedString(value.workflowOwner),
    workflowId: savedString(value.workflowId),
  };
  if (value.automaticAgent === true) options.automaticAgent = true;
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
        const next: StepPick = {
          agentId: pin.agentId,
          model: savedString(pin.model) ?? null,
          effort: savedString(pin.effort) ?? null,
        };
        const extra = readStepPickExtra(pin.extra as Object | null | undefined) ?? readStepPickExtra(pin as Object);
        if (extra !== undefined) next.extra = extra;
        pins[key] = next;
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
  const worktree = savedWorktree(value.worktree);
  if (worktree !== undefined) options.worktree = worktree;
  const taskWorktree = savedWorktree(value.taskWorktree);
  if (taskWorktree !== undefined) options.taskWorktree = taskWorktree;
  return options;
}

// Upload IDs change when returning to a computer. Original files keep their position in the share,
// while files added in the editor match by content fingerprint when available, falling back to upload ID.
export function sharedMessage(
  text: string,
  ids: string[],
  originals: string[],
  digests?: Record<string, string>,
): string {
  return JSON.stringify([text.trim(), ids.map((id: string): number | string => {
    const index = originals.indexOf(id);
    if (index >= 0) return index;
    const digest = digests?.[id];
    return digest && digest.length > 0 ? digest : id;
  })]);
}

interface VoiceText {
  owner: string;
  text: string;
}

function savedAttachmentDigests(value: unknown, attachments?: AttachmentRecord[]): Record<string, string> | undefined {
  if (!isObject(value) || !attachments || attachments.length === 0) return undefined;
  const live = new Set(attachments.map((record: AttachmentRecord): string => record.id));
  const out: Record<string, string> = {};
  let count = 0;
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (typeof entry === 'string' && entry.length > 0 && live.has(key)) {
      out[key] = entry;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

function collectAttachmentDigests(
  attachments: ReadonlyArray<AttachmentRecord>,
  primary?: Record<string, string>,
  fallback?: Record<string, string>,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  let count = 0;
  for (const record of attachments) {
    const fingerprint = attachmentFingerprintOf(record) ?? primary?.[record.id] ?? fallback?.[record.id];
    if (fingerprint && fingerprint.length > 0) {
      out[record.id] = fingerprint;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

interface StoredDraft extends SessionDraft {
  voiceTexts?: VoiceText[];
  shareUnconfirmed?: boolean;
  shareSend?: PendingSend;
}

/** A paired computer or a matching account name alone is never proof of ownership. */
export function draftOwnerOnServer(owner: string | undefined, scope: string): boolean {
  if (typeof owner !== 'string' || !owner.startsWith(NEW_SESSION_DRAFT_PREFIX)) return false;
  try {
    const pair = JSON.parse(owner.slice(NEW_SESSION_DRAFT_PREFIX.length)) as string[];
    return Array.isArray(pair) && pair.length === 2 && pair[0] === scope && typeof pair[1] === 'string' &&
      owner === newSessionDraftKey(scope, pair[1]);
  } catch {
    return false;
  }
}

/** Matches workflow notes and sub-session drafts scoped to a server and account. */
export function workflowNoteOnServer(id: string, scope: string): boolean {
  const note = /^(?:[^/]+\/|\/[^/]+\/[0-9]+\/)(?:workflow|sub-session)\/[^/]+\/(\[.*\])$/.exec(id);
  return note !== null && draftOwnerOnServer(NEW_SESSION_DRAFT_PREFIX + note[1], scope);
}

function draftOnServer(key: string, scope: string, shareIds: string[], firstOwner?: string): boolean {
  const id = key.endsWith('.unreadable') ? key.slice(0, -'.unreadable'.length) : key;
  if (draftOwnerOnServer(id, scope) || workflowNoteOnServer(id, scope)) return true;
  if (id.startsWith('new-session:') && shareIds.includes(id.slice('new-session:'.length))) return true;
  // An unclaimed Bot share keeps its owner in the key, even if its backup is unreadable.
  const share = /^(?:[^/]+\/|\/[^/]+\/[0-9]+\/)bot-share\/[^/]+\/(new-session@.*)$/.exec(id);
  if (share) return draftOwnerOnServer(share[1], scope);
  // Original and rotated pairing keys. Only the first Bot owner uses the unsuffixed form.
  const bot = /^(?:[^/]+\/|\/[^/]+\/[0-9]+\/)bot-chat\/[^/]+\/[^/]+(?:\/(new-session@.*))?$/.exec(id);
  if (!bot) return false;
  if (bot[1] && firstOwner !== undefined && firstOwner !== bot[1]) return false;
  return draftOwnerOnServer(bot[1] ?? firstOwner, scope);
}

/** Return null only for an exclusively owned draft. Preserve unsent messages and unrelated fields. */
export function withoutServerDraft(key: string, encoded: string, scope: string,
  shareIds: string[] = []): string | null {
  let draft: StoredDraft | undefined;
  if (key.includes('/bot-chat/') || key.startsWith('new-session:share-') || encoded.includes('"voiceTexts"')) {
    try { draft = JSON.parse(encoded) as StoredDraft; } catch { /* A scoped backup still has its own key. */ }
  }
  if (key.startsWith('new-session:share-') && draftOwnerOnServer(draft?.shareOwner, scope)) return null;
  if (draftOnServer(key, scope, shareIds, draft?.firstOwner)) return null;
  if (!draft || !Array.isArray(draft.voiceTexts)) return encoded;
  const kept = draft.voiceTexts.filter((voice: VoiceText): boolean => !draftOwnerOnServer(voice?.owner, scope));
  if (kept.length === draft.voiceTexts.length) return encoded;
  draft.voiceTexts = kept;
  return JSON.stringify(draft);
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
  return decodeStoredDraft(JSON.parse(encoded) as StoredDraft);
}

function decodeStoredDraft(value: StoredDraft): SessionDraft {
  if (!isObject(value) || typeof value.text !== 'string' || !Array.isArray(value.held) ||
    (value.voiceTexts !== undefined && (!Array.isArray(value.voiceTexts) ||
      value.voiceTexts.some((entry: VoiceText): boolean => !isObject(entry) ||
        !savedString(entry.owner) || typeof entry.text !== 'string'))) ||
    !validRecords(value.attachments) ||
    (value.otherDrafts !== undefined && (!Array.isArray(value.otherDrafts) ||
      value.otherDrafts.some((other: SessionDraft): boolean => !isObject(other) ||
        !savedString(other.attachmentHost) || other.otherDrafts !== undefined))) ||
    (value.importedShares !== undefined && (!Array.isArray(value.importedShares) ||
      value.importedShares.some((share: DraftShare): boolean => !isObject(share) || typeof share.id !== 'string' ||
        !Array.isArray(share.fileIds) || share.fileIds.some((id: string): boolean => typeof id !== 'string')))) ||
    (value.expiredFileIds !== undefined && (!Array.isArray(value.expiredFileIds) ||
      value.expiredFileIds.some((id: string): boolean => typeof id !== 'string' ||
        !value.attachments?.some((record: AttachmentRecord): boolean => record.id === id)))) ||
    (value.sharedFileIds !== undefined && (!Array.isArray(value.sharedFileIds) ||
      value.sharedFileIds.some((id: string): boolean => typeof id !== 'string'))) ||
    (value.attachmentHost !== undefined && typeof value.attachmentHost !== 'string') ||
    (value.firstOwner !== undefined && typeof value.firstOwner !== 'string') ||
    (value.outgoing !== undefined && !Array.isArray(value.outgoing)) ||
    value.held.concat(value.outgoing ?? []).some((message: HeldMessage): boolean => !isObject(message) ||
      !validRecords(message.attachments) || typeof message.id !== 'string' || typeof message.text !== 'string' ||
      (message.sending !== undefined && typeof message.sending !== 'boolean'))) {
    throw new Error('Invalid session draft');
  }
  const saved = (message: HeldMessage): HeldMessage => withSessionChanges(message, {
    refs: message.refs === undefined ? undefined : savedRefs(message.refs), send: savedSend(message.send) });
  return withSessionChanges(value as StoredDraft, {
    attachmentDigests: savedAttachmentDigests(value.attachmentDigests, value.attachments),
    refs: savedRefs(value.refs),
    options: savedOptions(value.options),
    otherDrafts: value.otherDrafts?.map((other: SessionDraft): SessionDraft => decodeStoredDraft(other)),
    botDraftVersion: savedString(value.botDraftVersion),
    movedBotVersion: savedString(value.movedBotVersion),
    held: value.held.map(saved),
    pending: savedSend(value.pending),
    shareSends: savedShareSends(value as StoredDraft), shareUnconfirmed: undefined, shareSend: undefined,
    outgoing: value.outgoing?.map(saved),
  });
}

function draftHost(draft: SessionDraft): string | undefined {
  return draft.attachmentHost || draft.options?.hostId;
}

// Host switches copy drafts without editing them. Keep the submission version across these
// copies only, so typing the same message again still makes it a different draft.
const versions = new WeakMap<SessionDraft, number>();
let nextVersion = 0;

function withOtherDrafts(draft: SessionDraft, others: SessionDraft[]): SessionDraft {
  const next = withSessionChanges(draft, { otherDrafts: others.length ? others : undefined });
  const version = versions.get(draft);
  if (version !== undefined) versions.set(next, version);
  return next;
}

function selectHostDraft(draft: SessionDraft, hostId: string): SessionDraft {
  const others = draft.otherDrafts ?? [];
  const selected: SessionDraft = others.find((other: SessionDraft): boolean => other.attachmentHost === hostId) ??
    { text: '', held: [], attachmentHost: hostId };
  const kept = others.filter((other: SessionDraft): boolean => other.attachmentHost !== hostId);
  const current = withOtherDrafts(draft, []);
  if (draftHasContent(current)) kept.push(current);
  return withOtherDrafts(selected, kept);
}

function mergeEdits(saved: SessionDraft, edits: SessionDraft): SessionDraft {
  const files = edits.attachments ?? [];
  const original = saved.attachments ?? [];
  const restoreHost = original.length > 0 && !!saved.attachmentHost && !!edits.options?.hostId &&
    saved.attachmentHost !== edits.options.hostId;
  // Choices made before the first read succeeded cannot authorize a different login
  // or a broader permission mode for the recovered message.
  const restoreAccount = !boxIsEmpty(saved) && !!saved.options?.hostId && !!saved.options.agentId;
  const mergedAttachments = files.concat(original.filter((file: AttachmentRecord): boolean =>
    !files.some((item: AttachmentRecord): boolean => item.id === file.id)));
  return withSessionChanges(saved, {
    text: [edits.text, saved.text].filter(Boolean).join('\n\n'),
    attachments: mergedAttachments,
    attachmentDigests: collectAttachmentDigests(mergedAttachments, edits.attachmentDigests, saved.attachmentDigests),
    attachmentHost: files.length ? edits.attachmentHost ?? saved.attachmentHost : saved.attachmentHost ?? edits.attachmentHost,
    refs: withRefs(edits.refs ?? [], saved.refs ?? []),
    held: saved.held.concat(edits.held),
    outgoing: edits.outgoing,
    pending: edits.pending ?? saved.pending,
    switchTo: edits.switchTo ?? saved.switchTo,
    options: restoreHost ? withSessionChanges(saved.options ?? {}, { hostId: saved.attachmentHost }) :
      restoreAccount ? saved.options : edits.options ?? saved.options,
  });
}

/** Recover a failed first read or two records left by an interrupted upgrade. */
export function recoverDraft(saved: SessionDraft, edits: SessionDraft): SessionDraft {
  const owner = draftHost(saved) ?? draftHost(edits);
  if (!owner) return mergeEdits(saved, edits);
  let result = withSessionChanges(saved, { attachmentHost: owner });
  for (const edit of (edits.otherDrafts ?? []).concat(edits)) {
    const host = draftHost(edit) ?? owner;
    if (result.attachmentHost !== host) result = selectHostDraft(result, host);
    result = mergeEdits(result, edit);
  }
  return result;
}

export class ComposerDrafts {
  private readonly storage: DraftStorage;
  private readonly problem: (id: string, problem: DraftProblem) => void;
  private readonly delay: number;
  private readonly drafts: Map<string, SessionDraft> = new Map();
  // Sessions and shares can have keys without an account. Only a draft with interrupted
  // dictation needs separate text for each owner. Keep the same storage and pairing generation.
  private readonly voices = new Map<string, Map<string, string>>();
  private readonly voiceWrites = new Map<string, Promise<boolean>>();
  // Only editors that started a recording need a stamp. Changing back to the same
  // text must not make a suspended recording current again.
  private readonly recordedEdits = new Map<string, number>();
  private nextEdit: number = 0;
  private voiceOwner: string = '';
  private readonly unread: Set<string> = new Set();
  private readonly automaticHosts: Set<string> = new Set();
  private readonly dirty: Set<string> = new Set();
  private readonly deleting: Set<string> = new Set();
  private readonly moves: Map<string, Promise<boolean>> = new Map();
  private readonly recovered?: (id: string, draft: SessionDraft) => void;
  private readonly autoSaving?: (id: string, write: Promise<boolean>) => void;
  private readonly timers: Map<string, number> = new Map();
  private openId: string | null = null;

  constructor(storage: DraftStorage, problem: (id: string, problem: DraftProblem) => void, delay: number = 1000,
    recovered?: (id: string, draft: SessionDraft) => void,
    autoSaving?: (id: string, write: Promise<boolean>) => void) {
    this.storage = storage;
    this.problem = problem;
    this.delay = delay;
    this.recovered = recovered;
    this.autoSaving = autoSaving;
  }

  private read(id: string): SessionDraft | undefined {
    const encoded = this.storage.read(id);
    if (encoded === '') return undefined;
    let draft: SessionDraft;
    try {
      draft = decodeDraft(encoded);
    } catch {
      this.moveInvalid(id, encoded);
      return undefined;
    }
    const texts = (draft as StoredDraft).voiceTexts;
    if (texts !== undefined) {
      const owners = new Map<string, string>();
      for (const entry of texts) owners.set(entry.owner, entry.text);
      this.voices.set(id, owners);
      draft = withSessionChanges<StoredDraft>(draft, { text: owners.get(this.voiceOwner) ?? '', voiceTexts: undefined });
    }
    draft = withUnanswered(id, draft);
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
    return draft;
  }

  /** Keep the first original. New saves wait for the move, and explicit removal cancels it. */
  private moveInvalid(id: string, encoded: string): void {
    const key = id + '.unreadable';
    const copy = this.storage.read(key) === '' ? this.storage.write(key, encoded) : Promise.resolve();
    const move: Promise<boolean> = copy.then(async (): Promise<boolean> => {
      if (this.moves.get(id) !== move) return false;
      await this.storage.write(id, null);
      return this.moves.get(id) === move;
    }).catch((): boolean => false);
    this.moves.set(id, move);
    void move.then((ok: boolean): void => {
      if (this.moves.get(id) !== move) return;
      this.moves.delete(id);
      if (!ok) this.unread.add(id);
      this.problem(id, ok ? 'invalid' : 'draft');
    });
  }

  load(id: string): SessionDraft {
    const cached = this.drafts.get(id);
    if (cached !== undefined) return cached;
    if (this.removing(id)) return { text: '', held: [] };
    let draft: SessionDraft = { text: '', held: [] };
    try {
      draft = this.read(id) ?? draft;
    } catch {
      this.unread.add(id);
      this.problem(id, 'draft');
    }
    this.drafts.set(id, draft);
    return draft;
  }

  isUnread(id: string): boolean { return this.unread.has(id); }

  /** Rebind an open session before the next account can see the previous owner's dictation. */
  selectVoiceOwner(owner: string): string | null {
    if (owner === this.voiceOwner) return null;
    let open: string | null = null;
    this.voices.forEach((texts: Map<string, string>, id: string): void => {
      const draft = this.drafts.get(id);
      if (!draft) return;
      this.rememberText(texts, draft.text);
      this.drafts.set(id, withSessionChanges(draft, { text: texts.get(owner) ?? '' }));
      if (id === this.openId) open = id;
    });
    this.voiceOwner = owner;
    return open;
  }

  private rememberText(texts: Map<string, string>, text: string): void {
    if (!this.voiceOwner) return;
    if (text) texts.set(this.voiceOwner, text);
    else texts.delete(this.voiceOwner);
  }

  voiceRevision(id: string): number {
    const existing = this.recordedEdits.get(id);
    if (existing !== undefined) return existing;
    const revision = ++this.nextEdit;
    this.recordedEdits.set(id, revision);
    return revision;
  }

  private noteEdit(id: string, before: SessionDraft, next: SessionDraft): void {
    if (before.text !== next.text || before.pending !== next.pending) this.recordedEdits.delete(id);
  }

  /** Never look up an editor by the new account. New sessions and Bot messages already have owner keys. */
  async keepVoice(owner: string, id: string, before: string, text: string): Promise<boolean> {
    const draft = this.drafts.get(id);
    if (!draft || !owner || !id || this.removing(id) || this.unread.has(id) || this.moves.has(id) ||
      draft.pending !== undefined) return false;
    const bot = id.includes('/bot-chat/');
    if (bot && draft.firstOwner !== owner && !id.endsWith('/' + owner)) return false;
    const sub = id.includes('/sub-session/');
    if (sub && (!owner.startsWith(NEW_SESSION_DRAFT_PREFIX) || !id.endsWith('/' + owner.slice(NEW_SESSION_DRAFT_PREFIX.length)))) return false;
    const separate = !bot && !sub && owner !== id;
    const share = id.startsWith('new-session:') && draft.sharedFileIds !== undefined;
    if (separate && (this.voiceOwner !== owner || (!share && this.openId !== id))) return false;
    // Two matching interruptions can be delivered in the same account change. The
    // original write owns any failure notice, and must not be repeated.
    if (draft.text === text && this.voiceWrites.has(id)) return true;
    if (draft.text !== before) return false;
    const texts = this.voices.get(id) ?? new Map<string, string>();
    if (separate) this.voices.set(id, texts);
    const edited = withSessionChanges(draft, { text });
    this.drafts.set(id, edited);
    const writing = this.save(id, true);
    this.voiceWrites.set(id, writing);
    const saved = await writing;
    if (this.voiceWrites.get(id) === writing) this.voiceWrites.delete(id);
    if (saved) return true;
    // A delayed failure must not roll back newer edits or publish text into the new account.
    if (this.drafts.get(id) === edited) this.drafts.set(id, draft);
    if (separate && texts.get(owner) === text) texts.set(owner, before);
    return false;
  }

  /** Keep the old chat key for its owner. A second account can have its own draft on the same host. */
  firstDraftKey(id: string, owner: string): string {
    if (this.unread.has(id)) this.retryRead(id);
    const draft = this.load(id);
    if (draft.firstOwner === owner) return id;
    const scoped = `${id}/${owner}`;
    if (draft.firstOwner !== undefined) return scoped;
    // The original draft may have been sent while this account was away.
    if (this.unread.has(scoped)) this.retryRead(scoped);
    const other = this.load(scoped);
    if (this.isUnread(scoped) || draftHasContent(other) || other.pending !== undefined) return scoped;
    this.replace(id, withSessionChanges(draft, { firstOwner: owner }));
    if (draft.pending || draftHasContent(draft)) void this.save(id);
    return id;
  }

  needsDiscardConfirmation(id: string): boolean {
    if (this.unread.has(id) || this.moves.has(id)) return true;
    try {
      return this.storage.read(id + '.unreadable') !== '';
    } catch {
      return true;
    }
  }

  private removing(id: string): boolean {
    return this.deleting.has(id);
  }

  /** Retry only on a write or an explicit action, never on a render or an options refresh. */
  retryRead(id: string): boolean {
    if (this.removing(id)) return false;
    if (!this.drafts.has(id)) {
      this.load(id);
      return !this.unread.has(id);
    }
    if (!this.unread.has(id)) return true;
    const edits = this.load(id);
    let draft: SessionDraft;
    try {
      const saved = this.read(id);
      if (edits.firstOwner && saved?.firstOwner && edits.firstOwner !== saved.firstOwner) {
        this.problem(id, 'draft');
        return false;
      }
      if (!saved) draft = edits;
      else if (this.automaticHosts.has(id) && !draftHasContent(edits)) draft = saved;
      else draft = recoverDraft(saved, edits);
      if (edits.firstOwner && !draft.firstOwner) draft = withSessionChanges(draft, { firstOwner: edits.firstOwner });
    } catch {
      this.problem(id, 'draft');
      return false;
    }
    this.unread.delete(id);
    this.automaticHosts.delete(id);
    this.drafts.set(id, draft);
    this.recovered?.(id, draft);
    return true;
  }

  replace(id: string, draft: SessionDraft): void {
    if (this.removing(id)) return;
    this.noteEdit(id, this.load(id), draft);
    this.drafts.set(id, draft);
  }

  selectHost(id: string, hostId: string, userInitiated: boolean): boolean {
    const draft = this.load(id);
    const owner = draftHost(draft);
    if (this.unread.has(id)) {
      if (userInitiated) this.automaticHosts.delete(id);
      else if (!owner) this.automaticHosts.add(id);
    }
    if (!owner || owner === hostId || !draftHasContent(draft)) {
      if (draft.attachmentHost !== hostId) {
        this.replace(id, withSessionChanges(draft, { attachmentHost: hostId,
          options: owner && owner !== hostId ? undefined : draft.options }));
      }
      return false;
    }
    const bound = draft.attachmentHost ? draft : withSessionChanges(draft, { attachmentHost: owner });
    this.replace(id, selectHostDraft(bound, hostId));
    if (!this.unread.has(id)) void this.save(id);
    return true;
  }

  submittedVersion(id: string, hostId: string, text: string): number | undefined {
    const draft = this.load(id);
    const owner = draftHost(draft);
    if ((owner && owner !== hostId) || draft.text.trim() !== text) return undefined;
    const version = versions.get(draft) ?? ++nextVersion;
    versions.set(draft, version);
    return version;
  }

  /** Return true only when the visible text changed. */
  retireSubmission(id: string, hostId: string, version: number): boolean {
    const draft = this.load(id);
    if (versions.get(draft) === version && (!draftHost(draft) || draftHost(draft) === hostId)) {
      this.replace(id, withSessionChanges(draft, { text: '' }));
      return true;
    }
    const others = draft.otherDrafts ?? [];
    const sent = others.find((item: SessionDraft): boolean => draftHost(item) === hostId && versions.get(item) === version);
    if (sent) {
      const kept = others.filter((item: SessionDraft): boolean => item !== sent);
      const cleared = withSessionChanges(sent, { text: '' });
      if (draftHasContent(cleared)) kept.push(cleared);
      this.replace(id, withOtherDrafts(draft, kept));
    }
    return false;
  }

  restoreSubmittedFiles(id: string, hostId: string, files: AttachmentRecord[], options?: DraftOptions): void {
    const draft = this.load(id);
    if (draftHost(draft) === hostId) {
      this.replace(id, withSessionChanges(draft, { attachments: files.concat(draft.attachments ?? []) }));
      return;
    }
    const others = draft.otherDrafts ?? [];
    const target: SessionDraft = others.find((item: SessionDraft): boolean => draftHost(item) === hostId) ??
      { text: '', held: [], attachmentHost: hostId, options };
    const restored = withSessionChanges(target, { attachments: files.concat(target.attachments ?? []) });
    const kept = others.filter((item: SessionDraft): boolean => item !== target);
    this.replace(id, withOtherDrafts(draft, kept.concat(restored)));
  }

  /** Edit the original draft even after its page closes. Return true only for a visible text change. */
  keepDraftVoice(id: string, before: string, text: string, host?: string, caret: number = -1): boolean {
    const draft = this.drafts.get(id);
    if (!draft || this.removing(id) || this.moves.has(id)) return false;
    // New-session drafts share a key across computers. A host switch can park the original
    // underneath the new one, or leave no entry there if the editor was empty at the time.
    if (host && draftHost(draft) && draftHost(draft) !== host) {
      const others = draft.otherDrafts ?? [];
      const target: SessionDraft = others.find((item: SessionDraft): boolean => draftHost(item) === host) ??
        { text: '', held: [], attachmentHost: host };
      if (target.text !== before || target.pending) return false;
      const kept = others.filter((item: SessionDraft): boolean => item !== target);
      this.replace(id, withOtherDrafts(draft, kept.concat(withSessionChanges(target, { text }))));
      this.autoSave(id);
      return false;
    }
    if (draft.text !== before) return false;
    // A regular session can share a key across accounts. Scope interrupted text
    // before a foreground profile check has a chance to change its owner.
    if (this.voiceOwner && id !== this.voiceOwner && !id.includes('/bot-chat/') && !id.includes('/sub-session/') &&
      !draft.pending && !this.voices.has(id)) this.voices.set(id, new Map<string, string>());
    if (draft.pending) {
      const delivery = firstBotDelivery(id, draft);
      if (!delivery || !draft.pending.unsure) return false;
      const later = delivery.remainingText;
      // Never insert inside the sent prefix. A cleared or replaced prefix stays gone,
      // even when the new speech happens to match the original message.
      const prefix = before.slice(0, before.length - later.length);
      const at = caret < 0 ? before.length : Math.min(caret, before.length);
      const words = text.slice(at, at + text.length - before.length);
      const offset = Math.max(0, at - prefix.length);
      const followUp = later.slice(0, offset) + words + later.slice(offset);
      const pending = withSessionChanges(draft.pending, { firstFollowUp: prefix ? followUp : null });
      this.change(id, { text: prefix ? prefix.trimEnd() + '\n\n' + followUp : followUp, pending });
    } else {
      this.change(id, { text });
    }
    this.flush(id);
    return true;
  }

  /** The session whose draft the shared composer state now shows. */
  open(id: string): SessionDraft {
    this.openId = id;
    if (this.unread.has(id)) this.retryRead(id);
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
    if (this.removing(id)) return this.load(id);
    const previous = this.load(id);
    let next = withSessionChanges(previous, changes);
    if (changes.attachments !== undefined && changes.attachmentDigests === undefined) {
      next = withSessionChanges(next, {
        attachmentDigests: collectAttachmentDigests(changes.attachments, previous.attachmentDigests),
      });
    }
    if (next.pending && next.text.length === 0 && isFirstBotSend(id, next.pending)) {
      // The request still needs confirmation, but even an identical retyped message is a new draft.
      const pending = withSessionChanges(next.pending, { firstFollowUp: null });
      next = withSessionChanges(next, { pending });
    } else if (next.pending && boxIsEmpty(next)) {
      next = withSessionChanges(next, { pending: undefined });
    }
    this.noteEdit(id, previous, next);
    this.drafts.set(id, next);
    if (this.unread.has(id) && Object.keys(changes).every((key: string): boolean => key === 'options')) return next;
    this.automaticHosts.delete(id);
    // Emptied or sent: gone at once, so that it does not come back when the app is stopped now.
    if (draftHasContent(next)) this.schedule(id);
    else void this.save(id);
    return this.load(id);
  }

  /** The options to show again with a draft. Those of a message sent or emptied since are dropped. */
  restoreOptions(id: string, uploadHost?: string): DraftOptions | undefined {
    const draft = this.load(id);
    if (activeDraftHasContent(draft) || isFirstBotSend(id, draft.pending)) return draft.options;
    // A live upload has no attachment record yet when the editor reopens.
    if (uploadHost !== undefined && draft.attachmentHost === uploadHost && draft.options?.hostId === uploadHost) {
      return draft.options;
    }
    if (draft.options !== undefined) this.drafts.set(id, withSessionChanges(draft, { options: undefined }));
    return undefined;
  }

  private autoSave(id: string): void {
    const write = this.save(id);
    this.autoSaving?.(id, write);
  }

  flush(id: string): void {
    if (this.deleting.has(id)) void this.discard(id);
    else if (this.dirty.has(id) || this.timers.has(id) ||
      (this.unread.has(id) && draftHasContent(this.load(id)))) this.autoSave(id);
  }

  flushAll(): void {
    const pending = new Set(this.timers.keys());
    this.unread.forEach((id: string): void => { pending.add(id); });
    for (const id of this.dirty) pending.add(id);
    for (const id of this.deleting) pending.add(id);
    for (const id of pending) this.flush(id);
    this.storage.retryCleanup?.((prefix: string): void => this.problem(prefix, 'draft'));
  }

  private cancelTimer(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private clear(id: string): void {
    this.recordedEdits.delete(id);
    this.cancelTimer(id);
    this.voices.delete(id);
    this.dirty.delete(id);
    this.unread.delete(id);
    this.automaticHosts.delete(id);
    this.moves.delete(id);
    if (this.openId === id) this.openId = null;
    this.drafts.set(id, { text: '', held: [] });
  }

  /** Retire cached editors and delayed saves before the storage queue purges a removed server. */
  forgetCompany(scope: string, release: (id: string) => void, shareIds: string[] = []): void {
    if (!/^inst_[0-9a-f]{24}$/.test(scope)) return;
    this.drafts.forEach((draft: SessionDraft, id: string): void => {
      if (draftOnServer(id, scope, shareIds, draft.firstOwner) ||
        (id.startsWith('new-session:share-') && draftOwnerOnServer(draft.shareOwner, scope))) {
        release(id);
        this.clear(id);
        this.deleting.delete(id);
        return;
      }
      const texts = this.voices.get(id);
      if (!texts) return;
      for (const owner of texts.keys()) {
        if (draftOwnerOnServer(owner, scope)) texts.delete(owner);
      }
      if (draftOwnerOnServer(this.voiceOwner, scope)) {
        this.drafts.set(id, withSessionChanges(draft, { text: '' }));
      }
    });
  }

  /** The owner is gone or the user confirmed removal. Never restore the draft on this path. */
  async discard(id: string): Promise<void> {
    this.clear(id);
    this.deleting.add(id);
    try {
      await Promise.all([this.storage.write(id, null), this.storage.write(id + '.unreadable', null)]);
      this.deleting.delete(id);
    } catch {
      this.problem(id, 'draft');
    }
  }

  clearPrefix(prefix: string): void {
    for (const id of this.drafts.keys()) {
      if (id.startsWith(prefix)) {
        this.clear(id);
        this.deleting.delete(id);
      }
    }
  }

  async forgetPairing(prefix: string, forget: () => Promise<boolean>): Promise<boolean> {
    if (this.storage.forgetPairing) return this.storage.forgetPairing(prefix, forget);
    if (!await forget()) return false;
    await this.discardPrefix(prefix);
    return true;
  }

  /** Removes shareSends entries targeting a forgotten host across all share drafts, preserving other hosts. */
  async forgetHostShareSends(hostId: string, current?: () => boolean): Promise<void> {
    if (!hostId) return;
    const keys = new Set<string>();
    for (const key of this.drafts.keys()) {
      if (key.startsWith(SHARE_DRAFT_PREFIX) && !key.endsWith('.unreadable')) keys.add(key);
    }
    try {
      for (const key of this.storage.listPrefix?.(SHARE_DRAFT_PREFIX) ?? []) {
        if (key.startsWith(SHARE_DRAFT_PREFIX) && !key.endsWith('.unreadable')) keys.add(key);
      }
    } catch {
      // Storage listing failure must not abort host removal.
    }
    for (const key of keys) {
      if (current && !current()) return;
      if (this.removing(key) || this.moves.has(key)) continue;
      try {
        let draft: SessionDraft | undefined;
        const loaded = this.drafts.has(key);
        if (loaded) {
          if (this.unread.has(key) && !this.retryRead(key)) continue;
          draft = this.drafts.get(key);
        } else {
          const encoded = this.storage.read(key);
          if (!encoded) continue;
          draft = decodeDraft(encoded);
        }
        if (!draft || !draft.shareSends || draft.shareSends.length === 0) continue;
        const nextSends = pruneHostShareSends(draft.shareSends, hostId);
        if (nextSends.length === draft.shareSends.length) continue;
        const next = withSessionChanges(draft, { shareSends: nextSends.length > 0 ? nextSends : undefined });
        if (this.drafts.has(key)) {
          this.drafts.set(key, next);
          await this.save(key);
        } else {
          if (current && !current()) return;
          const keep = draftHasContent(next) || isFirstBotSend(key, next.pending);
          await this.storage.write(key, keep ? JSON.stringify(next) : null);
        }
      } catch {
        // Failure on one share draft must not stop others or fail host removal.
      }
    }
  }

  async discardPrefix(prefix: string): Promise<void> {
    this.clearPrefix(prefix);
    try {
      await this.storage.removePrefix(prefix);
    } catch {
      this.problem(prefix, 'draft');
    }
  }

  async save(id: string, interrupted: boolean = false): Promise<boolean> {
    // Closing the old editor can request another flush before keepVoice has rolled back.
    // Never take a second snapshot of its tentative text.
    const voice = this.voiceWrites.get(id);
    if (voice) {
      await voice;
      if (!this.dirty.has(id) && !this.timers.has(id)) return true;
    }
    this.cancelTimer(id);
    if (this.removing(id)) return false;
    this.dirty.add(id);
    try {
      if (!this.retryRead(id)) return false;
      const move = this.moves.get(id);
      if (move !== undefined && (!await move || this.removing(id))) return false;
      const draft = this.load(id);
      const texts = this.voices.get(id);
      let stored: StoredDraft = draft;
      if (texts) {
        this.rememberText(texts, draft.text);
        const voiceTexts: VoiceText[] = [];
        texts.forEach((text: string, owner: string): void => { voiceTexts.push({ owner, text }); });
        stored = withSessionChanges<StoredDraft>(draft, { text: '', voiceTexts });
      }
      const keep = draftHasContent(draft) || isFirstBotSend(id, draft.pending) || (texts?.size ?? 0) > 0;
      const encoded = keep ? JSON.stringify(stored) : null;
      if (interrupted) await this.storage.write(id, encoded, true);
      else await this.storage.write(id, encoded);
      if (this.drafts.get(id) === draft) this.dirty.delete(id);
      return true;
    } catch {
      this.problem(id, 'draft');
      return false;
    }
  }

  private schedule(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.set(id, setTimeout((): void => this.autoSave(id), this.delay));
  }
}
