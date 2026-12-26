import { HostCallError } from './HostSessions';
import { HostStorageClient } from './HostStorageProtocol';
import type { FoundSession, ImportReceipt, StorageHost } from './HostStorageProtocol';

const BATCH_SIZE = 20;

// Per computer, in memory only. A late receipt must not clear a newer attempt.
export class ImportCopies {
  readonly uncertain: Map<string, number> = new Map<string, number>();
  lastAttempt: number = 0;
  changed?: () => void;

  confirm(rows: FoundSession[], attempt: number): void {
    let cleared = false;
    for (const row of rows) {
      if (this.uncertain.get(row.dedupeKey) === attempt) {
        this.uncertain.delete(row.dedupeKey);
        cleared = true;
      }
    }
    if (cleared) this.changed?.();
  }
}

export class HostImportState {
  private client: HostStorageClient;
  private changed: () => void;
  private hostId: string = '';
  private connection: number = 0;
  private epoch: number = 0;
  private copies: ImportCopies = new ImportCopies();
  private attempt: number = 0;
  private inFlight: FoundSession[] = [];
  private completed: Set<string> = new Set<string>();
  online: boolean = false;
  loading: boolean = false;
  loadFailed: boolean = false;
  sending: boolean = false;
  stopping: boolean = false;
  interrupted: boolean = false;
  incomplete: boolean = false;
  imported: number = 0;
  total: number = 0;
  rows: FoundSession[] = [];
  selected: Set<string> = new Set<string>();
  errors: Map<string, string> = new Map<string, string>();

  constructor(host: StorageHost, changed: () => void) {
    this.client = new HostStorageClient(host);
    this.changed = changed;
  }

  get uncertain(): Map<string, number> {
    return this.copies.uncertain;
  }

  async sync(hostId: string, online: boolean, connection: number = 0,
    byHost?: Map<string, ImportCopies>): Promise<void> {
    if (hostId === this.hostId && online === this.online && connection === this.connection) return;
    this.epoch++;
    if (this.inFlight.length > 0) this.lostReply();
    if (hostId !== this.hostId) {
      if (this.copies.changed === this.changed) this.copies.changed = undefined;
      this.copies = byHost?.get(hostId) ?? new ImportCopies();
      if (hostId) {
        this.copies.changed = this.changed;
        byHost?.set(hostId, this.copies);
      }
      this.rows = [];
      this.selected.clear();
      this.errors.clear();
      this.completed.clear();
      this.interrupted = false;
      this.incomplete = false;
      this.imported = 0;
      this.total = 0;
    }
    this.hostId = hostId;
    this.connection = connection;
    this.online = online;
    this.loading = false;
    this.sending = false;
    this.stopping = false;
    this.inFlight = [];
    if (online) await this.refresh();
    else this.changed();
  }

  // A fork never appears as imported. Remember what was sent even if the tool
  // releases the session before the next listing.
  private lostReply(): void {
    this.interrupted = true;
    for (const row of this.inFlight) {
      this.errors.delete(row.dedupeKey);
      if (row.held) {
        this.uncertain.set(row.dedupeKey, this.attempt);
        this.selected.delete(row.dedupeKey);
      } else {
        this.selected.add(row.dedupeKey);
      }
    }
    this.inFlight = [];
  }

  async refresh(): Promise<void> {
    if (!this.online || this.loading || this.sending) return;
    const epoch = this.epoch;
    this.loading = true;
    this.loadFailed = false;
    this.changed();
    const found = new Map<string, FoundSession>();
    const cursors = new Set<string>();
    const missingTools = new Set<string>();
    let cursor: string | undefined = undefined;
    try {
      do {
        const page = await this.client.discover(this.hostId, cursor);
        if (epoch !== this.epoch) return;
        for (const warning of page.warnings ?? []) missingTools.add(warning.harnessId);
        for (const unreadable of page.unreadable ?? []) missingTools.add(unreadable.harnessId);
        for (const row of page.sessions) {
          if (!this.completed.has(row.dedupeKey)) found.set(row.dedupeKey, row);
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor !== undefined) {
          if (cursors.has(cursor)) throw new Error('Repeated discovery cursor');
          cursors.add(cursor);
        }
      } while (cursor !== undefined);
      // Absence only means removal for tools that were read successfully.
      this.incomplete = missingTools.size > 0;
      for (const old of this.rows) {
        const row = found.get(old.dedupeKey);
        if (!row && missingTools.has(old.harnessId)) {
          found.set(old.dedupeKey, old);
        } else if (!row || row.imported || row.tooLarge || (row.held && !old.held)) {
          this.selected.delete(old.dedupeKey);
          this.errors.delete(old.dedupeKey);
        }
      }
      this.rows = Array.from(found.values()).filter((row: FoundSession): boolean => !row.imported);
    } catch {
      if (epoch !== this.epoch) return;
      this.loadFailed = true;
    }
    this.loading = false;
    this.changed();
  }

