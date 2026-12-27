import type { GitHubReference, GitHubRepoSlug } from '../../../../../yuyu_kit/src/main/ets/index';
import { parseGitHubChange, readGitHubAvatar, readGitHubReference, watchGitHubReferences } from './GitFilesProtocol';
import type { GitHubDetail, GitHubRequest } from './GitFilesProtocol';
import { HostCallError } from './HostSessions';

type Listener = () => void;
export type ReferenceStatus = 'offline' | 'unsupported' | 'loading' | 'failed' | 'ready';

/** The host replaces the whole list per port. Keep even a pending unsubscribe beyond page disposal. */
export class GitHubReferenceWatch {
  private request: GitHubRequest;
  private pages = new Map<GitHubReferences, string[]>();
  private online = true;
  private desired: string[] = [];
  private confirmed?: string[] = [];
  private pending?: string[];
  private cancelPending?: () => void;

  constructor(request: GitHubRequest) {
    this.request = request;
  }

  update(page: GitHubReferences, urls: string[]): void {
    if (urls.length === 0) this.pages.delete(page);
    else this.pages.set(page, urls);
    const next = new Set<string>();
    this.pages.forEach(list => {
      for (const url of list) {
        if (next.size >= 60) break;
        next.add(url);
      }
    });
    this.desired = Array.from(next);
    this.sync();
  }

  includes(url: string): boolean {
    // A git.reference event may arrive before the corresponding acknowledgement.
    return this.pending?.includes(url) === true || this.confirmed?.includes(url) === true;
  }

  disconnected(): void {
    this.online = false;
    if (this.pending) {
      this.cancelPending?.();
      this.cancelPending = undefined;
      this.pending = undefined;
      this.confirmed = undefined;
    }
  }

  resumed(): void {
    this.online = true;
    this.sync();
  }

  reconnected(): void {
    this.disconnected();
    this.confirmed = [];
    this.resumed();
  }

  private sync(): void {
    if (!this.online || this.pending || this.confirmed?.join('\n') === this.desired.join('\n')) return;
    const urls = this.desired.slice();
    this.pending = urls;
    void this.send(urls);
  }

  private async send(urls: string[]): Promise<void> {
    let success = false;
    try {
      await watchGitHubReferences(this.request, urls, (cancel: () => void): void => {
        this.cancelPending = cancel;
      });
      success = true;
    } catch { /* Retry on the next change or resume, including an empty list. */ }
    if (this.pending !== urls) return;
    this.cancelPending = undefined;
    this.pending = undefined;
    this.confirmed = success ? urls : undefined;
    if (this.desired.join('\n') !== urls.join('\n')) this.sync();
  }
}

class ReferenceEntry {
  ref: GitHubReference;
  listeners: Set<Listener> = new Set();
  detail?: GitHubDetail;
  loading = false;
  failedAt = 0;
  unsupported = false;

  constructor(ref: GitHubReference) {
    this.ref = ref;
  }
}

/** One session owns the visible rows, editor and sheet. Each number has one host address. */
export class GitHubReferences {
  repository?: GitHubRepoSlug;
  onOpen: (url: string) => void = () => {};
  private hostId: string;
  private request: GitHubRequest;
  private entries = new Map<string, ReferenceEntry>();
  private visible = new Map<Listener, ReferenceEntry[]>();
  private avatars = new Map<string, Promise<string>>();
  private repositoryListeners = new Set<Listener>();
  private queued = new Set<ReferenceEntry>();
  private running = 0;
  private active = true;
  private disposed = false;
  private timer = -1;
  private watch: GitHubReferenceWatch;

  constructor(hostId: string, request: GitHubRequest, watch?: GitHubReferenceWatch) {
    this.hostId = hostId;
    this.request = request;
    this.watch = watch ?? new GitHubReferenceWatch(request);
  }

  setRepository(repo?: GitHubRepoSlug): void {
    if (repo?.owner === this.repository?.owner && repo?.repo === this.repository?.repo) return;
    this.repository = repo;
    this.repositoryListeners.forEach(listener => listener());
  }

  onRepository(listener: Listener): () => void {
    this.repositoryListeners.add(listener);
    return (): void => { this.repositoryListeners.delete(listener); };
  }

