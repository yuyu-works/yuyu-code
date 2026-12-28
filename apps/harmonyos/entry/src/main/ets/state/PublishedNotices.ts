// The notifications of waiting requests that this app has put up, kept across a restart: the system
// goes on showing them after it closed the app, also when their requests are gone by then.

/** Where a request waits. */
export interface WaitingPlace {
  /** The computers that know whether it still waits: its own, and the one its Bot is at home on. */
  hostIds: string[];
  /** With its computer; empty when no session is behind it. */
  sessionId: string;
}

export interface PublishedNotice extends WaitingPlace {
  /** `NeedItem.id`. */
  key: string;
  /** The system's id of the notification. */
  id: number;
}

export class PublishedNotices {
  private notices: Map<string, PublishedNotice> = new Map();
  /** The keys of those an earlier run put up. */
  private earlier: Set<string> = new Set();
  private readonly save: (text: string) => void;

  constructor(save: (text: string) => void) {
    this.save = save;
  }

  /** Takes over what an earlier run has saved. */
  restore(text: string): void {
    let saved: PublishedNotice[] = [];
    try {
      const parsed = JSON.parse(text) as PublishedNotice[];
      if (Array.isArray(parsed)) saved = parsed;
    } catch {
      return;
    }
    for (const notice of saved) {
      if (typeof notice?.key !== 'string' || typeof notice.id !== 'number' || !Array.isArray(notice.hostIds)) continue;
      this.notices.set(notice.key, notice);
      this.earlier.add(notice.key);
    }
  }

  add(notice: PublishedNotice): void {
    this.notices.set(notice.key, notice);
    this.earlier.delete(notice.key);
    this.store();
  }

  remove(key: string): void {
    this.earlier.delete(key);
    if (this.notices.delete(key)) this.store();
  }

  removeId(id: number): void {
    for (const notice of Array.from(this.notices.values())) {
      if (notice.id === id) this.remove(notice.key);
    }
  }

  clear(): void {
    this.notices.clear();
    this.earlier.clear();
    this.store();
  }

  /** `ids`: what the system still shows. The rest of an earlier run was opened or swiped away. */
  keepShown(ids: number[]): void {
    for (const key of Array.from(this.earlier)) {
      const notice = this.notices.get(key);
      if (notice !== undefined && !ids.includes(notice.id)) this.remove(key);
    }
  }

  /** Those of an earlier run that wait no longer. `known`: whether what waits there has been read by now. */
  gone(waiting: Set<string>, known: (notice: PublishedNotice) => boolean): PublishedNotice[] {
    const out: PublishedNotice[] = [];
    this.earlier.forEach((key: string): void => {
      const notice = this.notices.get(key);
      if (notice !== undefined && !waiting.has(key) && known(notice)) out.push(notice);
    });
    return out;
  }

  private store(): void {
    this.save(JSON.stringify(Array.from(this.notices.values())));
  }
}
