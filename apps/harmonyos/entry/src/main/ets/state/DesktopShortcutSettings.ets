import { readRemoteDesktopShortcuts, shareAccountOf, shortcutOS, shortcutsFor } from '@yuyu/kit';
import type { RemoteDesktopShortcut, RemoteDesktopShortcuts, ShortcutOS } from '@yuyu/kit';
import { accountSession } from './AccountState';
import type { AppStore } from './AppStore';
import type { HostWireEvent } from './LiveSessions';
import { desktopShortcutKey, loadStoredStringPref, saveAppearancePref } from './AppearancePrefs';
import { currentHostStorageScope } from './LiveHost';

interface DesktopSection {
  shortcuts?: RemoteDesktopShortcuts;
}

interface SettingsFile {
  remoteDesktop?: DesktopSection;
}

interface ShortcutEdit {
  patch: SettingsFile;
}

interface PhoneList {
  owner: string;
  shortcuts?: RemoteDesktopShortcuts;
}

interface PhoneShortcuts {
  pairing: string;
  lists: PhoneList[];
}

function phoneOwner(): string | undefined {
  const account = shareAccountOf(accountSession.state);
  return account.known ? account.id : undefined;
}

function section(value: Object | undefined | null): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readSettings(raw: Object | null | undefined): RemoteDesktopShortcuts | undefined {
  if (!section(raw)) throw new Error('Missing host settings');
  const desktop = (raw as SettingsFile).remoteDesktop;
  if (desktop !== undefined && !section(desktop)) throw new Error('Invalid desktop settings');
  if (desktop?.shortcuts === undefined) return undefined;
  if (!section(desktop.shortcuts)) throw new Error('Invalid shortcut settings');
  return readRemoteDesktopShortcuts(desktop.shortcuts);
}

// A read belongs to one connection. A settings notice never supplies its contents.
export class DesktopShortcutSettings {
  readonly os: ShortcutOS;
  private readonly store: AppStore;
  private readonly hostId: string;
  private readonly owner = phoneOwner();
  private readonly pairing: string;
  private readonly connection: number;
  private readonly key: string;
  private readonly changed: (items: RemoteDesktopShortcut[], local: boolean) => void;
  private readonly failed: (kind: string) => void;
  private readonly sameHost: () => boolean;
  private readonly writerKey: string;
  // A write already sent can outlive a network change. Only its completion crosses generations.
  private static readonly writers = new Map<string, Promise<boolean>>();
  private unsubscribe?: () => void;
  private closed = false;
  private revision = 0;
  private local?: boolean;
  private writing = false;
  private writeFailed = false;
  suspended = false;
  onBusy: (saving: boolean) => void = () => {};

  constructor(store: AppStore, hostId: string, platform: string,
    changed: (items: RemoteDesktopShortcut[], local: boolean) => void, failed: (kind: string) => void,
    sameHost: () => boolean = (): boolean => true) {
    this.os = shortcutOS(platform);
    this.store = store;
    this.hostId = hostId;
    this.pairing = store.hostPairingKey(hostId);
    this.connection = store.hostConnectionGeneration(hostId);
    this.key = desktopShortcutKey(currentHostStorageScope(), hostId, this.os);
    this.writerKey = JSON.stringify([this.key, this.owner, this.pairing]);
    this.sameHost = sameHost;
    this.changed = changed;
    this.failed = failed;
  }

  private connected(): boolean {
    return this.owner !== undefined && this.store.hostOnline(this.hostId) && this.sameConnection();
  }

  hasOwner(): boolean {
    return this.owner !== undefined;
  }

  sameConnection(): boolean {
    return phoneOwner() === this.owner && this.sameHost() &&
      this.store.hostConnectionGeneration(this.hostId) === this.connection &&
      this.store.hostPairingKey(this.hostId) === this.pairing;
  }

  private current(): boolean {
    return !this.closed && this.connected();
  }

