// What was shared to a Bot (#408), from the moment the user hands it over until its computer has it.
// Each share is on disk before anything is sent. A send has no identity the computer could know it
// by, so one that may have arrived is sent again only when the user asks.

import type { AccountViewState } from '../protocol/AccountClient';
import { shareUploadRecords } from './BotShareUploadRecords';
import type { BotShareUploadRecords } from './BotShareUploadRecords';
import type { SharedItemKind } from './SystemShareModels';
import type { HostMessage } from '../yuyu/HostMessage';

export const BOT_SHARE_QUEUE_MAX: number = 20;

export type QueuedBotShareStatus = 'waiting_host' | 'sending' | 'failed';
type RecipientChange = 'pairing' | 'account' | 'legacy';
export type ShareRecipient = 'same' | 'loading' | RecipientChange;

/**
 * An upload can be uncertain before the message itself leaves. `refused` was answered
 * with an error, `file_missing` lost a file on this device, `not_saved` could not be written down.
 */
export type ShareFailureKind = 'uncertain' | 'attachment_uncertain' | 'refused' | 'file_missing' | 'not_saved' |
  'cancel_failed';

export interface ShareFailure {
  kind: ShareFailureKind;
  /** A failed removal can still have a durable stop. Only used for display. */
  stopSaved?: boolean;
  /** The computer's answer, when it gave one, and the message it names for that. */
  code?: string;
  reason?: string;
  message?: string;
  words?: HostMessage;
}

export interface QueuedBotShare {
  id: string;
  hostId: string;
  botId: string;
  botName: string;
  promptText: string;
  previewTitle: string;
  fileUris: string[];
  fileNames: string[];
  fileKinds: SharedItemKind[];
  uploads?: BotShareUploadRecords;
  createdAt: number;
  status: QueuedBotShareStatus;
  failure?: ShareFailure;
  /** The account signed in when it was shared; undefined without one. */
  accountId?: string;
  /** Includes the server, computer and local pairing identity. */
  pairingKey?: string;
  hostAccountId?: string;
  scope?: string;
  /** Once stopped for a different recipient, only a new share may send the content. */
  recipientChange?: RecipientChange;
}

/** What went wrong in an attempt; `code` only when the computer answered. */
export interface ShareAttemptError {
  code?: string;
  reason?: string;
  message?: string;
  words?: HostMessage;
  fileMissing?: boolean;
  mayHaveArrived?: boolean;
}

/** `known` is false while the sign-in is still being read, which is not the same as signed out. */
export interface ShareAccount {
  known: boolean;
  id: string;
}

/** Reads the sign-in for the queue. A vault that could not be read says nothing about it. */
export function shareAccountOf(state: AccountViewState): ShareAccount {
  const id = state.status === 'signedIn' ? (state.reading?.account.id ?? '') : '';
  const signedOut = state.status === 'signedOut' && state.error !== 'storage';
  return { known: signedOut || id.length > 0, id };
}

/** A replacement page stops new writes and waits for the ones already accepted. */
export interface BotShareWriter {
  current: boolean;
  writeTail?: Promise<void>;
  stopSaved?: (id: string) => boolean;
}

export interface BotShareQueueIo {
  writer?: () => BotShareWriter;
  /** Resolves once the list is on disk, and rejects when it is not. */
  save: (items: ReadonlyArray<QueuedBotShare>) => Promise<void>;
  changed: (items: QueuedBotShare[]) => void;
  discardFiles: (uris: ReadonlyArray<string>) => void;
  online: (hostId: string) => boolean;
  canProcess?: () => boolean;
  account: () => ShareAccount;
  scope?: () => string;
  recipient?: (item: QueuedBotShare) => ShareRecipient;
  /** True only when the computer's own list was read and has no such Bot. */
  botGone: (hostId: string, botId: string) => boolean;
  /** Uploads the files and sends the message, calling `onDispatch` right before the message. */
  deliver: (item: QueuedBotShare, onDispatch: () => void, current: () => boolean) => Promise<void>;
  describe: (error: Error) => ShareAttemptError;
  delivered: (item: QueuedBotShare) => void;
  /** The share stopped and waits for the user. */
  stopped: (item: QueuedBotShare) => void;
  /** Shares removed because their Bot is no longer there. */
  dropped: (items: QueuedBotShare[]) => void;
}

