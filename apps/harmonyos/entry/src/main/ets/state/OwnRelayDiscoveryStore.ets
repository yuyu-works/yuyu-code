
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { asset } from '@kit.AssetStoreKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import {
  isOwnRelayAccessKey,
  isOwnRelayLoopbackHost,
  isOwnRelayOfficialHost,
  isValidPin,
  ownRelayDisplayName,
  ownRelayKeyTail,
  parseHttpOrigin,
  parseOwnRelayDiscoveryLink,
  pinnedTarget,
  utf8Decode,
  utf8Encode,
} from '@yuyu/kit';
import { removeCompanyAliases } from './CompanyAssets';

export const OWN_RELAY_DISCOVERY_SUMMARY_KEY: string = 'kettu_own_relay_discovery_summary';
export const OWN_RELAY_DISCOVERY_LIST_KEY: string = 'kettu_own_relay_discovery_list';

const PREFS_NAME: string = 'kettu-own-relay-discovery';
const ASSET_ALIAS: string = 'kettu.own-relay-discovery.key';
const ASSET_ALIAS_PREFIX: string = 'kettu.own-relay-discovery.key.';
const KEY_URL: string = 'url';
const KEY_PIN: string = 'pin';
const KEY_TAIL: string = 'keyTail';
const KEY_ENTRIES: string = 'entries';
const MAX_DISCOVERY_LINKS: number = 8;

/** Non-sensitive metadata for one saved self-hosted discovery link (never holds accessKey). */
export interface OwnRelayDiscoveryEntry {
  id: string;
  url: string;
  label: string;
  name: string;
  pin: string;
  pinned: boolean;
  keyTail: string;
  addedAt: number;
}

export interface OwnRelayDiscoverySummary {
  configured: boolean;
  url: string;
  label: string;
  pin: string;
  pinned: boolean;
  keyTail: string;
  count?: number;
}

export interface SaveOwnRelayDiscoveryResult {
  ok: boolean;
  error?: 'invalid_link' | 'storage' | 'limit_reached';
  summary?: OwnRelayDiscoverySummary;
  entry?: OwnRelayDiscoveryEntry;
}

interface StoredDiscoveryRecord {
  id?: string;
  url?: string;
  name?: string;
  pin?: string;
  keyTail?: string;
  addedAt?: number;
}

export function emptyOwnRelayDiscoverySummary(): OwnRelayDiscoverySummary {
  return {
    configured: false,
    url: '',
    label: '',
    pin: '',
    pinned: false,
    keyTail: '',
    count: 0,
  };
}