  get ready(): boolean {
    return !this.suspended && !this.writing && this.local !== undefined && this.current();
  }

  // Retire reads when the app loses focus. The outstanding write still owns its reply.
  suspend(): void {
    this.suspended = true;
    this.revision++;
  }

  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    this.start();
  }

  start(): void {
    if (this.closed || this.suspended || this.writing) return;
    this.local = undefined;
    if (!this.current()) { this.failed('read'); return; }
    if (!this.unsubscribe) {
      this.unsubscribe = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
        // Every write ends with its own fresh read, including changes received before its reply.
        if (id === this.hostId && event.type === 'settings.changed' && this.current()) this.start();
      });
    }
    // Keep the save indicator until we know whether the list can be restored.
    if (!this.writeFailed) this.onBusy(false);
    void this.read(++this.revision);
  }

  private async read(revision: number): Promise<void> {
    const current = (): boolean => this.current() && revision === this.revision;
    const previous = DesktopShortcutSettings.writers.get(this.writerKey);
    if (previous) await previous;
    if (!current()) return;
    try {
      const reply = await this.store.requestHost(this.hostId, 'settings.get', null, undefined, current);
      if (current()) this.receive(readSettings(reply));
    } catch {
      if (current()) {
        this.writeFailed = false;
        this.failed('read');
      }
    }
  }

  private phoneLists(): PhoneShortcuts {
    try {
      const saved = JSON.parse(loadStoredStringPref(this.key, '{}')) as PhoneShortcuts;
      if (saved?.pairing === this.pairing && Array.isArray(saved.lists)) return saved;
    } catch { /* Only use lists with a matching pairing and owner. */ }
    return { pairing: this.pairing, lists: [] };
  }

  private receive(settings?: RemoteDesktopShortcuts): void {
    this.revision++;
    this.local = settings === undefined;
    if (this.local) {
      const saved = this.phoneLists().lists.find((list: PhoneList): boolean => list?.owner === this.owner);
      settings = readRemoteDesktopShortcuts(saved?.shortcuts);
    }
    if (this.writeFailed) {
      this.writeFailed = false;
      this.failed('write');
    }
    this.changed(shortcutsFor(settings, this.os), this.local);
  }

  private target(items: RemoteDesktopShortcut[]): RemoteDesktopShortcuts {
    const settings: RemoteDesktopShortcuts = {};
    if (this.os === 'mac') settings.mac = items;
    else settings.windows = items;
    return settings;
  }

  update(items: RemoteDesktopShortcut[], done?: (saved: boolean) => void): void {
    if (!this.ready) return;
    this.writing = true;
    const local = this.local === true;
    if (!local) this.onBusy(true);
    const writes = DesktopShortcutSettings.writers;
    const task = this.save(readRemoteDesktopShortcuts(this.target(items)));
    writes.set(this.writerKey, task);
    void task.then((ok: boolean): void => {
      if (writes.get(this.writerKey) === task) writes.delete(this.writerKey);
      this.writing = false;
      if (!this.current()) return;
      if (local) {
        this.receive(undefined);
        done?.(ok);
        return;
      }
      done?.(ok);
      if (!this.suspended) this.start();
    });
  }

  private async save(shortcuts: RemoteDesktopShortcuts): Promise<boolean> {
    try {
      if (this.local) {
        const saved = this.phoneLists();
        saved.lists = saved.lists.filter((list: PhoneList): boolean => list?.owner !== this.owner);
        saved.lists.push({ owner: this.owner!, shortcuts: shortcuts });
        if (!await saveAppearancePref(this.key, JSON.stringify(saved))) throw new Error('Cannot save shortcuts');
      } else {
        const edit: ShortcutEdit = { patch: { remoteDesktop: { shortcuts: shortcuts } } };
        await this.store.requestHost(this.hostId, 'settings.update', edit, undefined, () => this.connected());
      }
      return true;
    } catch {
      this.writeFailed = true;
      return false;
    }
  }

  close(): void {
    this.closed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
}