/** Answers that mean the computer did not take the message. */
const SEND_REFUSALS: Set<string> = new Set([
  'invalid_params', 'unknown_method', 'method_not_found', 'unsupported', 'not_found', 'busy',
  'restricted', 'forbidden', 'permission_denied', 'conflict',
]);

export function isShareRefusal(code: string): boolean {
  return SEND_REFUSALS.has(code);
}

function withStatus(
  item: QueuedBotShare,
  status: QueuedBotShareStatus,
  failure?: ShareFailure,
): QueuedBotShare {
  const next: QueuedBotShare = {
    id: item.id,
    hostId: item.hostId,
    botId: item.botId,
    botName: item.botName,
    promptText: item.promptText,
    previewTitle: item.previewTitle,
    fileUris: item.fileUris,
    fileNames: item.fileNames,
    fileKinds: item.fileKinds,
    createdAt: item.createdAt,
    status,
  };
  if (failure !== undefined) next.failure = failure;
  if (item.uploads !== undefined) next.uploads = item.uploads;
  if (item.accountId !== undefined) next.accountId = item.accountId;
  if (item.pairingKey !== undefined) next.pairingKey = item.pairingKey;
  if (item.hostAccountId !== undefined) next.hostAccountId = item.hostAccountId;
  if (item.scope !== undefined) next.scope = item.scope;
  if (item.recipientChange !== undefined) next.recipientChange = item.recipientChange;
  return next;
}

/** Where a failed attempt leaves a share: waiting again only when nothing can have been sent. */
export function shareAfterFailure(
  item: QueuedBotShare,
  error: ShareAttemptError,
  dispatched: boolean,
): QueuedBotShare {
  if (error.fileMissing === true) return withStatus(item, 'failed', { kind: 'file_missing' });
  if (!dispatched && error.mayHaveArrived === true) {
    return withStatus(item, 'failed', { kind: 'attachment_uncertain' });
  }
  if (error.code !== undefined && (!dispatched || isShareRefusal(error.code))) {
    const refused: ShareFailure = { kind: 'refused', code: error.code };
    if (error.reason !== undefined) refused.reason = error.reason;
    if (error.message !== undefined) refused.message = error.message;
    if (error.words !== undefined) refused.words = error.words;
    return withStatus(item, 'failed', refused);
  }
  return dispatched
    ? withStatus(item, 'failed', { kind: 'uncertain' })
    : withStatus(item, 'waiting_host');
}

export class BotShareQueue {
  private items: QueuedBotShare[] = [];
  private readonly io: BotShareQueueIo;
  private readonly running: Set<string> = new Set();
  private readonly adding: Set<string> = new Set();
  private readonly cancelling: Set<QueuedBotShare> = new Set();
  private readonly localWriter: BotShareWriter = { current: true };
  private readonly again: Set<string> = new Set();
  private readonly lastAccounts: Map<string, string> = new Map();

  constructor(io: BotShareQueueIo) {
    this.io = io;
  }

  /** Takes over what an earlier run left. One it was still sending may have arrived. */
  load(saved: ReadonlyArray<QueuedBotShare>): void {
    const interrupted = saved.some((item: QueuedBotShare): boolean => item.status === 'sending');
    this.set(saved.map((item: QueuedBotShare): QueuedBotShare =>
      item.status === 'sending' ? withStatus(item, 'failed', { kind: 'uncertain' }) : item));
    if (interrupted) void this.trySave();
  }

