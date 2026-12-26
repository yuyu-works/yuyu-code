// The sessions and Bot requests the replies of one thread can name: what the app already lists of
// every paired computer. It never asks a computer about an id.

import { botChatForSessionId, ownHostIdOf, rawSessionIdOf, threadRefMark, ThreadRefIndex } from '@yuyu/kit';
import type {
  BotRequest,
  HostSummary,
  SessionSummary,
  ThreadRefLookup,
  ThreadRefRecord,
  ThreadRefTarget,
  ThreadRefView,
} from '@yuyu/kit';
import type { AppLanguage } from '../theme/Strings';
import { threadRefMarkLabel, threadRefStrings } from '../theme/ThreadRefStrings';
import type { AppStore } from './AppStore';
import type { HostWireEvent } from './LiveSessions';
import { GitHubReferences } from './GitHubReferences';

// Lists change several times in one update from a computer; the texts look once after them all.
const SETTLE_MS = 50;

function keyOf(target: ThreadRefTarget): string {
  return `${target.kind}/${target.hostId ?? ''}/${target.id}`;
}

export class ThreadRefDirectory implements ThreadRefLookup {
  /** Set by the thread's page: what a tap and a long press on a reference do. */
  onOpen: (target: ThreadRefTarget) => void = () => {};
  onDetails: (target: ThreadRefTarget) => void = () => {};

  reduceMotion: boolean = false;
  github?: GitHubReferences;
  onGitHub: (url: string) => void = () => {};
  onPluginLink?: (url: string) => boolean;
  private sessionId: string = '';
  private stopEvents?: () => void;

  private index: ThreadRefIndex = new ThreadRefIndex();
  private sessionLists: SessionSummary[][] = [];
  private requests: BotRequest[] = [];
  private hosts: HostSummary[] = [];
  private hostKeys: string = '';
  private threadHostId: string = '';
  private language: AppLanguage = 'en';
  private sessionsStale: boolean = true;
  private requestsStale: boolean = true;
  private views: Map<string, ThreadRefView | null> = new Map();
  private listeners: Set<() => void> = new Set();
  private timer: number = -1;
  private disposed: boolean = false;

  /** Only the thread page owns the session binding and its GitHub subscription. */
  sync(store: AppStore, threadHostId: string, language: AppLanguage, sessionId: string, folder: string): void {
    if (this.sessionId !== sessionId) {
      this.github?.dispose();
      this.stopEvents?.();
      this.sessionId = sessionId;
      const refs = new GitHubReferences(threadHostId, (method: string, params: Object): Promise<Object | null> =>
        store.requestHost(threadHostId, method, params), store.gitHubReferenceWatch(threadHostId));
      refs.onOpen = this.onGitHub;
      this.github = refs;
      this.stopEvents = store.onHostEvent((id: string, event: HostWireEvent): void => {
        if (event.type === 'git.reference') refs.receive(id, event.raw);
      });
    }
    if (this.github !== undefined) {
      const current = store.activeSessionId === sessionId && store.isHostConnected(threadHostId);
      this.github.setRepository(current ? store.gitStatusFor(threadHostId, folder)?.github : undefined);
      this.github.setActive(current && store.inForeground);
    }
    this.syncLists(store, threadHostId, language);
  }

  /** Detail sheets also need fresh lists, even while the thread stays unchanged. */
  syncLists(store: AppStore, threadHostId: string, language: AppLanguage): void {
    const lists: SessionSummary[][] = [
      store.sessions, store.subSessions, store.botSessions, store.taskSessions, store.archivedSessions,
    ];
    let changed = this.reduceMotion !== store.reduceMotion;
    this.reduceMotion = store.reduceMotion;
    for (let i = 0; i < lists.length; i++) {
      if (lists[i] !== this.sessionLists[i]) {
        this.sessionsStale = true;
        changed = true;
      }
    }
    if (store.botRequests !== this.requests) {
      this.requestsStale = true;
      changed = true;
    }
    if (store.hosts !== this.hosts || threadHostId !== this.threadHostId || language !== this.language) changed = true;
    if (!changed) return;
    this.sessionLists = lists;
    this.requests = store.botRequests;
    this.hosts = store.hosts;
    this.threadHostId = threadHostId;
    this.language = language;
    void this.nameHosts();
    this.changed();
  }