  setActive(active: boolean): void {
    if (active === this.active || this.disposed) return;
    this.active = active;
    if (active) {
      this.entries.forEach(entry => {
        entry.failedAt = 0;
        if (entry.listeners.size > 0 && !entry.detail && !entry.loading) this.queued.add(entry);
      });
      this.pump();
    }
    this.entries.forEach(entry => {
      if (!entry.detail) entry.listeners.forEach(listener => listener());
    });
    this.flush();
  }

  show(refs: GitHubReference[], listener: Listener): void {
    if (this.disposed) return;
    this.hide(listener);
    const entries: ReferenceEntry[] = [];
    for (const ref of refs) {
      let entry = this.entries.get(ref.key);
      if (!entry) {
        entry = new ReferenceEntry(ref);
        this.entries.set(ref.key, entry);
      }
      entry.listeners.add(listener);
      entries.push(entry);
      if (!entry.detail && !entry.loading && Date.now() - entry.failedAt >= 60000) this.queued.add(entry);
    }
    this.visible.set(listener, entries);
    this.pump();
    this.schedule();
  }

  hide(listener: Listener): void {
    const entries = this.visible.get(listener);
    if (!entries) return;
    for (const entry of entries) {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) this.queued.delete(entry);
    }
    this.visible.delete(listener);
    this.schedule();
  }

  lookup(ref: GitHubReference): GitHubDetail | undefined {
    return this.entries.get(ref.key)?.detail;
  }

  status(ref: GitHubReference): ReferenceStatus {
    const entry = this.entries.get(ref.key);
    if (entry?.detail) return 'ready';
    if (!this.active) return 'offline';
    if (!entry || this.disposed) return 'unsupported';
    if (entry.loading || this.queued.has(entry)) return 'loading';
    return entry.unsupported ? 'unsupported' : 'failed';
  }

  retry(ref: GitHubReference): void {
    const entry = this.entries.get(ref.key);
    if (!entry || !entry.listeners.size || this.status(ref) !== 'failed') return;
    entry.failedAt = 0;
    this.queued.add(entry);
    this.pump();
    entry.listeners.forEach(listener => listener());
    this.schedule();
  }

  link(ref: GitHubReference): string | undefined {
    return this.lookup(ref) ? undefined : ref.href;
  }

  avatar(login: string): Promise<string> {
    if (this.disposed) return Promise.resolve('');
    let pending = this.avatars.get(login);
    if (!pending) {
      pending = readGitHubAvatar(this.request, login).catch((): string => '');
      this.avatars.set(login, pending);
    }
    return pending;
  }

  private pump(): void {
    if (!this.active || this.disposed) return;
    for (const entry of this.queued) {
      if (this.running >= 4) break;
      this.queued.delete(entry);
      entry.loading = true;
      entry.unsupported = false;
      this.running++;
      void this.load(entry);
    }
  }

  private async load(entry: ReferenceEntry): Promise<void> {
    const detail = await readGitHubReference(this.request, entry.ref).catch((error: Error) => {
      entry.unsupported = error instanceof HostCallError &&
        (error.code === 'unknown_method' || error.code === 'method_not_found');
      return undefined;
    });
    this.running--;
    entry.loading = false;
    // A watch event can beat the initial read.
    if (!this.disposed && !entry.detail) {
      if (detail) entry.detail = detail;
      else entry.failedAt = Date.now();
      entry.listeners.forEach(listener => listener());
      this.schedule();
    }
    this.pump();
  }

  receive(hostId: string, raw: Object): void {
    if (hostId !== this.hostId || this.disposed || !this.active) return;
    const change = parseGitHubChange(raw);
    if (!change || !this.watch.includes(change.url)) return;
    const entry = this.entries.get(change.detail.ref.key);
    if (!entry || entry.listeners.size === 0) return;
    entry.detail = change.detail;
    entry.listeners.forEach(listener => listener());
    this.schedule();
  }

  private schedule(): void {
    if (this.timer === -1 && !this.disposed) this.timer = setTimeout(() => this.flush(), 300);
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = -1;
    const urls = new Set<string>();
    if (this.active && !this.disposed) {
      this.visible.forEach(entries => {
        for (const entry of entries) {
          const state = entry.detail?.state;
          const live = state === undefined ? entry.loading : state === 'open' || state === 'draft';
          if (live && urls.size < 60) urls.add(entry.ref.url);
        }
      });
    }
    this.watch.update(this, Array.from(urls));
  }

  dispose(): void {
    this.disposed = true;
    this.flush();
    this.queued.clear();
    this.entries.clear();
    this.visible.clear();
    this.avatars.clear();
    this.repositoryListeners.clear();
  }
}