  /** Stores a share for the next `flush`: false when the queue is full, rejects when not written. */
  async add(item: QueuedBotShare): Promise<boolean> {
    if (this.items.filter(other => this.visible(other)).length >= BOT_SHARE_QUEUE_MAX) return false;
    this.adding.add(item.id);
    this.set(this.items.concat([item]));
    try {
      await this.save();
    } catch (error) {
      this.remove([item]);
      throw error as Error;
    } finally {
      this.adding.delete(item.id);
    }
    return true;
  }

  /** Removes a share the user no longer wants; one being sent is out of reach. */
  async cancel(id: string): Promise<boolean> {
    const item = this.find(id);
    if (item === undefined || !this.visible(item) || item.status === 'sending' ||
      this.cancelling.has(item) || this.adding.has(id)) return false;
    this.cancelling.add(item);
    try {
      await this.save(item);
      return true;
    } catch {
      return false;
    } finally {
      this.cancelling.delete(item);
    }
  }

  /** Sends a stopped share again, because the user asked for it. */
  async retry(id: string): Promise<void> {
    const item = this.find(id);
    if (item === undefined || item.status !== 'failed' || !this.canDeliver(item) || this.cancelling.has(item) ||
      this.io.canProcess?.() === false) return;
    this.replace(withStatus(item, 'waiting_host'));
    await this.trySave();
    await this.flush(item.hostId);
  }

  /** A reconnect or foreground return can be the only write opportunity after a failed removal. */
  savePendingStops(hostId?: string): Promise<void> | undefined {
    const writer = this.io.writer?.();
    if (!writer?.current) return undefined;
    const pending = this.items.some(item => item.failure?.kind === 'cancel_failed' &&
      (hostId === undefined || item.hostId === hostId) && writer.stopSaved?.(item.id) === false &&
      this.belongsTo(item, this.io.account()));
    if (!pending || this.io.canProcess?.() === false) return undefined;
    // An active write already includes the stop or is removing the share. Join it instead
    // of queuing retries, and let save publish only the evidence the writer actually kept.
    return writer.writeTail ?? this.trySave();
  }

  /** Sends what waits for a computer, one share at a time. */
  async flush(hostId: string): Promise<void> {
    this.checkRecipients();
    if (this.running.has(hostId)) {
      this.again.add(hostId);
      return;
    }
    this.running.add(hostId);
    try {
      do {
        this.again.delete(hostId);
        let next = this.nextFor(hostId);
        while (next !== undefined && this.io.canProcess?.() !== false && this.io.online(hostId) && await this.send(next)) {
          next = this.nextFor(hostId);
        }
      } while (this.again.has(hostId));
    } finally {
      this.running.delete(hostId);
      this.checkRecipients();
    }
  }

  /** Drops what another account shared. Nothing is dropped while the sign-in is being read. */
  accountChanged(): void {
    const account = this.io.account();
    if (!account.known) return;
    // The phone can sign out before the paired computers finish loading.
    const scope = this.io.scope?.() ?? '';
    const previous = this.lastAccounts.get(scope);
    const signedOut = !!previous && previous !== account.id;
    this.lastAccounts.set(scope, account.id);
    this.discard(this.items.filter((item: QueuedBotShare): boolean =>
      this.onServer(item) && (item.accountId === undefined ? signedOut : item.accountId !== account.id)));
    this.checkRecipients();
  }

  /** Restore and sign-in can finish in either order. Never adopt a replacement as the destination. */
  checkRecipients(): void {
    if (!this.items.length) return;
    const account = this.io.account();
    if (!account.known) return;
    let changed = false;
    const checked = this.items.map((item: QueuedBotShare): QueuedBotShare => {
      if (!this.belongsTo(item, account) || this.cancelling.has(item)) return item;
      const recipient = this.io.recipient?.(item) ?? 'same';
      if (recipient === 'loading') return item;
      if (account.id && item.accountId === undefined) {
        item.accountId = account.id;
        changed = true;
      }
      if (recipient === 'same' || item.recipientChange || item.status === 'sending') return item;
      const failed = withStatus(item, 'failed', item.failure);
      failed.recipientChange = recipient;
      failed.scope = this.io.scope?.();
      changed = true;
      return failed;
    });
    if (changed) {
      this.set(checked);
      void this.trySave();
    }
  }