  ready(): boolean {
    return this.online && !this.loading && !this.sending && !this.loadFailed;
  }

  visible(query: string): FoundSession[] {
    const term = query.trim().toLowerCase();
    if (!term) return this.rows;
    return this.rows.filter((row: FoundSession): boolean =>
      [row.title, row.firstPrompt, row.cwd, row.attributedProjectPath, row.harnessId, row.agentId, row.acpSessionId]
        .join(' ').toLowerCase().includes(term));
  }

  toggle(key: string): void {
    if (!this.ready() || !this.rows.some((row: FoundSession): boolean => row.dedupeKey === key && !row.tooLarge)) return;
    if (!this.selected.delete(key)) this.selected.add(key);
    this.changed();
  }

  selectable(query: string): FoundSession[] {
    return this.visible(query).filter((row: FoundSession): boolean => !row.tooLarge && !this.uncertain.has(row.dedupeKey));
  }

  allSelected(query: string): boolean {
    const rows = this.selectable(query);
    return rows.length > 0 && rows.every((row: FoundSession): boolean => this.selected.has(row.dedupeKey));
  }

  selectAll(query: string): void {
    if (!this.ready()) return;
    const clear = this.allSelected(query);
    for (const row of this.selectable(query)) {
      if (clear) this.selected.delete(row.dedupeKey);
      else this.selected.add(row.dedupeKey);
    }
    this.changed();
  }

  stop(): void {
    if (!this.sending) return;
    this.stopping = true;
    this.changed();
  }

  async run(onlyFailures: boolean = false): Promise<void> {
    if (!this.ready()) return;
    const chosen = this.rows.filter((row: FoundSession): boolean => !row.tooLarge && (onlyFailures
      ? this.errors.has(row.dedupeKey) && !this.uncertain.has(row.dedupeKey)
      : this.selected.has(row.dedupeKey)));
    if (!chosen.length) return;
    const epoch = this.epoch;
    this.sending = true;
    this.stopping = false;
    this.interrupted = false;
    this.imported = 0;
    this.total = chosen.length;
    let splitUntil = 0;
    for (let start = 0; start < chosen.length && !this.stopping;) {
      const end = Math.min(start + (start < splitUntil ? 1 : BATCH_SIZE), chosen.length);
      const batch = chosen.slice(start, end);
      const copies = this.copies;
      const attempt = ++copies.lastAttempt;
      this.attempt = attempt;
      this.inFlight = batch;
      this.changed();
      let results: ImportReceipt[] | undefined = undefined;
      try {
        results = await this.client.importBatch(this.hostId, batch);
      } catch (error) {
        // Only a validation refusal guarantees the entire batch was rejected before writing.
        if (!(error instanceof HostCallError && error.code === 'invalid_params')) {
          if (epoch !== this.epoch) return;
          this.lostReply();
          this.sending = false;
          this.stopping = false;
          await this.refresh();
          return;
        }
      }
      if (epoch !== this.epoch) {
        copies.confirm(batch, attempt);
        return;
      }
      this.inFlight = [];
      if (!results) {
        if (batch.length > 1) {
          splitUntil = end;
          continue;
        }
        results = [{ dedupeKey: batch[0].dedupeKey, ok: false, errorCode: 'invalid_params' }];
      }
      for (const result of results) {
        const key = result.dedupeKey;
        this.selected.delete(key);
        this.uncertain.delete(key);
        if (result.ok) {
          this.completed.add(key);
          this.errors.delete(key);
          this.imported++;
        } else {
          this.errors.set(key, result.errorCode ?? 'internal');
        }
      }
      this.rows = this.rows.filter((row: FoundSession): boolean => !this.completed.has(row.dedupeKey));
      start = end;
    }
    this.sending = false;
    this.stopping = false;
    this.changed();
  }
}
