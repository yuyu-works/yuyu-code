import type { PublishedArtifact, ShareAccess, SharingStatus } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { encodeHex, utf8Encode } from '../../../../../../yuyu_kit/src/main/ets/crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../../../../../../yuyu_kit/src/main/ets/crypto/Primitives';
import { actionLevel } from './SharePage';
import type { Destination, ShareAction } from './SharePage';

export interface ShareAttempt {
  action?: ShareAction;
  target?: Destination;
  account?: string;
  level: ShareAccess;
  version?: number;
  waiting: boolean;
  republish?: boolean;
  answered?: boolean;
  observedPending?: boolean;
  original?: CodeComparison;
}

// A reopened viewer needs to distinguish a replacement code from the same cached page.
// Keep only an in-memory, per-attempt comparison tag. Never retain the page or its code.
class CodeComparison {
  private key = currentCryptoPrimitives().randomBytes(32);
  private tag: Promise<string>;
  private seen = new WeakSet<PublishedArtifact>();

  constructor(page: PublishedArtifact) {
    this.seen.add(page);
    this.tag = this.digest(page.code ?? '');
  }

  private async digest(code: string): Promise<string> {
    try {
      return encodeHex(await currentCryptoPrimitives().hmacSha256(this.key, utf8Encode(code)));
    } catch {
      return '';
    }
  }

  async differs(page: PublishedArtifact): Promise<boolean> {
    if (!page.code) return false;
    const tag = await this.digest(page.code);
    const original = await this.tag;
    if (!tag || !original) return false;
    if (tag !== original) return true;
    this.seen.add(page);
    return false;
  }

  matches(page: PublishedArtifact): boolean {
    return this.seen.has(page);
  }

  changedSince(previous: PublishedArtifact | undefined, page: PublishedArtifact): boolean {
    if (!previous || !this.seen.has(previous) || !page.code) return false;
    if (previous.code !== page.code) return true;
    this.seen.add(page);
    return false;
  }
}

type Listener = (refresh: boolean) => void;
const books = new WeakMap<Object, Map<string, ShareActivity>>();

// The host serializes first publishes by artifact, even across destinations. A change to an
// existing page belongs to its publisher. Retain neither the page nor its code after dismissal.
export class ShareActivity {
  private book: Map<string, ShareActivity>;
  private key: string;
  private listeners: Set<Listener> = new Set();
  private changes: Map<string, ShareAttempt> = new Map();
  private confirmed: Map<string, CodeComparison | null> = new Map();
  publish?: ShareAttempt;
  revision: number = 0;

  private constructor(book: Map<string, ShareActivity>, key: string) {
    this.book = book;
    this.key = key;
  }

  static follow(store: Object, pairing: string, id: string, listener: Listener): ShareActivity {
    const book = books.get(store) ?? new Map<string, ShareActivity>();
    books.set(store, book);
    const key = JSON.stringify([pairing, id]);
    const activity = book.get(key) ?? new ShareActivity(book, key);
    book.set(key, activity);
    activity.listeners.add(listener);
    return activity;
  }

  leave(listener: Listener): void {
    this.listeners.delete(listener);
    this.discardIfIdle();
  }

  private discardIfIdle(): void {
    if (!this.listeners.size && !this.publish && !this.changes.size && !this.confirmed.size) this.book.delete(this.key);
  }

  private notify(source: Listener, refresh: boolean): void {
    this.revision++;
    this.listeners.forEach(listener => {
      if (listener !== source) listener(refresh);
    });
    this.discardIfIdle();
  }

  begin(action: ShareAction, target: Destination | undefined, account: string | undefined,
    access: ShareAccess, version: number, page: PublishedArtifact | undefined, republish: boolean,
    source: Listener): ShareAttempt | undefined {
    if (action !== 'publish' && (target !== 'kettu' || action === 'update')) return undefined;
    const next = actionLevel(action);
    const level = next && (next === 'public' || access === 'private') ? next : access;
    const attempt: ShareAttempt = { action, target, account, level, version, republish, waiting: true };
    if (action === 'newCode' && page?.code) attempt.original = new CodeComparison(page);
    if (action === 'publish') this.publish = attempt;
    else this.changes.set(account ?? '', attempt);
    this.notify(source, false);
    return attempt;
  }

  // A late answer must not release a later attempt or replay an old snapshot in another viewer.
  finish(attempt: ShareAttempt, resolved: boolean, source: Listener, refresh: boolean): void {
    if (attempt.action === 'publish') {
      if (this.publish !== attempt) return;
      if (resolved) this.publish = undefined;
    } else {
      const key = attempt.account ?? '';
      if (this.changes.get(key) !== attempt) return;
      if (resolved) this.changes.delete(key);
    }
    attempt.waiting = false;
    this.notify(source, refresh);
  }