function normalizeDiscoveryScope(scopeKey: string): string {
  const clean = scopeKey.trim();
  if (clean.length === 0 || clean === 'official') {
    return 'official';
  }
  return clean.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function prefsNameForScope(scopeKey: string): string {
  const normalized = normalizeDiscoveryScope(scopeKey);
  return normalized === 'official' ? PREFS_NAME : `yuyu-own-relay-${normalized}`;
}

function aliasForEntry(id: string, scopeKey: string = 'official'): string {
  const normalized = normalizeDiscoveryScope(scopeKey);
  if (normalized === 'official') {
    return id === 'default' ? ASSET_ALIAS : `${ASSET_ALIAS_PREFIX}${id}`;
  }
  return `yuyu.inst.${normalized}.own-relay.${id}`;
}

function makeDiscoveryId(origin: string, existingIds: Set<string>): string {
  let hash = 2166136261;
  for (let i = 0; i < origin.length; i++) {
    hash ^= origin.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const base = `r${hash.toString(36)}`;
  if (!existingIds.has(base)) {
    return base;
  }
  for (let suffix = 1; suffix < 64; suffix++) {
    const candidate = `${base}_${suffix}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `r${Date.now().toString(36)}`;
}

function buildEntry(
  id: string,
  url: string,
  pin: string,
  keyTail: string,
  name: string = '',
  addedAt: number = 0,
): OwnRelayDiscoveryEntry | null {
  const parsed = parseHttpOrigin(url);
  if (parsed === null || isOwnRelayOfficialHost(parsed.origin)) {
    return null;
  }
  if (parsed.protocol === 'http:' && !isOwnRelayLoopbackHost(parsed.hostname)) {
    return null;
  }
  let validPin = '';
  if (pin.length > 0) {
    if (parsed.protocol !== 'https:' || !isValidPin(pin) || pinnedTarget(parsed.origin) === null) {
      return null;
    }
    validPin = pin;
  }
  return {
    id,
    url: parsed.origin,
    label: ownRelayDisplayName(parsed.origin),
    name: name.trim().slice(0, 64),
    pin: validPin,
    pinned: validPin.length > 0,
    keyTail: keyTail.slice(-4),
    addedAt,
  };
}

function copyEntry(source: OwnRelayDiscoveryEntry): OwnRelayDiscoveryEntry {
  return {
    id: source.id,
    url: source.url,
    label: source.label,
    name: source.name,
    pin: source.pin,
    pinned: source.pinned,
    keyTail: source.keyTail,
    addedAt: source.addedAt,
  };
}

function summaryFromEntries(entries: ReadonlyArray<OwnRelayDiscoveryEntry>): OwnRelayDiscoverySummary {
  if (entries.length === 0) {
    return emptyOwnRelayDiscoverySummary();
  }
  const first = entries[0];
  return {
    configured: true,
    url: first.url,
    label: first.name.length > 0 ? first.name : first.label,
    pin: first.pin,
    pinned: first.pinned,
    keyTail: first.keyTail,
    count: entries.length,
  };
}

function copySummary(source: OwnRelayDiscoverySummary): OwnRelayDiscoverySummary {
  return {
    configured: source.configured,
    url: source.url,
    label: source.label,
    pin: source.pin,
    pinned: source.pinned,
    keyTail: source.keyTail,
    count: source.count ?? (source.configured ? 1 : 0),
  };
}

export class OwnRelayDiscoveryStore {
  private hostContext: common.Context | undefined = undefined;
  private scopeKey: string = 'official';
  private readonly pending = new Set<Promise<void>>();
  private storage: preferences.Preferences | undefined = undefined;
  private entries: OwnRelayDiscoveryEntry[] = [];
  private summary: OwnRelayDiscoverySummary = emptyOwnRelayDiscoverySummary();

  initialize(context: common.Context, scopeKey: string = 'official'): void {
    this.hostContext = context;
    this.switchScope(scopeKey);
  }

  switchScope(scopeKey: string): void {
    this.scopeKey = normalizeDiscoveryScope(scopeKey);
    if (this.hostContext !== undefined) {
      try {
        this.storage = preferences.getPreferencesSync(this.hostContext, { name: prefsNameForScope(this.scopeKey) });
      } catch {
        this.storage = undefined;
      }
    }
    const loaded: OwnRelayDiscoveryEntry[] = [];
    const seenUrls = new Set<string>();
    const rawEntries = this.readString(KEY_ENTRIES);
    if (rawEntries.length > 0) {
      try {
        const parsed = JSON.parse(rawEntries) as StoredDiscoveryRecord[];
        if (Array.isArray(parsed)) {
          for (let i = 0; i < parsed.length && loaded.length < MAX_DISCOVERY_LINKS; i++) {
            const rec = parsed[i];
            if (rec === null || typeof rec !== 'object') continue;
            const id = typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : '';
            const url = typeof rec.url === 'string' ? rec.url.trim() : '';
            if (id.length === 0 || url.length === 0) continue;
            const entry = buildEntry(
              id,
              url,
              typeof rec.pin === 'string' ? rec.pin.trim() : '',
              typeof rec.keyTail === 'string' ? rec.keyTail.trim() : '',
              typeof rec.name === 'string' ? rec.name : '',
              typeof rec.addedAt === 'number' && Number.isFinite(rec.addedAt) ? rec.addedAt : 0,
            );
            if (entry !== null && !seenUrls.has(entry.url)) {
              seenUrls.add(entry.url);
              loaded.push(entry);
            }
          }
        }
      } catch {
        // Corrupt multi-entry JSON falls back to legacy single-link migration below.
      }
    }
    if (loaded.length === 0 && this.scopeKey === 'official') {
      const legacyUrl = this.readString(KEY_URL);
      const legacyPin = this.readString(KEY_PIN);
      const legacyTail = this.readString(KEY_TAIL);
      if (legacyUrl.length > 0) {
        const migrated = buildEntry('default', legacyUrl, legacyPin, legacyTail, '', 0);
        if (migrated !== null) {
          loaded.push(migrated);
        }
      }
    }
    this.entries = loaded;
    this.summary = summaryFromEntries(loaded);
    this.publish();
  }

  async purgeScope(scopeKey: string): Promise<void> {
    if (scopeKey === 'official') return;
    if (this.hostContext === undefined || !/^inst_[0-9a-f]{24}$/.test(scopeKey) || this.scopeKey === scopeKey) {
      throw new Error('Discovery storage is not ready');
    }
    await Promise.all(Array.from(this.pending));
    const target = preferences.getPreferencesSync(this.hostContext, { name: prefsNameForScope(scopeKey) });
    // A key may have been written even when its entry was lost. Keep metadata until all keys are gone.
    await removeCompanyAliases(scopeKey, 'own-relay');
    for (const key of [KEY_ENTRIES, KEY_URL, KEY_PIN, KEY_TAIL]) target.putSync(key, '');
    await target.flush();
  }

  getSummary(): OwnRelayDiscoverySummary {
    return copySummary(this.summary);
  }

  listEntries(): OwnRelayDiscoveryEntry[] {
    const out: OwnRelayDiscoveryEntry[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      out.push(copyEntry(this.entries[i]));
    }
    return out;
  }

  /**
   * Adds (or updates by URL) one self-hosted relay discovery link with its own isolated AssetStoreKit key.
   */
  async addLink(rawLink: string, name: string = ''): Promise<SaveOwnRelayDiscoveryResult> {
    const parsed = parseOwnRelayDiscoveryLink(rawLink);
    if (parsed === undefined) {
      return { ok: false, error: 'invalid_link' };
    }
    const existingIndex = this.entries.findIndex((item: OwnRelayDiscoveryEntry): boolean => item.url === parsed.url);
    if (existingIndex < 0 && this.entries.length >= MAX_DISCOVERY_LINKS) {
      return { ok: false, error: 'limit_reached' };
    }
    const existingIds = new Set<string>();
    for (let i = 0; i < this.entries.length; i++) {
      existingIds.add(this.entries[i].id);
    }
    const id = existingIndex >= 0
      ? this.entries[existingIndex].id
      : (this.entries.length === 0 ? 'default' : makeDiscoveryId(parsed.url, existingIds));
    const entryName = name.trim().length > 0
      ? name.trim()
      : (existingIndex >= 0 ? this.entries[existingIndex].name : '');
    const addedAt = existingIndex >= 0 ? this.entries[existingIndex].addedAt : Date.now();
    const nextEntry = buildEntry(id, parsed.url, parsed.pin ?? '', ownRelayKeyTail(parsed.accessKey), entryName, addedAt);
    if (nextEntry === null) {
      return { ok: false, error: 'invalid_link' };
    }

    const scope = this.scopeKey;
    const wrote = await this.writeAssetSecret(aliasForEntry(id, scope), parsed.accessKey);
    if (!wrote || scope !== this.scopeKey) {
      return { ok: false, error: 'storage' };
    }

    const nextEntries: OwnRelayDiscoveryEntry[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      if (i === existingIndex) {
        nextEntries.push(nextEntry);
      } else {
        nextEntries.push(this.entries[i]);
      }
    }
    if (existingIndex < 0) {
      nextEntries.push(nextEntry);
    }
    this.entries = nextEntries;
    this.summary = summaryFromEntries(this.entries);
    await this.persistMetadata();
    this.publish();
    return { ok: true, summary: copySummary(this.summary), entry: copyEntry(nextEntry) };
  }

  /**
   * Legacy single-link save API: updates/replaces the primary discovery link while keeping
   * AssetStoreKit isolation intact.
   */
  async saveLink(rawLink: string): Promise<SaveOwnRelayDiscoveryResult> {
    if (this.entries.length <= 1) {
      const parsed = parseOwnRelayDiscoveryLink(rawLink);
      if (parsed === undefined) {
        return { ok: false, error: 'invalid_link' };
      }
      const nextEntry = buildEntry('default', parsed.url, parsed.pin ?? '', ownRelayKeyTail(parsed.accessKey), '', Date.now());
      if (nextEntry === null) {
        return { ok: false, error: 'invalid_link' };
      }
      const scope = this.scopeKey;
      const wrote = await this.writeAssetSecret(aliasForEntry('default', scope), parsed.accessKey);
      if (!wrote || scope !== this.scopeKey) {
        return { ok: false, error: 'storage' };
      }
      if (this.entries.length === 1 && this.entries[0].id !== 'default') {
        await this.removeAssetSecret(aliasForEntry(this.entries[0].id, this.scopeKey));
        if (scope !== this.scopeKey) return { ok: false, error: 'storage' };
      }
      this.entries = [nextEntry];
      this.summary = summaryFromEntries(this.entries);
      await this.persistMetadata();
      this.publish();
      return { ok: true, summary: copySummary(this.summary), entry: copyEntry(nextEntry) };
    }
    return this.addLink(rawLink);
  }

  /** Loads the isolated AssetStoreKit access key for one saved discovery entry ID. */
  async loadAccessKeyFor(id: string): Promise<string | null> {
    const matched = this.entries.find((item: OwnRelayDiscoveryEntry): boolean => item.id === id);
    if (matched === undefined) {
      return null;
    }
    const scope = this.scopeKey;
    const key = await this.readAssetSecret(aliasForEntry(id, scope));
    if (scope !== this.scopeKey || !this.entries.includes(matched)) return null;
    if (key !== null) {
      return key;
    }
    if (id === 'default' && scope === 'official') {
      const legacy = await this.readAssetSecret(ASSET_ALIAS);
      return scope === this.scopeKey && this.entries.includes(matched) ? legacy : null;
    }
    return null;
  }

  async loadAccessKey(): Promise<string | null> {
    if (this.entries.length === 0) {
      return null;
    }
    return this.loadAccessKeyFor(this.entries[0].id);
  }

  /** Removes one self-hosted relay discovery entry and its isolated AssetStoreKit access key. */
  async removeLink(id: string): Promise<void> {
    const matched = this.entries.find((item: OwnRelayDiscoveryEntry): boolean => item.id === id);
    if (matched === undefined) {
      return;
    }
    const scope = this.scopeKey;
    await this.removeAssetSecret(aliasForEntry(id, scope));
    if (scope !== this.scopeKey) return;
    if (id === 'default' && this.scopeKey === 'official') {
      await this.removeAssetSecret(ASSET_ALIAS);
      if (scope !== this.scopeKey) return;
    }
    const next: OwnRelayDiscoveryEntry[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i].id !== id) {
        next.push(this.entries[i]);
      }
    }
    this.entries = next;
    this.summary = summaryFromEntries(this.entries);
    await this.persistMetadata();
    this.publish();
  }

  async clearLink(): Promise<void> {
    const scope = this.scopeKey;
    const aliases = new Set<string>();
    if (this.scopeKey === 'official') {
      aliases.add(ASSET_ALIAS);
    } else {
      aliases.add(aliasForEntry('default', this.scopeKey));
    }
    for (let i = 0; i < this.entries.length; i++) {
      aliases.add(aliasForEntry(this.entries[i].id, this.scopeKey));
    }
    const list = Array.from(aliases);
    for (let i = 0; i < list.length; i++) {
      await this.removeAssetSecret(list[i]);
      if (scope !== this.scopeKey) return;
    }
    this.entries = [];
    this.summary = emptyOwnRelayDiscoverySummary();
    await this.persistMetadata();
    this.publish();
  }

  private async track(change: Promise<void>): Promise<void> {
    this.pending.add(change);
    try {
      await change;
    } finally {
      this.pending.delete(change);
    }
  }

  private async writeAssetSecret(alias: string, secret: string): Promise<boolean> {
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.ALIAS, utf8Encode(alias));
    attributes.set(asset.Tag.SECRET, utf8Encode(secret));
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    attributes.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    try {
      if (this.scopeKey === 'official') {
        await asset.add(attributes);
      } else {
        await this.track(asset.add(attributes));
      }
      return true;
    } catch {
      return false;
    }
  }

  private async readAssetSecret(alias: string): Promise<string | null> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, utf8Encode(alias));
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const rows: asset.AssetMap[] = await asset.query(query);
      if (rows.length === 0) {
        return null;
      }
      const secret = rows[0].get(asset.Tag.SECRET) as Uint8Array;
      if (secret === undefined || secret === null || secret.length === 0) {
        return null;
      }
      const key = utf8Decode(secret);
      return isOwnRelayAccessKey(key) ? key : null;
    } catch (error) {
      if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) {
        return null;
      }
      return null;
    }
  }

  private async removeAssetSecret(alias: string): Promise<boolean> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, utf8Encode(alias));
    try {
      if (this.scopeKey === 'official') await asset.remove(query);
      else await this.track(asset.remove(query));
      return true;
    } catch (error) {
      return (error as BusinessError).code === asset.ErrorCode.NOT_FOUND;
    }
  }

  private async persistMetadata(): Promise<void> {
    if (this.storage === undefined) {
      return;
    }
    try {
      const serialized: StoredDiscoveryRecord[] = [];
      for (let i = 0; i < this.entries.length; i++) {
        const item = this.entries[i];
        serialized.push({
          id: item.id,
          url: item.url,
          name: item.name,
          pin: item.pin,
          keyTail: item.keyTail,
          addedAt: item.addedAt,
        });
      }
      this.storage.putSync(KEY_ENTRIES, serialized.length > 0 ? JSON.stringify(serialized) : '');
      const primary = this.entries.length > 0 ? this.entries[0] : null;
      this.storage.putSync(KEY_URL, primary !== null ? primary.url : '');
      this.storage.putSync(KEY_PIN, primary !== null ? primary.pin : '');
      this.storage.putSync(KEY_TAIL, primary !== null ? primary.keyTail : '');
      if (this.scopeKey === 'official') await this.storage.flush();
      else await this.track(this.storage.flush());
    } catch {
      // Keys are safely stored in AssetStore; preference flush error only affects restart recovery.
    }
  }

  private readString(key: string): string {
    if (this.storage === undefined) {
      return '';
    }
    try {
      const value = this.storage.getSync(key, '');
      return typeof value === 'string' ? value.trim() : '';
    } catch {
      return '';
    }
  }

  private publish(): void {
    AppStorage.setOrCreate<OwnRelayDiscoverySummary>(OWN_RELAY_DISCOVERY_SUMMARY_KEY, copySummary(this.summary));
    AppStorage.setOrCreate<OwnRelayDiscoveryEntry[]>(OWN_RELAY_DISCOVERY_LIST_KEY, this.listEntries());
  }
}

export const ownRelayDiscoveryStore: OwnRelayDiscoveryStore = new OwnRelayDiscoveryStore();

export function initializeOwnRelayDiscovery(context: common.Context, scopeKey: string = 'official'): void {
  ownRelayDiscoveryStore.initialize(context, scopeKey);
}
