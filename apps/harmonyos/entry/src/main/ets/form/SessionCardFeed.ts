import { isSessionRunning, sessionNeedsAnswer } from '@yuyu/kit';
import type { AccountViewState, HostSummary, SessionSummary } from '@yuyu/kit';
import { CARD_ROWS, validCardId } from './SessionSnapshot';
import type { CardStatus, SessionRow, SessionSnapshot } from './SessionSnapshot';

export interface SessionCardSink {
  save(snapshot: SessionSnapshot | null): boolean;
  refresh(snapshot: SessionSnapshot | null): Promise<void>;
}

function statusOf(session: SessionSummary): CardStatus {
  if (sessionNeedsAnswer(session) || session.status === 'awaiting_permission' ||
    session.needsYouReason === 'awaiting_permission') return 'waiting';
  if (isSessionRunning(session) || session.phase === 'background') return 'running';
  return session.phase === 'error' ? 'error' : 'idle';
}

function priority(status: CardStatus): number {
  return status === 'waiting' ? 0 : status === 'running' ? 1 : 2;
}

function before(a: SessionRow, b: SessionRow): boolean {
  const rank = priority(a.status) - priority(b.status);
  return rank < 0 || (rank === 0 && a.updatedAt > b.updatedAt);
}

// A restored computer can still have the previous account's list. Only a list received
// for the current owner may supply titles, even if the same computer is paired again.
export class SessionCardFeed {
  private scope?: string;
  private account?: string;
  private live: Set<string> = new Set();
  private last: string = '';
  private sink: SessionCardSink;
  private pending: SessionSnapshot | null = null;
  private dirty: boolean = false;
  private refreshing: boolean = false;

  constructor(sink: SessionCardSink) {
    this.sink = sink;
  }

  observe(scope: string, state: AccountViewState): void {
    const account = state.status === 'signedIn' ? state.reading?.account.id : undefined;
    if (this.scope === scope && this.account === account) return;
    this.scope = scope;
    this.account = account;
    this.clear();
  }

  clear(): void {
    this.live.clear();
    this.last = '';
    this.publish(null);
  }

  update(hosts: HostSummary[], sessions: SessionSummary[], details: boolean, freshHost?: string): void {
    const online: Set<string> = new Set();
    for (const host of hosts) {
      if (host.connection !== 'offline') online.add(host.id);
    }
    for (const id of this.live) {
      if (!online.has(id)) this.live.delete(id);
    }
    if (freshHost && online.has(freshHost)) this.live.add(freshHost);
    const rows: SessionRow[] = [];
    for (const session of sessions) {
      if (!this.live.has(session.hostId) || session.archivedAt !== undefined || session.prepared ||
        !validCardId(session.id) || !session.id.startsWith(session.hostId + '/')) continue;
      const row: SessionRow = {
        id: session.id,
        title: details ? session.title.trim().slice(0, 120) : '',
        status: statusOf(session),
        updatedAt: session.updatedAt,
      };
      let index = 0;
      while (index < rows.length && !before(row, rows[index])) index++;
      if (index < CARD_ROWS) {
        rows.splice(index, 0, row);
        if (rows.length > CARD_ROWS) rows.pop();
      }
    }
    const snapshot: SessionSnapshot = {
      status: hosts.length === 0 ? 'noHosts' : online.size === 0 ? 'offline' : rows.length ? 'sessions' : 'empty',
      rows, updatedAt: 0,
    };
    const key = JSON.stringify(snapshot);
    if (key === this.last) return;
    snapshot.updatedAt = Date.now();
    this.last = this.publish(snapshot) ? key : '';
  }

  private publish(snapshot: SessionSnapshot | null): boolean {
    const saved = this.sink.save(snapshot);
    this.pending = saved ? snapshot : null;
    this.dirty = true;
    if (!this.refreshing) void this.flush();
    return saved;
  }

  // Serialize provider calls. A slow reply cannot leave an old title on the launcher after sign-out.
  private async flush(): Promise<void> {
    this.refreshing = true;
    while (this.dirty) {
      this.dirty = false;
      try {
        await this.sink.refresh(this.pending);
      } catch {
        this.last = '';
      }
    }
    this.refreshing = false;
  }
}
