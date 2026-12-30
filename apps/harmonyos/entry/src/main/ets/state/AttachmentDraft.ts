import {
  addedAttachmentFingerprint,
  computeAttachmentContentDigest,
  rememberAttachmentFingerprint,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { AttachmentRecord } from './LiveSessions';

export const ATTACHMENT_COUNT = 20;

export interface DraftTile {
  key: string;
  name: string;
  record?: AttachmentRecord;
  expired?: AttachmentRecord;
  thumb?: string;
  /** Local image URI from the picker so full-screen preview renders the original picture. */
  localUri?: string;
  pasted?: string;
  error?: string;
  confirming?: boolean;
}

export function attachmentsReady(items: DraftTile[]): boolean {
  return items.length <= ATTACHMENT_COUNT &&
    items.every(item => item.record !== undefined && item.error === undefined && !item.confirming);
}

export function restoredTile(record: AttachmentRecord, confirming: boolean): DraftTile {
  const thumb = record.thumb;
  return { key: record.id, name: record.name, record, confirming,
    thumb: typeof thumb === 'string' && thumb.length <= 256 * 1024 &&
      /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(thumb) ? thumb : undefined };
}

export interface UploadData {
  bytes: Uint8Array;
  mimeType: string;
  thumb: string | null;
}

interface DraftHost {
  add(name: string, data: UploadData): Promise<AttachmentRecord>;
  remove(id: string): void;
  held(ids: string[]): Promise<string[]>;
  releaseLocalUri?: (uri: string) => void;
}

export class AttachmentDraft {
  readonly hostId: string;
  items: DraftTile[];
  private checking = false;
  private digestEnabled = false;
  private readonly digestAborts: Map<string, () => void> = new Map();
  private uploads: Promise<void> = Promise.resolve();
  private readonly host: DraftHost;
  private readonly changed: () => void;

  constructor(hostId: string, saved: AttachmentRecord[], host: DraftHost, changed: () => void) {
    this.hostId = hostId;
    this.host = host;
    this.changed = changed;
    this.items = saved.map(record => restoredTile(record, true));
  }

  get room(): number { return Math.max(0, ATTACHMENT_COUNT - this.items.length); }
  get ready(): boolean { return attachmentsReady(this.items); }

  /** Content digests are only computed while a share editor is open; disabling stops waiting immediately. */
  setContentDigestEnabled(enabled: boolean): void {
    this.digestEnabled = enabled;
    if (!enabled) this.abortPendingDigests();
  }

  private abortPendingDigests(): void {
    if (this.digestAborts.size === 0) return;
    const aborts = Array.from(this.digestAborts.values());
    this.digestAborts.clear();
    for (let i = 0; i < aborts.length; i++) aborts[i]();
  }

  records(includeExpired: boolean = false): AttachmentRecord[] {
    return this.items.flatMap(item => item.record ? [item.record] :
      includeExpired && item.expired ? [item.expired] : []);
  }

  restoreExpired(ids: string[]): void {
    this.items = this.items.map((tile: DraftTile): DraftTile => tile.record && ids.includes(tile.record.id)
      ? { key: tile.key, name: tile.name, expired: tile.record, error: 'attachment_expired' } : tile);
  }

  replaceExpired(key: string, record: AttachmentRecord): void {
    this.items = this.items.map((tile: DraftTile): DraftTile => tile.key === key && tile.expired
      ? restoredTile(record, false) : tile);
    this.changed();
  }

  nextName(prefix: string): string {
    let highest = 0;
    for (const item of this.items) {
      if (item.name.startsWith(prefix + ' ')) {
        const suffix = Number(item.name.slice(prefix.length + 1));
        if (Number.isSafeInteger(suffix)) highest = Math.max(highest, suffix);
      }
    }
    return prefix + ' ' + (highest + 1);
  }

  async add(tile: DraftTile, prepare: () => Promise<UploadData>): Promise<void> {
    if (this.room === 0) {
      if (tile.localUri !== undefined) this.host.releaseLocalUri?.(tile.localUri);
      return;
    }
    this.items = this.items.concat(tile);
    this.changed();
    // Keep a batch of large photos from being decoded and retained in memory all at once.
    const upload = this.uploads.then(async (): Promise<void> => {
      if (!this.items.some(item => item.key === tile.key)) return;
      const data = await prepare();
      if (!this.items.some(item => item.key === tile.key)) return;
      if (data.thumb) this.update(tile.key, { thumb: data.thumb });
      let digestPromise: Promise<string | undefined> | undefined;
      let stopDigest: (() => void) | undefined;
      if (this.digestEnabled) {
        let cancelled = false;
        let resolveAbort: (() => void) | undefined;
        const aborted = new Promise<undefined>((resolve): void => {
          resolveAbort = (): void => {
            cancelled = true;
            resolve(undefined);
          };
        });
        stopDigest = (): void => {
          this.digestAborts.delete(tile.key);
          resolveAbort?.();
        };
        this.digestAborts.set(tile.key, stopDigest);
        const rawDigest = computeAttachmentContentDigest(data.bytes).catch((): undefined => undefined);
        digestPromise = Promise.race([
          rawDigest.then((value: string | undefined): string | undefined => cancelled ? undefined : value),
          aborted,
        ]);
      }
      try {
        const record = await this.host.add(tile.name, data);
        if (!this.items.some(item => item.key === tile.key)) {
          stopDigest?.();
          this.host.remove(record.id);
          return;
        }
        const digest = digestPromise !== undefined && this.digestEnabled ? await digestPromise : undefined;
        stopDigest?.();
        if (!this.items.some(item => item.key === tile.key)) {
          this.host.remove(record.id);
          return;
        }
        if (digest !== undefined && this.digestEnabled) {
          const mediaType = (record.mimeType && record.mimeType.length > 0)
            ? record.mimeType
            : (data.mimeType && data.mimeType.length > 0 ? data.mimeType : record.type);
          const fingerprint = addedAttachmentFingerprint(record.name, mediaType, digest);
          if (fingerprint.length > 0) rememberAttachmentFingerprint(record, fingerprint);
        }
        this.update(tile.key, { record });
      } finally {
        stopDigest?.();
      }
    }).catch((error: Error): void => {
      if (tile.localUri !== undefined) this.host.releaseLocalUri?.(tile.localUri);
      this.update(tile.key, { error: error.message || 'upload_failed', localUri: undefined });
    });
    this.uploads = upload;
    await upload;
  }

  remove(key: string): void {
    const item = this.items.find(tile => tile.key === key);
    if (!item) return;
    this.digestAborts.get(key)?.();
    this.items = this.items.filter(tile => tile.key !== key);
    this.changed();
    if (item.record) this.host.remove(item.record.id);
    if (item.localUri !== undefined) this.host.releaseLocalUri?.(item.localUri);
  }

  async confirm(): Promise<void> {
    const asked = this.items.filter(item => item.confirming && item.record);
    if (this.checking || asked.length === 0) return;
    this.checking = true;
    try {
      const held = new Set(await this.host.held(asked.map(item => item.record!.id)));
      for (const tile of asked) {
        if (held.has(tile.record!.id)) this.update(tile.key, { confirming: false });
        else this.update(tile.key, { confirming: false, record: undefined, expired: tile.record, error: 'attachment_expired' });
      }
    } finally {
      this.checking = false;
    }
  }

  take(): DraftTile[] {
    if (!this.items.length) return [];
    const taken = this.items;
    this.items = [];
    this.changed();
    return taken;
  }

  putBack(tiles: DraftTile[]): void {
    if (!tiles.length) return;
    this.items = tiles.concat(this.items);
    this.changed();
  }

  releaseTiles(tiles: DraftTile[]): void {
    for (let i = 0; i < tiles.length; i++) {
      const uri = tiles[i].localUri;
      if (uri !== undefined) this.host.releaseLocalUri?.(uri);
    }
  }

  addRecord(record: AttachmentRecord): void {
    if (this.room === 0 || this.items.some((tile: DraftTile): boolean => tile.key === record.id)) return;
    this.items = this.items.concat(restoredTile(record, false));
    this.changed();
  }

  replaceRecords(records: AttachmentRecord[]): void {
    this.releaseTiles(this.items);
    this.items = records.slice(0, ATTACHMENT_COUNT).map((record: AttachmentRecord): DraftTile => restoredTile(record, false));
    this.changed();
  }

  private update(key: string, change: Partial<DraftTile>): void {
    this.items = this.items.map(tile => tile.key === key ? { ...tile, ...change } : tile);
    this.changed();
  }
}