  removeHost(hostId: string): void {
    this.discard(this.items.filter((item: QueuedBotShare): boolean => item.hostId === hostId && this.onServer(item)));
  }

  /** The storage writer has already committed this removal and checked the other owners of each file. */
  forgetScope(scope: string): void {
    this.lastAccounts.delete(scope);
    this.set(this.items.filter((item: QueuedBotShare): boolean => item.scope !== scope));
  }

  removeBot(hostId: string, botId: string): void {
    this.discard(this.items.filter((item: QueuedBotShare): boolean =>
      item.hostId === hostId && item.botId === botId && this.canDeliver(item)));
  }

  private nextFor(hostId: string): QueuedBotShare | undefined {
    const next = this.items.find((item: QueuedBotShare): boolean =>
      item.hostId === hostId && item.status === 'waiting_host' && !this.cancelling.has(item) && this.canDeliver(item));
    return next && !this.adding.has(next.id) ? next : undefined;
  }

  private onServer(item: QueuedBotShare): boolean {
    return item.scope === undefined || item.scope === this.io.scope?.();
  }

  private belongsTo(item: QueuedBotShare, account: ShareAccount): boolean {
    if (!account.known || !this.onServer(item)) return false;
    if (item.accountId !== undefined) return item.accountId === account.id;
    return !item.hostAccountId || !account.id || item.hostAccountId === account.id;
  }

  visible(item: QueuedBotShare): boolean {
    return this.belongsTo(item, this.io.account()) && this.io.recipient?.(item) !== 'loading';
  }

  private canDeliver(item: QueuedBotShare): boolean {
    return !item.recipientChange && this.belongsTo(item, this.io.account()) &&
      (this.io.recipient?.(item) ?? 'same') === 'same';
  }

  /** Keep the sending marker while saving a receipt through the queue's serial writer. */
  async saveUploads(item: QueuedBotShare, uploads: BotShareUploadRecords): Promise<void> {
    if (this.find(item.id) !== item || item.status !== 'sending' || !this.canDeliver(item)) return;
    item.uploads = uploads;
    await this.trySave();
  }

  /** True when the next share may follow, false when the computer is out of reach. */
  private async send(item: QueuedBotShare): Promise<boolean> {
    if (this.io.botGone(item.hostId, item.botId)) {
      const orphans = this.items.filter((other: QueuedBotShare): boolean =>
        other.hostId === item.hostId && other.botId === item.botId && !this.cancelling.has(other) && this.canDeliver(other));
      this.discard(orphans);
      this.io.dropped(orphans);
      return true;
    }
    const sending = withStatus(item, 'sending');
    this.replace(sending);
    const current = (): boolean => this.find(item.id) === sending;
    try {
      await this.save();
    } catch {
      if (current()) this.stop(withStatus(item, 'failed', { kind: 'not_saved' }));
      return true;
    }
    if (!current()) return true;
    if (this.io.canProcess?.() === false || !this.canDeliver(item)) {
      this.replace(item);
      await this.trySave();
      return false;
    }
    let dispatched = false;
    try {
      await this.io.deliver(sending, (): void => {
        // Its account, computer or Bot can go while the files upload.
        if (!current() || !this.canDeliver(item)) throw new Error('This share was removed.');
        if (this.io.canProcess?.() === false) throw new Error('offline');
        dispatched = true;
      }, (): boolean => current() && this.canDeliver(item));
    } catch (error) {
      if (!current()) return true;
      const next = shareAfterFailure(sending, this.io.describe(error as Error), dispatched);
      if (next.status === 'failed') this.stop(next);
      else this.replace(next);
      await this.trySave();
      return next.status === 'failed';
    }
    if (!current()) return true;
    this.remove([item]);
    await this.trySave();
    this.io.discardFiles(item.fileUris);
    if (this.canDeliver(item) && this.io.canProcess?.() !== false) this.io.delivered(item);
    return true;
  }