  /** Learns what each paired computer calls itself, once for each list of computers. */
  private async nameHosts(): Promise<void> {
    const ids = this.hosts.map((h: HostSummary): string => h.id);
    const keys = ids.join(' ');
    if (keys === this.hostKeys) return;
    this.hostKeys = keys;
    const byOwnId: Map<string, string> = new Map();
    for (const id of ids) {
      const own = await ownHostIdOf(id);
      if (own !== null) byOwnId.set(own, id);
    }
    if (keys !== this.hostKeys || this.disposed) return;
    this.index.setHostIds(byOwnId);
    this.changed();
  }

  private changed(): void {
    this.views.clear();
    if (this.listeners.size === 0 || this.timer !== -1) return;
    this.timer = setTimeout((): void => {
      this.timer = -1;
      this.listeners.forEach((listener: () => void): void => listener());
    }, SETTLE_MS);
  }

  dispose(): void {
    this.disposed = true;
    this.stopEvents?.();
    this.github?.dispose();
    clearTimeout(this.timer);
    this.timer = -1;
  }

  subscribe(listener: () => void): void {
    this.listeners.add(listener);
  }

  unsubscribe(listener: () => void): void {
    this.listeners.delete(listener);
  }

  /** The lists indexed by id, made on the first reference that is looked up after a change. */
  private listed(): ThreadRefIndex {
    if (this.sessionsStale) this.index.setSessions(this.sessionLists);
    if (this.requestsStale) this.index.setRequests(this.requests);
    this.sessionsStale = false;
    this.requestsStale = false;
    return this.index;
  }

  find(target: ThreadRefTarget): ThreadRefRecord | null {
    return this.listed().find(target, this.threadHostId);
  }

  view(target: ThreadRefTarget): ThreadRefView | null {
    const key = keyOf(target);
    const known = this.views.get(key);
    if (known !== undefined) return known;
    const record = this.find(target);
    const view = record === null ? null : this.viewOf(record);
    this.views.set(key, view);
    return view;
  }

  notListed(): string {
    return this.listed().hasSessionsOf(this.threadHostId) ? threadRefStrings(this.language).notListed : '';
  }

  private viewOf(record: ThreadRefRecord): ThreadRefView {
    const view: ThreadRefView = {
      mark: threadRefMark(record),
      spoken: this.statusOf(record),
      title: this.titleOf(record),
      dim: this.isArchived(record) || !this.isOnline(record),
    };
    if (record.hostId !== this.threadHostId) view.hostName = this.hostNameOf(record);
    return view;
  }

  titleOf(record: ThreadRefRecord): string {
    const title = record.session !== undefined ? record.session.title : (record.request?.title ?? '');
    if (title.trim().length > 0) return title;
    return record.request?.projectName || threadRefStrings(this.language).untitled;
  }

  hostNameOf(record: ThreadRefRecord): string {
    return this.host(record.hostId)?.name ?? record.request?.targetHostName ?? '';
  }

  isOnline(record: ThreadRefRecord): boolean {
    const host = this.host(record.hostId);
    return host !== undefined && (host.signal ?? (host.connection !== 'offline' ? 'connected' : 'offline')) === 'connected';
  }

  isArchived(record: ThreadRefRecord): boolean {
    return (record.session !== undefined ? record.session.archivedAt : record.request?.archivedAt) !== undefined;
  }

  statusOf(record: ThreadRefRecord): string {
    const s = threadRefStrings(this.language);
    switch (record.request?.status) {
      case 'waiting_host': return s.waitingHost;
      case 'cancelled': return s.cancelled;
      case 'expired': return s.expired;
      default: return threadRefMarkLabel(threadRefMark(record), this.language);
    }
  }

  private host(id: string): HostSummary | undefined {
    return this.hosts.find((h: HostSummary): boolean => h.id === id);
  }
}

export interface ThreadRefBotChatTarget {
  hostId: string;
  botId: string;
  chatId: string;
}

/**
 * Resolves the paired Bot chat route for a referenced `bot_main` session without ever falling back
 * to a same-ID Bot on the session's computer or an unpaired host.
 */
export function resolveThreadRefBotChat(
  store: AppStore,
  session: SessionSummary,
): ThreadRefBotChatTarget | undefined {
  const bot = session.bot;
  if (bot === undefined || bot.role !== 'main') return undefined;
  const homeId = store.resolveBotHomeHost(session.hostId, bot);
  if (!store.hasPairedHost(homeId)) return undefined;
  const owner = store.botById(homeId, bot.botId);
  const chat = owner === undefined ? undefined : botChatForSessionId(owner, rawSessionIdOf(session.id));
  if (chat === undefined) return undefined;
  return { hostId: homeId, botId: bot.botId, chatId: chat.id };
}