  change(status: SharingStatus, page?: PublishedArtifact): ShareAttempt | undefined {
    if (page && page.target !== 'kettu') return undefined;
    const account = page?.otherAccount ? page.accountEmail : status.kettu.accountEmail;
    return this.changes.get(account ?? '') ?? (!account ? this.changes.values().next().value : undefined);
  }

  // Only pages changed here need protection against a delayed offline snapshot. A normal
  // cached page remains usable, as does a cache that carries the last confirmed code.
  staleCode(status: SharingStatus, page: PublishedArtifact): boolean {
    if (page.target !== 'kettu' || !page.code || (!page.otherAccount && !status.kettu.unreached)) return false;
    const account = (page.otherAccount ? page.accountEmail : status.kettu.accountEmail) ?? '';
    const confirmed = this.confirmed.get(account);
    return confirmed !== undefined && !confirmed?.matches(page);
  }

  async checkCode(status: SharingStatus, page: PublishedArtifact): Promise<ShareAttempt | undefined> {
    if (page.target !== 'kettu' || !page.code || page.unconfirmed) return undefined;
    const account = (page.otherAccount ? page.accountEmail : status.kettu.accountEmail) ?? '';
    if (page.otherAccount || status.kettu.unreached) {
      await this.confirmed.get(account)?.differs(page);
      return undefined;
    }
    const change = this.changes.get(account);
    return change?.original && await change.original.differs(page) ? change : undefined;
  }

  private observePublish(id: string, status: SharingStatus, page: PublishedArtifact | undefined,
    checked: boolean, source: Listener): void {
    const publish = this.publish;
    if (!publish) return;
    const cloud = publish.target === 'cloudflare';
    const account = cloud ? status.cloudflare?.accountId : status.kettu.accountEmail;
    if (account !== publish.account || (!cloud && status.kettu.unreached)) return;
    if (page) {
      if (page.otherAccount || page.target !== publish.target) return;
      // The host may have updated the page before the phone reconnected. Only a fresh read
      // of a confirmed page can resolve a lost publish without seeing its original version.
      const advanced = checked && !publish.waiting && !page.unconfirmed &&
        publish.version !== undefined && page.version > publish.version;
      if ((page.version === publish.version || advanced) && (page.access === publish.level || publish.answered)) {
        this.finish(publish, true, source, true);
      }
      return;
    }
    // A disconnected phone can stop waiting while the host still hides the first publish.
    // Only a host answer or a newly observed pending receipt orders a subsequent lookup.
    const sent = status.unanswered?.find(item => item.id === id);
    if (sent) {
      if (cloud || sent.otherAccount || (sent.access !== undefined && sent.access !== publish.level)) return;
      if (!sent.unmatched) {
        publish.observedPending = true;
        return;
      }
      if (publish.observedPending || (!checked && publish.waiting && !publish.republish) || (checked && publish.answered)) {
        this.finish(publish, true, source, true);
      }
    } else if (checked && (publish.answered || publish.observedPending)) {
      this.finish(publish, true, source, true);
    }
  }

  observe(id: string, status: SharingStatus, prior: SharingStatus | undefined,
    checked: boolean, source: Listener, replacement?: ShareAttempt): void {
    const page = status.published.find(item => item.id === id);
    this.observePublish(id, status, page, checked, source);
    const account = page?.otherAccount ? page.accountEmail : status.kettu.accountEmail;
    const change = this.changes.get(account ?? '');
    if (page?.target === 'kettu' && page.unconfirmed) {
      if (!change) {
        this.changes.set(account ?? '', { account, level: page.unconfirmed, waiting: false, observedPending: true });
        this.notify(source, false);
      } else if (!page.otherAccount && !status.kettu.unreached) {
        change.observedPending = true;
      }
      return;
    }
    if (status.kettu.unreached || page?.otherAccount || (page && page.target !== 'kettu')) return;
    if (!change) {
      if (checked && this.confirmed.has(account ?? '')) {
        this.confirmed.set(account ?? '', page?.code ? new CodeComparison(page) : null);
      }
      return;
    }
    const previous = prior?.published.find(item => item.id === id);
    const changed = page && (page.takenDown || page.access === actionLevel(change.action) ||
      (page.access === 'code' && (replacement === change || change.original?.changedSince(previous, page))));
    const removed = !page && change.action === 'unpublish' && (checked || change.answered ||
      (previous?.target === 'kettu' && !previous.otherAccount && prior?.kettu.accountEmail === account));
    // A read may have skipped a page still queued for mutation. An unchanged page only
    // settles after the host has answered the write or cleared its own pending marker.
    if (changed || removed || change.observedPending || (checked && change.answered)) {
      if (change.action) this.confirmed.set(account ?? '', page?.code ? new CodeComparison(page) : null);
      this.finish(change, true, source, true);
    }
  }
}