  private stop(item: QueuedBotShare): void {
    this.replace(item);
    if (this.canDeliver(item) && this.io.canProcess?.() !== false) this.io.stopped(item);
  }

  private find(id: string): QueuedBotShare | undefined {
    return this.items.find((item: QueuedBotShare): boolean => item.id === id);
  }

  private replace(item: QueuedBotShare): void {
    this.set(this.items.map((other: QueuedBotShare): QueuedBotShare => other.id === item.id ? item : other));
  }

  private remove(gone: ReadonlyArray<QueuedBotShare>): void {
    const ids = new Set<string>(gone.map((item: QueuedBotShare): string => item.id));
    this.set(this.items.filter((item: QueuedBotShare): boolean => !ids.has(item.id)));
  }

  private discard(gone: ReadonlyArray<QueuedBotShare>): void {
    if (gone.length === 0) return;
    this.remove(gone);
    void this.trySave();
    for (let i = 0; i < gone.length; i++) this.io.discardFiles(gone[i].fileUris);
  }

  private set(items: QueuedBotShare[]): void {
    this.items = items;
    this.publish();
  }

  private publish(stopsOnly: boolean = false): void {
    const saved = this.io.writer?.().stopSaved;
    if (!saved || !this.items.some(item => item.failure?.kind === 'cancel_failed')) {
      if (!stopsOnly) this.io.changed(this.items);
      return;
    }
    // Keep the objects guarded by cancelling intact, and never persist a UI hint as evidence.
    this.io.changed(this.items.map(item => item.failure?.kind === 'cancel_failed' && saved(item.id)
      ? withStatus(item, 'failed', { kind: 'cancel_failed', stopSaved: true }) : item));
  }

  /** Exclude later additions and removals confirmed by an earlier write. */
  private save(removing?: QueuedBotShare): Promise<void> {
    const writer = this.io.writer?.() ?? this.localWriter;
    if (!writer.current) return Promise.reject(new Error('Share queue was replaced.'));
    const ids = new Set<string>(this.items.map((item: QueuedBotShare): string => item.id));
    const written = (writer.writeTail ?? Promise.resolve()).then(async (): Promise<void> => {
      const next = this.items.filter(item => item !== removing && ids.has(item.id));
      try {
        await this.io.save(next);
      } catch (error) {
        // Record the stop in this same write slot, before another page can resume delivery.
        // A failed pre-send save or an unsaved stop can leave a waiting share on disk.
        // Keep the same item on repeat removal so cancelling still guards it during the write.
        const retryingRemoval = removing?.failure?.kind === 'cancel_failed';
        if (removing && this.find(removing.id) === removing &&
          (removing.status === 'waiting_host' || removing.failure?.kind === 'not_saved' || retryingRemoval)) {
          if (!retryingRemoval) this.replace(withStatus(removing, 'failed', { kind: 'cancel_failed' }));
          await this.io.save(this.items.filter(item => ids.has(item.id)));
        }
        throw error as Error;
      } finally {
        this.publish(true);
      }
      if (removing && this.find(removing.id) === removing) {
        this.remove([removing]);
        this.io.discardFiles(removing.fileUris);
      }
    });
    const tail = written.catch((): void => {});
    writer.writeTail = tail;
    void tail.then((): void => {
      if (writer.writeTail === tail) writer.writeTail = undefined;
    });
    return written;
  }

  /** A record that could not be updated still says `sending` or waiting, which `load` handles. */
  private async trySave(): Promise<void> {
    try {
      await this.save();
    } catch {
      // The list in memory stays the truth for this run.
    }
  }
}

