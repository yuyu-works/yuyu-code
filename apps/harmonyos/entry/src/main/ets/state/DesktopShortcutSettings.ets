import { MAX_SHORTCUTS, readRemoteDesktopShortcuts, shareAccountOf, shortcutOS, shortcutsFor } from '@yuyu/kit';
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

interface ListEdit {
  kind: 'add' | 'remove' | 'move';
  item: RemoteDesktopShortcut;
  target?: string;
  after?: boolean;
}

function replay(base: RemoteDesktopShortcut[], edits: ListEdit[]): RemoteDesktopShortcut[] {
  const rows = base.slice();
  for (const edit of edits) {
    const index = rows.findIndex((row: RemoteDesktopShortcut): boolean => row.id === edit.item.id);
    if (edit.kind === 'add') {
      if (index < 0) rows.push(edit.item);
    } else if (index >= 0 && edit.kind === 'remove') {
      rows.splice(index, 1);
    } else if (index >= 0 && edit.kind === 'move') {
      const target = rows.findIndex((row: RemoteDesktopShortcut): boolean => row.id === edit.target);
      if (target < 0 || target === index) continue;
      const item = rows.splice(index, 1)[0];
      rows.splice(target - (index < target ? 1 : 0) + (edit.after ? 1 : 0), 0, item);
    }
  }
  return rows;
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
  private shown: RemoteDesktopShortcut[] = [];
  private pending: ListEdit[] = [];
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
    this.show(replay(this.confirmed, this.pending));
  }

  private show(items: RemoteDesktopShortcut[]): void {
    this.shown = items;
    if (this.current()) this.changed(items, this.local === true);
  }

  private target(items: RemoteDesktopShortcut[]): RemoteDesktopShortcuts {
    const settings: RemoteDesktopShortcuts = {};
    if (this.os === 'mac') settings.mac = items;
    else settings.windows = items;
    return settings;
  }

  update(items: RemoteDesktopShortcut[], before: RemoteDesktopShortcut[] = this.shown, moved?: string): void {
    if (this.local === undefined || !this.current()) return;
    const next = shortcutsFor(readRemoteDesktopShortcuts(this.target(items)), this.os);
    const edits: ListEdit[] = [];
    if (moved) {
      const from = before.findIndex((row: RemoteDesktopShortcut): boolean => row.id === moved);
      const to = next.findIndex((row: RemoteDesktopShortcut): boolean => row.id === moved);
      if (from < 0 || to < 0 || from === to || !before[to]) return;
      edits.push({ kind: 'move', item: before[from], target: before[to].id, after: from < to });
    } else {
      for (const row of before) {
        if (!next.some((item: RemoteDesktopShortcut): boolean => item.id === row.id)) edits.push({ kind: 'remove', item: row });
      }
      for (const row of next) {
        if (!before.some((item: RemoteDesktopShortcut): boolean => item.id === row.id)) edits.push({ kind: 'add', item: row });
      }
    }
    if (!edits.length) return;
    this.pending = this.pending.concat(edits);
    this.show(replay(this.shown, edits));
    if (!this.writing) void this.save(this.local);
  }

  private async save(local: boolean): Promise<void> {
    this.writing = true;
    while (this.pending.length && this.current()) {
      const items = replay(this.confirmed, this.pending);
      this.pending = [];
      const revision = this.revision;
      const shortcuts = this.target(items);
      try {
        if (items.length > MAX_SHORTCUTS) throw new Error('Shortcut list full');
        if (local) {
          const saved = this.phoneLists();
          saved.lists = saved.lists.filter((list: PhoneList): boolean => list?.owner !== this.owner);
          saved.lists.push({ owner: this.owner!, shortcuts: shortcuts });
          if (!await saveAppearancePref(this.key, JSON.stringify(saved))) throw new Error('Cannot save shortcuts');
        } else {
          const edit: ShortcutEdit = { patch: { remoteDesktop: { shortcuts: shortcuts } } };
          await this.store.requestHost(this.hostId, 'settings.update', edit, undefined, () => this.current(), 'noReplay');
        }
        if (revision === this.revision) this.confirmed = items;
      } catch {
        this.pending = [];
        if (this.current()) {
          this.show(this.confirmed);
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
    this.pending = [];
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
}
