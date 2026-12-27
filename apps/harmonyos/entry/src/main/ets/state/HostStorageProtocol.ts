import type { HostDetails } from '../../../../../yuyu_kit/src/main/ets/index';

export function storageDestination(details?: HostDetails): 'storage' | 'importSessions' | undefined {
  if (details?.storage === true) return 'storage';
  return details?.sessionImportV2 === true ? 'importSessions' : undefined;
}

export interface StorageCategory {
  id: string;
  bytes: number;
  fileCount: number;
  protected: boolean;
  cleanable: boolean;
  rebuilds?: boolean;
}

export interface StorageScan {
  scannedAt: number;
  totalBytes: number;
  cleanableBytes: number;
  categories: StorageCategory[];
}

export interface StorageCleanItem {
  id: string;
  ok: boolean;
  error?: string;
}

export interface StorageClean {
  freedBytes: number;
  items: StorageCleanItem[];
  scan: StorageScan;
}

export interface FoundSession {
  dedupeKey: string;
  harnessId: string;
  acpSessionId: string;
  agentId?: string | null;
  remoteSessionId?: string | null;
  title?: string | null;
  firstPrompt?: string | null;
  updatedAt?: string | null;
  messageCount?: number | null;
  cwd?: string | null;
  attributedProjectPath?: string | null;
  configDir?: string | null;
  tier?: string;
  held?: boolean;
  earlierVersion?: boolean;
  tooLarge?: boolean;
  imported: boolean;
}

interface DiscoveryWarning {
  harnessId: string;
  agentId?: string | null;
  message: string;
}

interface UnreadableHistories {
  harnessId: string;
  count: number;
}

interface FoundPage {
  sessions: FoundSession[];
  warnings?: DiscoveryWarning[];
  unreadable?: UnreadableHistories[];
  nextCursor?: string | null;
}

interface DiscoveryParams {
  hideEmpty: boolean;
  hideImported: boolean;
  limit: number;
  cursor?: string;
}

interface ImportItem {
  clientKey: string;
  harnessId: string;
  acpSessionId: string;
  agentId?: string;
  projectPath?: string;
  configDir?: string;
  remoteSessionId?: string;
  tier?: string;
  fork?: boolean;
}

interface ImportError { code: string; }

interface ImportItemResult {
  clientKey: string;
  ok: boolean;
  error?: ImportError;
}

export interface ImportReceipt {
  dedupeKey: string;
  ok: boolean;
  errorCode?: string;
}

interface ImportBatch { items: ImportItem[]; autoAddProject: boolean; }
interface ImportResult { results: ImportItemResult[]; }
interface CleanParams { categories: string[]; }

export interface StorageHost {
  requestHost(hostId: string, method: string, params: Object | null): Promise<Object | null>;
}

function validText(value: string): boolean {
  return typeof value === 'string' && value.length > 0;
}

function validBytes(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function checkScan(scan: StorageScan | null): StorageScan {
  const seen = new Set<string>();
  if (!scan || !validBytes(scan.scannedAt) || !validBytes(scan.totalBytes) ||
    !validBytes(scan.cleanableBytes) || !Array.isArray(scan.categories)) throw new Error('Invalid storage scan');
  for (const row of scan.categories) {
    if (!row || !validText(row.id) || seen.has(row.id) || !validBytes(row.bytes)) {
      throw new Error('Invalid storage category');
    }
    seen.add(row.id);
  }
  return scan;
}

function importItem(row: FoundSession, clientKey: string): ImportItem {
  return {
    clientKey,
    harnessId: row.harnessId,
    acpSessionId: row.acpSessionId,
    agentId: row.agentId ?? undefined,
    projectPath: row.attributedProjectPath ?? row.cwd ?? undefined,
    configDir: row.configDir ?? undefined,
    remoteSessionId: row.remoteSessionId ?? undefined,
    tier: row.tier,
    fork: row.held === true ? true : undefined,
  };
}

export class HostStorageClient {
  private host: StorageHost;

  constructor(host: StorageHost) {
    this.host = host;
  }

  async scan(hostId: string): Promise<StorageScan> {
    return checkScan(await this.host.requestHost(hostId, 'storage.scan', null) as StorageScan | null);
  }

  async clean(hostId: string, categories: string[]): Promise<StorageClean> {
    const params: CleanParams = { categories };
    const result = await this.host.requestHost(hostId, 'storage.clean', params) as StorageClean | null;
    if (!result || !validBytes(result.freedBytes) || !Array.isArray(result.items)) {
      throw new Error('Invalid cleanup result');
    }
    const pending = new Set<string>(categories);
    for (const item of result.items) {
      if (!item || !pending.delete(item.id) || typeof item.ok !== 'boolean') {
        throw new Error('Invalid cleanup receipt');
      }
    }
    if (pending.size > 0) throw new Error('Invalid incomplete cleanup result');
    checkScan(result.scan);
    return result;
  }

  async discover(hostId: string, cursor?: string): Promise<FoundPage> {
    const params: DiscoveryParams = { hideEmpty: true, hideImported: true, limit: 200, cursor };
    const page = await this.host.requestHost(hostId, 'sessions.discoverImportable', params) as FoundPage | null;
    if (!page || !Array.isArray(page.sessions) || (page.nextCursor != null && !validText(page.nextCursor)) ||
      (page.warnings !== undefined && !Array.isArray(page.warnings)) ||
      (page.unreadable !== undefined && !Array.isArray(page.unreadable))) {
      throw new Error('Invalid session page');
    }
    for (const row of page.sessions) {
      if (!row || !validText(row.dedupeKey) || !validText(row.harnessId) || !validText(row.acpSessionId)) {
        throw new Error('Invalid session');
      }
    }
    return page;
  }

  async importBatch(hostId: string, rows: FoundSession[]): Promise<ImportReceipt[]> {
    const pending = new Map<string, string>();
    const items: ImportItem[] = [];
    for (const row of rows) {
      const clientKey = String(items.length);
      pending.set(clientKey, row.dedupeKey);
      items.push(importItem(row, clientKey));
    }
    const params: ImportBatch = { items, autoAddProject: true };
    const batch = await this.host.requestHost(hostId, 'sessions.importBatch', params) as ImportResult | null;
    if (!batch || !Array.isArray(batch.results)) throw new Error('Invalid import result');
    const receipts: ImportReceipt[] = [];
    for (const item of batch.results) {
      if (!item || typeof item.ok !== 'boolean') throw new Error('Invalid import receipt');
      const dedupeKey = pending.get(item.clientKey);
      if (dedupeKey === undefined) throw new Error('Invalid import receipt');
      pending.delete(item.clientKey);
      receipts.push({ dedupeKey, ok: item.ok, errorCode: item.error?.code });
    }
    if (pending.size > 0) throw new Error('Invalid incomplete import result');
    return receipts;
  }
}