function strings(value: Object | undefined): string[] {
  return Array.isArray(value)
    ? (value as Object[]).filter((entry: Object): boolean => typeof entry === 'string') as string[]
    : [];
}

function storedStatus(value: string | undefined): QueuedBotShareStatus {
  return value === 'failed' || value === 'sending' ? value : 'waiting_host';
}

/** Reads the stored list; undefined when it is damaged, which is not the same as empty. */
export function parseStoredBotShares(raw: string): QueuedBotShare[] | undefined {
  if (raw.length === 0) return [];
  let parsed: QueuedBotShare[];
  try {
    parsed = JSON.parse(raw) as QueuedBotShare[];
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const items: QueuedBotShare[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (item === null || typeof item !== 'object' || typeof item.id !== 'string' ||
      typeof item.hostId !== 'string' || typeof item.botId !== 'string') {
      return undefined;
    }
    const read: QueuedBotShare = {
      id: item.id,
      hostId: item.hostId,
      botId: item.botId,
      botName: typeof item.botName === 'string' ? item.botName : '',
      promptText: typeof item.promptText === 'string' ? item.promptText : '',
      previewTitle: typeof item.previewTitle === 'string' ? item.previewTitle : '',
      fileUris: strings(item.fileUris),
      fileNames: strings(item.fileNames),
      fileKinds: strings(item.fileKinds) as SharedItemKind[],
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : 0,
      status: storedStatus(item.status),
    };
    if (item.failure !== undefined && item.failure !== null) read.failure = item.failure;
    if (typeof item.accountId === 'string') read.accountId = item.accountId;
    if (typeof item.pairingKey === 'string') read.pairingKey = item.pairingKey;
    if (typeof item.hostAccountId === 'string') read.hostAccountId = item.hostAccountId;
    if (typeof item.scope === 'string') read.scope = item.scope;
    else if (read.pairingKey) {
      // Earlier queues stored the server only in LiveHost.pairingKey.
      try {
        const parts = JSON.parse(read.pairingKey) as string[];
        if (Array.isArray(parts) && typeof parts[0] === 'string') read.scope = parts[0];
      } catch {
        // A missing identity cannot be used to send.
      }
    }
    if (read.scope === undefined && item.id.startsWith('[')) {
      // A handoff receipt can name the server even when there is no longer a pairing.
      try {
        const claim = JSON.parse(item.id) as string[];
        if (Array.isArray(claim) && claim.length === 3 && claim.every(part => typeof part === 'string') &&
          /^inst_[0-9a-f]{24}$/.test(claim[0]) && /^share-[a-z0-9-]+$/i.test(claim[2])) read.scope = claim[0];
      } catch {
        // Older entries can also have opaque ids.
      }
    }
    if (item.recipientChange === 'pairing' || item.recipientChange === 'account' || item.recipientChange === 'legacy') {
      read.recipientChange = item.recipientChange;
      read.status = 'failed';
    }
    if (item.uploads) read.uploads = shareUploadRecords(read, item.uploads);
    items.push(read);
  }
  return items;
}

/** Staged files no stored share needs. A list that could not be read keeps them all. */
export function orphanStagedShareFiles(
  names: ReadonlyArray<string>,
  stored: ReadonlyArray<QueuedBotShare> | undefined,
): string[] {
  if (stored === undefined) return [];
  const needed = new Set<string>();
  for (let i = 0; i < stored.length; i++) {
    for (let j = 0; j < stored[i].fileUris.length; j++) {
      const uri = stored[i].fileUris[j];
      const name = uri.slice(uri.lastIndexOf('/') + 1);
      needed.add(name);
      try {
        needed.add(decodeURIComponent(name));
      } catch {
        // Not an encoded name.
      }
    }
  }
  return names.filter((name: string): boolean => !needed.has(name));
}
