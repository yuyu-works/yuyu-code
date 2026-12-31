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

interface SettingsChange {
  settings?: SettingsFile;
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

// One instance belongs to one desktop connection. A settings event can arrive
// before its RPC reply, in which case LiveSessions returns only an acknowledgement.
export class DesktopShortcutSettings {
  readonly os: ShortcutOS;
  private readonly store: AppStore;
  private readonly hostId: string;
  private readonly owner = phoneOwner();
  private readonly pairing: string;
  private readonly connection: number;
  private readonly key: string;
  private readonly changed: (items: RemoteDesktopShortcut[], local: boolean) => void;
  private readonly failed: () => void;
  private unsubscribe?: () => void;
  private closed = false;
  private revision = 0;
  private local?: boolean;
  private confirmed: RemoteDesktopShortcut[] = [];
  private pending?: RemoteDesktopShortcut[];
  private writing = false;
  private refresh = false;

  constructor(store: AppStore, hostId: string, platform: string,
    changed: (items: RemoteDesktopShortcut[], local: boolean) => void, failed: () => void) {
    this.os = shortcutOS(platform);
    this.store = store;
    this.hostId = hostId;
    this.pairing = store.hostPairingKey(hostId);
    this.connection = store.hostConnectionGeneration(hostId);
    this.key = desktopShortcutKey(currentHostStorageScope(), hostId, this.os);
    this.changed = changed;
    this.failed = failed;
  }

  private current(): boolean {
    return !this.closed && this.owner !== undefined && phoneOwner() === this.owner &&
      this.store.hostConnectionGeneration(this.hostId) === this.connection &&
      this.store.hostPairingKey(this.hostId) === this.pairing;
  }

  start(): void {
    if (!this.current()) return;
    if (!this.unsubscribe) {
      this.unsubscribe = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
        if (id !== this.hostId || event.type !== 'settings.changed' || !this.current()) return;
        // An echo of an earlier edit must not replace a newer edit on screen.
        if (this.writing) { this.refresh = true; return; }
        try {
          const settings = readSettings((event.raw as SettingsChange).settings);
          if (settings) { this.receive(settings); return; }
        } catch { /* Only a successful snapshot can establish local storage. */ }
        if (this.local !== true) void this.read();
      });
    }
    if (this.writing) this.refresh = true;
    else void this.read();
  }

  private async read(): Promise<void> {
    const revision = ++this.revision;
    const current = (): boolean => this.current() && revision === this.revision;
    try {
      let reply = await this.store.requestHost(this.hostId, 'settings.get', null, undefined, current);
      // An unrelated settings request may also have superseded this snapshot.
      if (reply === undefined && current()) {
        reply = await this.store.requestHost(this.hostId, 'settings.get', null, undefined, current);
      }
      if (current()) this.receive(readSettings(reply));
    } catch {
      if (current()) this.failed();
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
    this.confirmed = shortcutsFor(settings, this.os);
    this.changed(this.confirmed, this.local);
  }

  private target(items: RemoteDesktopShortcut[]): RemoteDesktopShortcuts {
    const settings: RemoteDesktopShortcuts = {};
    if (this.os === 'mac') settings.mac = items;
    else settings.windows = items;
    return settings;
  }

  update(items: RemoteDesktopShortcut[]): void {
    if (this.local === undefined || !this.current()) return;
    this.revision++;
    const next = shortcutsFor(readRemoteDesktopShortcuts(this.target(items)), this.os);
    this.pending = next;
    this.changed(next, this.local);
    if (!this.writing) void this.save(this.local);
  }

  private async save(local: boolean): Promise<void> {
    this.writing = true;
    // Each edit is a complete list. While a write is in flight only the newest
    // pending list needs to be sent, and the other OS is never in the patch.
    while (this.pending && this.current()) {
      const items = this.pending;
      this.pending = undefined;
      const shortcuts = this.target(items);
      try {
        if (local) {
          const saved = this.phoneLists();
          saved.lists = saved.lists.filter((list: PhoneList): boolean => list?.owner !== this.owner);
          saved.lists.push({ owner: this.owner!, shortcuts: shortcuts });
          if (!await saveAppearancePref(this.key, JSON.stringify(saved))) throw new Error('Cannot save shortcuts');
        } else {
          const edit: ShortcutEdit = { patch: { remoteDesktop: { shortcuts: shortcuts } } };
          await this.store.requestHost(this.hostId, 'settings.update', edit, undefined, () => this.current(), 'noReplay');
        }
        this.confirmed = items;
      } catch {
        if (this.current() && !this.pending) {
          this.changed(this.confirmed, local);
          this.failed();
        }
      }
    }
    this.writing = false;
    if (this.refresh && this.current()) {
      this.refresh = false;
      void this.read();
    }
  }

  close(): void {
    this.closed = true;
    this.pending = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
}
