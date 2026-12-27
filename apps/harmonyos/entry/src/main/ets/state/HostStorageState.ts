import { HostRequestNotStarted, isUnsentHostRequest } from './HostSessions';
import { HostStorageClient } from './HostStorageProtocol';
import type { StorageCategory, StorageClean, StorageCleanItem, StorageHost, StorageScan } from './HostStorageProtocol';

export function canClean(row: StorageCategory): boolean {
  return row.protected === false && row.cleanable === true && row.bytes > 0 &&
    (row.id === 'rotatedLogs' || row.id === 'caches' || row.id === 'staleUpdates' || row.id === 'searchIndex');
}

export class HostStorageState {
  private client: HostStorageClient;
  private changed: () => void;
  private hostId: string = '';
  private connection: number = 0;
  private epoch: number = 0;
  private attempt: number = 0;
  online: boolean = false;
  loading: boolean = false;
  cleaning: boolean = false;
  loadFailed: boolean = false;
  cleanFailed: boolean = false;
  cleanNotSent: boolean = false;
  scan?: StorageScan;
  result?: StorageClean;
  selected: Set<string> = new Set<string>();
  confirmation: StorageCategory[] = [];

  constructor(host: StorageHost, changed: () => void) {
    this.client = new HostStorageClient(host);
    this.changed = changed;
  }

  async sync(hostId: string, online: boolean, connection: number = 0): Promise<void> {
    if (this.hostId === hostId && this.online === online && this.connection === connection) return;
    this.epoch++;
    if (this.hostId !== hostId) {
      this.attempt++;
      this.cleanNotSent = false;
    }
    this.cleanFailed = this.hostId === hostId && (this.cleaning || this.cleanFailed);
    this.hostId = hostId;
    this.connection = connection;
    this.online = online;
    this.loading = false;
    this.cleaning = false;
    this.loadFailed = false;
    this.scan = undefined;
    this.result = undefined;
    if (!this.cleanNotSent) this.selected.clear();
    this.confirmation = [];
    if (online) await this.refresh(true);
    else this.changed();
  }

  async refresh(reconnecting: boolean = false): Promise<void> {
    if (!this.online || this.loading || this.cleaning) return;
    const epoch = this.epoch;
    this.loading = true;
    if (!reconnecting) {
      this.attempt++;
      this.cleanNotSent = false;
    }
    this.confirmation = [];
    this.loadFailed = false;
    this.changed();
    try {
      const scan = await this.client.scan(this.hostId);
      if (epoch !== this.epoch) return;
      this.apply(scan);
      if (!reconnecting) this.cleanFailed = false;
      this.result = undefined;
    } catch {
      if (epoch !== this.epoch) return;
      this.loadFailed = true;
    }
    this.loading = false;
    this.changed();
  }

  private apply(scan: StorageScan): void {
    this.scan = scan;
    this.selected = new Set<string>(scan.categories.filter((row: StorageCategory): boolean =>
      canClean(row) && this.selected.has(row.id)).map((row: StorageCategory): string => row.id));
  }

  ready(): boolean {
    return this.online && !this.loading && !this.cleaning && !this.loadFailed && this.scan !== undefined;
  }

  toggle(id: string): void {
    if (!this.ready() || this.confirmation.length > 0 ||
      !this.scan?.categories.some((row: StorageCategory): boolean => row.id === id && canClean(row))) return;
    if (!this.selected.delete(id)) this.selected.add(id);
    this.changed();
  }

  prepare(): void {
    if (!this.ready()) return;
    this.confirmation = this.scan?.categories.filter((row: StorageCategory): boolean =>
      canClean(row) && this.selected.has(row.id)) ?? [];
    this.changed();
  }

  cancel(): void {
    this.confirmation = [];
    this.changed();
  }

  failures(): StorageCleanItem[] {
    return this.result?.items.filter((item: StorageCleanItem): boolean => !item.ok) ?? [];
  }

  async clean(): Promise<void> {
    if (!this.ready() || !this.scan || this.confirmation.length === 0) return;
    const ids = this.scan.categories.filter((row: StorageCategory): boolean =>
      canClean(row) && this.selected.has(row.id) && this.confirmation.some((confirmed: StorageCategory): boolean =>
        confirmed.id === row.id && confirmed.rebuilds === row.rebuilds)).map((row: StorageCategory): string => row.id);
    this.confirmation = [];
    if (ids.length === 0) {
      this.changed();
      return;
    }
    const epoch = this.epoch;
    const attempt = ++this.attempt;
    this.cleaning = true;
    this.cleanNotSent = false;
    this.cleanFailed = false;
    this.result = undefined;
    this.changed();
    try {
      const result = await this.client.clean(this.hostId, ids);
      if (epoch !== this.epoch) return;
      this.result = result;
      this.apply(result.scan);
      for (const item of result.items) {
        if (item.ok) this.selected.delete(item.id);
      }
    } catch (error) {
      if (attempt !== this.attempt) return;
      if (error instanceof HostRequestNotStarted || isUnsentHostRequest(error as Error)) {
        this.cleanNotSent = true;
        this.cleanFailed = false;
        if (epoch !== this.epoch) {
          for (const id of ids) this.selected.add(id);
          if (this.scan) this.apply(this.scan);
          this.changed();
          return;
        }
      } else if (epoch !== this.epoch) {
        return;
      } else {
        this.cleanFailed = true;
        this.selected.clear();
        this.scan = undefined;
      }
    }
    this.cleaning = false;
    this.changed();
  }
}
