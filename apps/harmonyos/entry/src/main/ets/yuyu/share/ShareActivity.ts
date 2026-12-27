import type { PublishedArtifact, ShareAccess, SharingStatus } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { actionLevel } from './SharePage';
import type { Destination, ShareAction } from './SharePage';

export interface ShareAttempt {
  action?: ShareAction;
  target?: Destination;
  account?: string;
  level: ShareAccess;
  waiting: boolean;
  republish?: boolean;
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
    if (!this.listeners.size && !this.publish && !this.changes.size) this.book.delete(this.key);
  }

  private notify(source: Listener, refresh: boolean): void {
    this.revision++;
    this.listeners.forEach(listener => {
      if (listener !== source) listener(refresh);
    });
    this.discardIfIdle();
  }

  begin(action: ShareAction, target: Destination | undefined, account: string | undefined,
    access: ShareAccess, republish: boolean, source: Listener): ShareAttempt | undefined {
    if (action !== 'publish' && (target !== 'kettu' || action === 'update')) return undefined;
    const next = actionLevel(action);
    const level = next && (next === 'public' || access === 'private') ? next : access;
    const attempt: ShareAttempt = { action, target, account, level, republish, waiting: true };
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

  observe(id: string, status: SharingStatus, prior: SharingStatus | undefined,
    checked: boolean, source: Listener): void {
    const page = status.published.find(item => item.id === id);
    const sent = status.unanswered?.find(item => item.id === id);
    const publish = this.publish;
    if (publish) {
      const cloud = publish.target === 'cloudflare';
      const sameOwner = publish.account === (cloud ? status.cloudflare?.accountId : status.kettu.accountEmail);
      // While the send is running even a fresh list may hide it. After a lost reply, require
      // a subsequent read of the original account, or an explicit outcome for this artifact.
      const unmatched = sent?.unmatched && (!publish.republish || !publish.waiting);
      if (page || (sameOwner && (cloud || !status.kettu.unreached) &&
        (unmatched || (!sent && checked && !publish.waiting)))) {
        this.finish(publish, true, source, true);
      }
    }
    const account = page?.otherAccount ? page.accountEmail : status.kettu.accountEmail;
    const change = this.changes.get(account ?? '');
    if (page?.target === 'kettu' && page.unconfirmed && !change) {
      this.changes.set(account ?? '', { account, level: page.unconfirmed, waiting: false });
      this.notify(source, false);
    }
    if (!change || status.kettu.unreached || page?.otherAccount || page?.unconfirmed ||
      (page && page.target !== 'kettu')) return;
    const previous = prior?.published.find(item => item.id === id);
    const changed = previous?.target === 'kettu' && !previous.otherAccount && prior?.kettu.accountEmail === account &&
      (previous.access !== page?.access || previous.code !== page?.code || previous.unconfirmed || page?.takenDown);
    if (changed || (checked && (!change.waiting || !page))) this.finish(change, true, source, true);
  }
}
