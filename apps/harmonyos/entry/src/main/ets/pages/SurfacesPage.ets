// Merged `Terminals & devices` surface (D4, 1:1 parity with hi-fi `g6-live` & iOS PR #222 `SurfacesPage.swift`):
// - Unified horizontal tab bar of Terminals + open Mobile Devices using 3x3 TurnDots for active agent states.
// - Pinned `+` button opening Add menu (`New terminal` + `Devices on <Host>`).
// - Per-tab context menus (`Rename`, `Reference in conversation`, `Stop <Agent> using it` via `terminals.revokeAccess`,
//   `Restart`, `Close terminal` / `Disconnect` / `Shut down`).
// - Hosts `TerminalPage(embedded: true)` or `DeviceViewerPage(embedded: true)` plus inline Device Picker.

import {
  resolveTerminalTabState,
  terminalDisplayName,
  terminalNeedsCloseConfirm,
  terminalStartFolder,
  TerminalLockMachine,
  TERMINAL_FONT_SIZES,
  terminalFontSize,
} from '@yuyu/kit';
import type {
  MobileDeviceEnvironment,
  MobileDeviceInfo,
  SurfaceTabState,
  TerminalInfoFull,
} from '@yuyu/kit';
import { terminalPageText } from '../yuyu/YuyuProjectToolsText';
import { YuyuBrowserTabs } from '../yuyu/YuyuBrowserTabs';
import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import {
  APPEARANCE_KEY_TERMINAL_LEFT, APPEARANCE_KEY_TERMINAL_SIZE, loadStoredNumberPref, writeAppearancePref,
} from '../state/AppearancePrefs';
import { AuthAttemptOutcome, hasNoDeviceAuth } from '../state/SecurityLockModel';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot, securityLock } from '../state/SecurityLockStore';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import { deviceOpenMatches, parseMobileDeviceWireEvent } from '../state/MobileDeviceProtocol';
import {
  buildTerminalsRevokeAccessParams,
  parseTerminalWireEvent,
  terminalWriteUnconfirmed,
  terminalWriteUnsent,
  terminalsOfSession,
  withTerminalInfo,
} from '../state/TerminalProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { devicePreviewText } from '../yuyu/YuyuDeviceText';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import type { TerminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  deviceDisconnectLabel,
  formatLiveCopy,
  SurfaceTabPill,
  TerminalKillConfirmSheet,
} from '../components/LiveSurfaceParts';
import { TurnDots } from '../components/TurnDots';
import { DeviceViewerPage } from './DeviceViewerPage';
import { TerminalPage } from './TerminalPage';
import { backSteps } from '../state/BackSteps';
import { BackArrow } from '../components/BackStep';

export type SurfacesFocusHint = 'auto' | 'terminal' | 'device';
type SelectedSurfaceKind = 'none' | 'terminal' | 'device' | 'picker';

export interface FileTerminalRequest {
  folder: string;
  current: () => boolean;
  started: boolean;
}

let surfacesDeviceWatchSeq: number = 0;
// Keep the departure across pages even if the synchronous preferences write failed.
let terminalLeftAt: number = 0;
// A new route may list the same computer before the previous route's create has reached it.
const openingTerminals: Map<string, Promise<void>> = new Map();
const unconfirmedCreates: Set<string> = new Set();

function rawIdFromFullSession(fullSessionId: string): string {
  const idx = fullSessionId.indexOf('/');
  return idx >= 0 ? fullSessionId.slice(idx + 1) : fullSessionId;
}

@Component
export struct SurfacesPage {
  @ObjectLink store: AppStore;
  @Prop @Watch('onHostChanged') hostId: string = '';
  @Prop @Watch('onHostChanged') sessionId: string = '';
  @Prop initialDeviceId: string = '';
  @Prop @Watch('onHostChanged') projectPath: string = '';
  @Prop terminalOnly: boolean = false;
  fileTerminal?: FileTerminalRequest;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('syncTerminalLock') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) inactive: boolean = false;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('securityChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  onRemoteAccess?: () => void;
  @Prop initialFocus: SurfacesFocusHint = 'auto';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  /** Opened from a Bot chat: only what belongs to that chat, not all that is open in its folder. */
  @Prop botChat: boolean = false;
  onClose?: () => void;
  onReferenceInConversation?: (text: string) => void;

  @State @Watch('syncDeviceListWatch') private loading: boolean = true;
  @State private busy: boolean = false;
  @State private terminals: TerminalInfoFull[] = [];
  @State private unreadTerminals: string[] = [];
  private tabScroller: ListScroller = new ListScroller();
  private tabScrollTimer: number = -1;
  @State private devices: MobileDeviceInfo[] = [];
  @State private deviceLoad: 'loading' | 'failed' | 'ready' = 'loading';
  @State private environment: MobileDeviceEnvironment | null = null;
  @State @Watch('selectionChanged') private selectedKind: SelectedSurfaceKind = 'none';
  @State private selectedId: string = '';
  @State private tabRevision: number = 0;
  @State @Watch('syncDeviceListWatch') private openingDeviceId: string = '';
  @State private renamingTerminalId: string = '';
  @State private renameDraft: string = '';
  @State private renameSheetOpen: boolean = false;
  @State private killConfirmTerminalId: string = '';
  @State private killConfirmOpen: boolean = false;
  @State @Watch('syncDeviceListWatch') private addSheetOpen: boolean = false;
  private deviceRevision: number = 0;
  private deviceOpenAttempt: number = 0;
  private pageGeneration: number = 0;
  private changingTarget: boolean = false;
  private deviceListWatchToken: string = '';
  private watchedHostId: string = '';
  private isOnScreen: boolean = false;
  private unsubConnection: (() => void) | null = null;
  private reloadVersion: number = 0;
  private firstHandled: boolean = false;
  private checkingWrite: boolean = false;
  private pendingChanges: Map<string, TerminalInfoFull | null> = new Map();
  private lockMachine: TerminalLockMachine = new TerminalLockMachine();
  private terminalPresent: boolean = false;
  @State private locked: boolean = false;
  @State private unlockError: string = '';
  @State private fontSheetOpen: boolean = false;
  @State private fontSize: number = 12;
  @State private listReady: boolean = false;
  @State private home: string | undefined = undefined;
  @State private keptFolder: string | undefined = undefined;
  @State private loadError: string = '';
  private unsub: HostEventUnsubscribe | null = null;

  aboutToAppear(): void {
    surfacesDeviceWatchSeq += 1;
    this.deviceListWatchToken = `surfaces-device-list-${surfacesDeviceWatchSeq}`;
    this.isOnScreen = true;
    this.changingTarget = false;
    this.fontSize = terminalFontSize(loadStoredNumberPref(APPEARANCE_KEY_TERMINAL_SIZE, 12));
    if (this.terminalOnly) {
      this.unsubConnection = this.store.onHostConnectionChange((id: string): void => {
        if (id === this.hostId || id.length === 0) void this.reloadTerminals();
      });
    } else if (this.embedded) {
      this.unsubConnection = this.store.onHostConnectionChange((id: string): void => {
        if (id === this.hostId || !id) this.refreshBrowserTabs();
      });
    }
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      this.handleHostEvent(ev);
    });
    this.syncDeviceListWatch('appear');
    void this.reloadAll(true);
  }

  aboutToDisappear(): void {
    clearTimeout(this.tabScrollTimer);
    this.pageGeneration++;
    this.isOnScreen = false;
    this.reloadVersion++;
    this.syncTerminalLock();
    this.unsubConnection?.();
    this.unsubConnection = null;
    this.releaseDeviceListWatch();
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
  }

  onHostChanged(): void {
    if (!this.isOnScreen) return;
    const generation = ++this.pageGeneration;
    this.reloadVersion++;
    this.deviceRevision++;
    this.changingTarget = true;
    this.loading = true;
    this.listReady = false;
    this.pendingChanges.clear();
    this.devices = [];
    this.deviceLoad = 'loading';
    this.environment = null;
    this.openingDeviceId = '';
    this.renamingTerminalId = '';
    this.renameDraft = '';
    this.renameSheetOpen = false;
    this.killConfirmTerminalId = '';
    this.killConfirmOpen = false;
    this.addSheetOpen = false;
    this.fontSheetOpen = false;
    this.firstHandled = false;
    this.checkingWrite = false;
    this.loadError = '';
    this.keptFolder = undefined;
    this.home = undefined;
    this.terminals = [];
    this.unreadTerminals = [];
    this.selectedKind = 'none';
    this.selectedId = '';
    this.busy = false;
    this.syncTerminalLock();
    // ArkUI assigns session, project and computer separately within one workbench update.
    void Promise.resolve().then((): void => {
      if (!this.isOnScreen || generation !== this.pageGeneration) return;
      this.changingTarget = false;
      this.syncDeviceListWatch('hostId');
      void this.reloadAll(true);
    });
  }

  private terminalAllowed(): boolean {
    return this.store.hostById(this.hostId)?.terminalAllowed === true;
  }

  private appLocked(): boolean {
    const state = securityLock.snapshot();
    return !state.loaded || state.locked || state.authenticating;
  }

  private rememberDeparture(leftAt: number): void {
    terminalLeftAt = leftAt;
    writeAppearancePref(APPEARANCE_KEY_TERMINAL_LEFT, leftAt);
  }

  syncTerminalLock(): void {
    const visible = this.isOnScreen && !this.changingTarget && this.foreground && (this.terminalOnly
      ? this.terminalAllowed() && this.store.hostOnline(this.hostId) : this.selectedKind === 'terminal');
    if (visible === this.terminalPresent) return;
    this.terminalPresent = visible;
    this.unlockError = '';
    if (!visible) {
      this.lockMachine.onBackground();
      this.rememberDeparture(this.lockMachine.leftAt ?? Date.now());
      this.locked = true;
      this.addSheetOpen = false;
      this.renameSheetOpen = false;
      this.killConfirmOpen = false;
      this.fontSheetOpen = false;
      return;
    }
    const stored = loadStoredNumberPref(APPEARANCE_KEY_TERMINAL_LEFT, 0) || terminalLeftAt;
    this.lockMachine = new TerminalLockMachine(stored > 0 ? stored : null);
    this.locked = this.lockMachine.onForeground();
    if (!this.locked && stored > 0) this.rememberDeparture(0);
    securityLock.lockIfDue();
    this.securityChanged();
  }

  securityChanged(): void {
    if (!this.terminalPresent || this.appLocked()) return;
    if (this.locked) void this.unlockTerminal(true);
    else this.openFirst();
  }

  private async unlockTerminal(automatic: boolean): Promise<void> {
    const machine = this.lockMachine;
    const attempt = machine.beginUnlock(automatic, this.appLocked());
    if (attempt === undefined) return;
    this.unlockError = '';
    const result = await securityLock.confirmIdentity(this.copy().terminalLocked, false)
      .catch((): AuthAttemptOutcome => 'error');
    if (machine !== this.lockMachine || !this.terminalPresent) return;
    const state = securityLock.snapshot();
    const noCredential = result === 'notEnrolled' && hasNoDeviceAuth(state.capability);
    const confirmed = !this.appLocked() && (result === 'success' || noCredential);
    if (!machine.finishUnlock(attempt, confirmed)) return;
    this.locked = machine.locked;
    if (this.locked) {
      const text = terminalPageText(this.language);
      this.unlockError = result === 'canceled' ? text.authCanceled : text.authFailed;
      return;
    }
    this.rememberDeparture(0);
    this.openFirst();
  }

  private watchesDeviceList(): boolean {
    if (this.terminalOnly) return false;
    if (this.addSheetOpen || this.openingDeviceId.length > 0) return true;
    if (this.loading) return this.initialFocus === 'device';
    return this.selectedKind === 'device' || this.selectedKind === 'picker' || this.selectedKind === 'none';
  }

  private releaseDeviceListWatch(): void {
    if (this.watchedHostId.length > 0 && this.deviceListWatchToken.length > 0) {
      this.store.releaseDeviceListWatch(this.watchedHostId, this.deviceListWatchToken);
      this.watchedHostId = '';
    }
  }

  selectionChanged(): void {
    this.syncTerminalLock();
    this.syncDeviceListWatch('selectedKind');
  }

  private selectTab(kind: 'terminal' | 'device', id: string): void {
    if (this.selectedKind !== kind || this.selectedId !== id) this.tabRevision++;
    this.selectedKind = kind;
    this.selectedId = id;
    if (this.openingDeviceId) {
      this.deviceOpenAttempt++;
      this.openingDeviceId = '';
    }
    if (kind === 'terminal' && this.unreadTerminals.includes(id)) {
      this.unreadTerminals = this.unreadTerminals.filter((item: string): boolean => item !== id);
    }
    // A newly opened tab needs to be in the list before it can scroll into view.
    clearTimeout(this.tabScrollTimer);
    this.tabScrollTimer = setTimeout((): void => {
      if (!this.isOnScreen || this.selectedKind !== kind || this.selectedId !== id) return;
      const index = kind === 'terminal'
        ? this.terminals.findIndex((term: TerminalInfoFull): boolean => term.id === id)
        : this.openDevices().findIndex((device: MobileDeviceInfo): boolean => device.id === id);
      if (index < 0) return;
      const offset = kind === 'device' ? this.terminals.length : 0;
      this.tabScroller.scrollToIndex(offset + index, !this.store.reduceMotion, ScrollAlign.AUTO);
    }, 16);
  }

  private replaceTerminals(list: TerminalInfoFull[]): void {
    this.terminals = list;
    if (this.unreadTerminals.length > 0) {
      this.unreadTerminals = this.unreadTerminals.filter((id: string): boolean =>
        list.some((term: TerminalInfoFull): boolean => term.id === id));
    }
  }

  syncDeviceListWatch(changedProperty?: string): void {
    if (this.changingTarget) return;
    const shouldWatch = this.isOnScreen && this.hostId.length > 0 && this.watchesDeviceList();
    if (!shouldWatch) {
      this.releaseDeviceListWatch();
      return;
    }
    if (this.watchedHostId.length > 0 && this.watchedHostId !== this.hostId) {
      this.releaseDeviceListWatch();
    }
    if (this.watchedHostId !== this.hostId) {
      this.watchedHostId = this.hostId;
      this.store.retainDeviceListWatch(this.hostId, this.deviceListWatchToken);
      if (!this.loading && changedProperty !== 'loading' && changedProperty !== 'appear' && changedProperty !== 'hostId') {
        void this.refreshDevicesList();
      }
    }
  }

  private async refreshDevicesList(): Promise<void> {
    const revision = ++this.deviceRevision;
    const host = this.hostId;
    if (!host) return;
    this.deviceLoad = 'loading';
    const list = await this.store.listMobileDevicesFull(host).catch((): null => null);
    if (!this.isOnScreen || revision !== this.deviceRevision || this.hostId !== host) return;
    if (list !== null) this.devices = list;
    this.deviceLoad = list === null ? 'failed' : 'ready';
  }

  private async retryDevices(): Promise<void> {
    const focus = !this.addSheetOpen && this.selectedKind === 'picker' && this.initialFocus === 'device';
    const generation = this.pageGeneration;
    await this.refreshDevicesList();
    if (focus && this.isOnScreen && this.pageGeneration === generation && this.selectedKind === 'picker' &&
      this.deviceLoad === 'ready' && !this.openingDeviceId) this.pickDefaultSelection();
  }

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
  }

  private rawSessionId(): string {
    if (this.sessionId.includes('/') && !this.sessionId.startsWith(this.hostId + '/')) return '';
    return rawIdFromFullSession(this.sessionId);
  }

  private browserSession(): boolean {
    return this.embedded && !this.terminalOnly && !this.changingTarget && this.hostId.length > 0 &&
      this.sessionId.startsWith(this.hostId + '/') && this.rawSessionId().length > 0;
  }

  private refreshBrowserTabs(): void {
    if (this.isOnScreen && this.browserSession() && this.store.hostOnline(this.hostId)) {
      void this.store.refreshBrowserTabs(this.sessionId);
    }
  }

  private hasBrowserTabs(): boolean {
    return this.browserSession() && this.foreground && !this.security.locked &&
      this.store.browserTabsForSession(this.sessionId).length > 0;
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'Host');
  }

  private agentName(): string {
    const summary = this.sessionId.length > 0 ? this.store.findSession(this.sessionId) : undefined;
    if (summary !== undefined && summary.agentName.length > 0) return summary.agentName;
    return this.language === 'zh-CN' ? '智能体' : 'Agent';
  }

  private openDevices(): MobileDeviceInfo[] {
    const rawSid = this.rawSessionId();
    return this.devices.filter((d: MobileDeviceInfo): boolean => rawSid.length > 0 && d.sessionId === rawSid);
  }

  private pickerDevices(): MobileDeviceInfo[] {
    const session = this.rawSessionId();
    return this.devices.filter((d: MobileDeviceInfo): boolean => !d.sessionId || d.sessionId === session);
  }

  private pickerKey(dev: MobileDeviceInfo): string {
    return JSON.stringify([dev.id, dev.state, dev.sessionId ?? '', dev.name, dev.platform, dev.kind, dev.osVersion ?? '']);
  }

  private availableToAddDevices(): MobileDeviceInfo[] {
    return this.devices.filter((d: MobileDeviceInfo): boolean => !d.sessionId);
  }

  private selectedTerminal(): TerminalInfoFull | null {
    if (this.selectedKind !== 'terminal') return null;
    return this.terminals.find((t: TerminalInfoFull): boolean => t.id === this.selectedId) ?? null;
  }

  private selectedDevice(): MobileDeviceInfo | null {
    if (this.selectedKind !== 'device') return null;
    if (this.selectedId === this.openingDeviceId) return null;
    return this.openDevices().find((d: MobileDeviceInfo): boolean => d.id === this.selectedId) ?? null;
  }

  private deviceTabState(d: MobileDeviceInfo, selected: boolean): SurfaceTabState {
    if (d.operator !== undefined) {
      return d.operator.user ? 'you' : 'agent';
    }
    return selected ? 'on' : 'plain';
  }

  private handleHostEvent(ev: HostWireEvent): void {
    if (this.changingTarget) return;
    const tEv = parseTerminalWireEvent(ev.type, ev.raw);
    if (tEv !== null) {
      if (tEv.kind === 'terminal.allowed') {
        if (tEv.allowed === false) {
          this.reloadVersion++;
          this.loading = false;
          this.listReady = false;
          this.replaceTerminals([]);
          this.killConfirmOpen = false;
          this.killConfirmTerminalId = '';
          if (this.terminalOnly || this.selectedKind === 'terminal') {
            this.selectedKind = 'none';
            this.store.showToast(this.copy().terminalTurnedOff);
            if (this.terminalOnly) this.onClose?.();
          }
        } else if (this.terminalOnly) {
          void this.reloadTerminals();
        }
        return;
      }
      if ((this.botChat || this.terminalOnly) && !this.terminalAllowed()) return;
      if (tEv.kind === 'terminal.data' && tEv.id !== undefined && tEv.data) {
        const id = tEv.id;
        if ((this.selectedKind !== 'terminal' || this.selectedId !== id) && !this.unreadTerminals.includes(id) &&
          this.terminals.some((term: TerminalInfoFull): boolean => term.id === id)) {
          this.unreadTerminals = this.unreadTerminals.concat([id]);
        }
      } else if (tEv.kind === 'terminal.info' && tEv.info !== undefined) {
        const info = tEv.info;
        if (this.terminalOnly && this.projectPath.length > 0 && info.projectPath !== this.projectPath) return;
        if (this.terminalOnly && !this.listReady) this.pendingChanges.set(info.id, info);
        const changed = withTerminalInfo(this.terminals, info, this.botChat ? this.rawSessionId() : null);
        this.replaceTerminals(this.botChat ? terminalsOfSession(changed, this.rawSessionId()) : changed);
        if (this.botChat && !this.terminals.some((term: TerminalInfoFull): boolean => term.id === info.id)) {
          if (this.killConfirmTerminalId === info.id) {
            this.killConfirmOpen = false;
            this.killConfirmTerminalId = '';
          }
          if (this.selectedKind === 'terminal' && this.selectedId === info.id) this.pickDefaultSelection();
          return;
        }
        // The first one of the chat takes the place of the words that there is none.
        if (this.botChat && !this.loading && this.selectedKind === 'none') this.pickDefaultSelection();
        if (this.terminalOnly) {
          if (!this.fileTerminal) this.firstHandled = true;
          if (this.selectedKind === 'none') this.pickDefaultSelection();
        }
      } else if (tEv.kind === 'terminal.removed' && tEv.id !== undefined) {
        if (this.terminalOnly && !this.listReady) this.pendingChanges.set(tEv.id, null);
        this.replaceTerminals(this.terminals.filter((t: TerminalInfoFull): boolean => t.id !== tEv.id));
        if (this.killConfirmTerminalId === tEv.id) {
          this.killConfirmOpen = false;
          this.killConfirmTerminalId = '';
        }
        if (this.selectedKind === 'terminal' && this.selectedId === tEv.id) {
          this.pickDefaultSelection();
        }
      } else if (tEv.kind === 'terminals.restarted') {
        void this.reloadAll(false);
      }
      return;
    }
    if (this.terminalOnly) return;
    const dEv = parseMobileDeviceWireEvent(ev.type, ev.raw);
    if (dEv !== null) {
      if (dEv.kind === 'devices.changed' && dEv.devices !== undefined) {
        this.deviceRevision++;
        this.devices = dEv.devices;
        this.deviceLoad = 'ready';
        if (this.selectedKind === 'device' && this.selectedId !== this.openingDeviceId && !this.selectedDevice()) {
          this.selectedKind = 'picker';
          this.store.showToast(devicePreviewText(this.language).previewReleased);
        }
      } else if (dEv.kind === 'devices.restarted') {
        void this.refreshDevicesList();
      } else if (dEv.kind === 'device.opened' && dEv.deviceId !== undefined) {
        void this.reloadAll(false);
      }
    }
  }

  private startFolder(): string | undefined {
    if (this.projectPath.length > 0) return this.projectPath;
    return terminalStartFolder(this.home, this.store.projectsForHost(this.hostId), this.keptFolder);
  }

  private writeUnconfirmed(): void {
    this.firstHandled = true;
    this.listReady = false;
    this.checkingWrite = true;
    this.store.showToast(terminalPageText(this.language).unconfirmed);
    void this.reloadAll(false);
  }

  private terminalListReady(): void {
    if (unconfirmedCreates.delete(this.hostId)) {
      this.firstHandled = true;
      if (!this.checkingWrite) this.store.showToast(terminalPageText(this.language).unconfirmed);
    }
    this.checkingWrite = false;
    this.listReady = true;
  }

  private openFirst(): void {
    if (!this.terminalOnly || this.firstHandled || !this.listReady || this.busy || this.locked ||
      !this.terminalPresent || this.appLocked() || !this.terminalAllowed() || !this.store.hostOnline(this.hostId)) return;
    // A file row requests a new tab even when the project already has terminals.
    // Consume it once, after unlock, including across reconnects and sheet rebuilds.
    const request = this.fileTerminal;
    if (request !== undefined) {
      this.firstHandled = true;
      if (!request.started && request.current()) {
        request.started = true;
        void this.createNewTerminal(request);
      }
      return;
    }
    if (this.terminals.length > 0) {
      this.firstHandled = true;
      return;
    }
    if (this.startFolder()) void this.createNewTerminal();
  }

  private async reloadTerminals(): Promise<void> {
    if (this.changingTarget) return;
    const version = ++this.reloadVersion;
    const host = this.hostId;
    const project = this.projectPath;
    this.listReady = false;
    this.loadError = '';
    this.syncTerminalLock();
    if (!this.terminalAllowed() || !this.store.hostOnline(host)) {
      this.loading = false;
      return;
    }
    this.loading = this.terminals.length === 0;
    this.pendingChanges.clear();
    try {
      const opening = openingTerminals.get(host);
      if (opening !== undefined) {
        await opening;
        if (version !== this.reloadVersion || !this.isOnScreen || !this.store.hostOnline(host) || !this.terminalAllowed()) return;
      }
      const results = await Promise.all([
        this.store.listTerminalsFull(host, project || undefined),
        project ? Promise.resolve(undefined) : this.store.terminalHomeFolder(host),
        !project && !this.store.projectsLoadedHosts[host] ? this.store.refreshHostProjects(host) : Promise.resolve(),
      ]);
      if (version !== this.reloadVersion || !this.isOnScreen || !this.store.hostOnline(host) || !this.terminalAllowed()) return;
      const list = results[0].filter((item: TerminalInfoFull): boolean => !this.pendingChanges.has(item.id));
      this.pendingChanges.forEach((info: TerminalInfoFull | null): void => {
        if (info !== null) list.push(info);
      });
      this.replaceTerminals(list);
      this.home = results[1];
      this.keptFolder = this.startFolder();
      if (this.selectedTerminal() === null) this.pickDefaultSelection();
      if (!this.fileTerminal && this.terminals.length > 0) this.firstHandled = true;
      this.terminalListReady();
      this.openFirst();
    } catch (err) {
      if (version === this.reloadVersion) {
        this.loadError = terminalWriteUnconfirmed(err) ? terminalPageText(this.language).unconfirmed
          : (err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (version === this.reloadVersion) {
        this.pendingChanges.clear();
        this.loading = false;
      }
    }
  }

  async reloadAll(applyInitialFocus: boolean): Promise<void> {
    if (this.changingTarget) return;
    if (this.terminalOnly) return this.reloadTerminals();
    if (applyInitialFocus) this.refreshBrowserTabs();
    const version = ++this.reloadVersion;
    if (this.hostId.length === 0) {
      this.loading = false;
      return;
    }
    if (applyInitialFocus) this.loading = true;
    this.loadError = '';
    const generation = this.pageGeneration;
    try {
      const opening = openingTerminals.get(this.hostId);
      if (opening !== undefined) {
        await opening;
        if (version !== this.reloadVersion || !this.isOnScreen) return;
      }
      const results = await Promise.all([
        this.store.listTerminalsFull(
          this.hostId,
          this.projectPath.length > 0 && !this.botChat ? this.projectPath : undefined,
        ).catch((): null => null),
        this.refreshDevicesList(),
        this.store.fetchDevicesEnvironment(this.hostId)
          .catch((): MobileDeviceEnvironment | null => null),
      ]);
      if (generation !== this.pageGeneration) return;
      if (version !== this.reloadVersion) return;
      if (results[0] === null && (this.checkingWrite || unconfirmedCreates.has(this.hostId))) {
        this.loadError = terminalPageText(this.language).unconfirmed;
        return;
      }
      const list = results[0] ?? [];
      this.replaceTerminals(this.botChat
        ? (this.terminalAllowed() ? terminalsOfSession(list, this.rawSessionId()) : []) : list);
      this.terminalListReady();
      this.environment = results[2];
      if (applyInitialFocus || this.selectedKind === 'none') {
        this.pickDefaultSelection();
      }
      this.syncTerminalLock();
    } finally {
      if (generation === this.pageGeneration && version === this.reloadVersion) this.loading = false;
    }
  }

  private pickDefaultSelection(): void {
    const openedDevs = this.openDevices();
    if (this.initialFocus === 'device') {
      const target = this.initialDeviceId.length > 0
        ? openedDevs.find((d: MobileDeviceInfo): boolean => d.id === this.initialDeviceId) : openedDevs[0];
      if (target && this.deviceLoad === 'ready') {
        this.selectTab('device', target.id);
      } else {
        if (this.initialDeviceId && this.deviceLoad === 'ready') this.store.showToast(devicePreviewText(this.language).refreshOwner);
        this.selectedKind = 'picker';
        this.selectedId = '';
      }
      return;
    }
    if (this.initialFocus === 'terminal') {
      if (this.terminals.length > 0) {
        this.selectTab('terminal', this.terminals[0].id);
        return;
      }
      if (this.botChat) {
        this.selectedKind = 'none';
        this.selectedId = '';
        return;
      }
    }
    // Auto: prefer an agent-driven surface first, then first terminal, then first open device
    const activeTerm = this.terminals.find((t: TerminalInfoFull): boolean => t.control?.kind === 'agent');
    if (activeTerm !== undefined) {
      this.selectTab('terminal', activeTerm.id);
      return;
    }
    const activeDev = openedDevs.find((d: MobileDeviceInfo): boolean => d.operator !== undefined && !d.operator.user);
    if (activeDev !== undefined) {
      this.selectTab('device', activeDev.id);
      return;
    }
    if (this.terminals.length > 0) {
      this.selectTab('terminal', this.terminals[0].id);
    } else if (openedDevs.length > 0) {
      this.selectTab('device', openedDevs[0].id);
    } else {
      this.selectedKind = 'none';
      this.selectedId = '';
    }
  }

  private async createNewTerminal(request?: FileTerminalRequest): Promise<void> {
    if (this.botChat && this.rawSessionId().length === 0) return;
    if (this.busy || !this.listReady || !this.isOnScreen || !this.foreground || this.appLocked()) return;
    if (!this.terminalAllowed() || !this.store.hostOnline(this.hostId)) return;
    if (this.locked && (this.terminalOnly || this.selectedKind === 'terminal')) return;
    const host = this.hostId;
    if (openingTerminals.has(host)) {
      void this.reloadAll(false);
      return;
    }
    const opening = this.startTerminal(host, request);
    openingTerminals.set(host, opening);
    try {
      await opening;
    } finally {
      openingTerminals.delete(host);
    }
  }

  private async startTerminal(host: string, request?: FileTerminalRequest): Promise<void> {
    const project = this.projectPath;
    const folder = this.terminalOnly ? this.startFolder() : project;
    if (!folder) return;
    const session = this.sessionId;
    const generation = this.pageGeneration;
    const lock = this.lockMachine;
    const samePage = (): boolean => generation === this.pageGeneration && this.isOnScreen &&
      this.hostId === host && this.projectPath === project && this.sessionId === session;
    const current = (): boolean => samePage() && (request === undefined || request.current());
    const canSend = (): boolean => current() && this.foreground && !this.appLocked() && !this.locked &&
      lock === this.lockMachine && this.terminalAllowed() && this.store.hostOnline(host) && this.startFolder() === folder;
    this.firstHandled = true;
    this.busy = true;
    this.addSheetOpen = false;
    try {
      const created = await this.store.terminalCreate(
        host,
        folder,
        80,
        24,
        this.rawSessionId().length > 0 ? this.rawSessionId() : undefined,
        canSend,
        request?.folder || undefined,
      );
      if (!current()) return;
      if (created !== null) {
        if (this.botChat && (!this.terminalAllowed() || terminalsOfSession([created], this.rawSessionId()).length === 0)) {
          await this.reloadAll(false);
          return;
        }
        if (this.terminalOnly && !this.listReady) this.pendingChanges.set(created.id, created);
        const exists = this.terminals.some((t: TerminalInfoFull): boolean => t.id === created.id);
        if (!exists) this.terminals = this.terminals.concat([created]);
        this.selectTab('terminal', created.id);
      }
    } catch (err) {
      if (terminalWriteUnconfirmed(err)) {
        // The page can disappear while its follow-up read is still pending.
        unconfirmedCreates.add(host);
        if (current()) this.writeUnconfirmed();
      } else if (current()) {
        this.store.showToast(terminalWriteUnsent(err) ? terminalPageText(this.language).notSent
          : (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      if (samePage()) this.busy = false;
    }
  }

  private async openDeviceSurface(row: MobileDeviceInfo): Promise<void> {
    const device = this.devices.find((d: MobileDeviceInfo): boolean => d.id === row.id);
    if (!device) return;
    const host = this.hostId;
    const session = this.rawSessionId();
    if (!session || !host || this.openingDeviceId || !this.isOnScreen || device.state === 'unavailable' ||
      (this.sessionId.includes('/') && !this.sessionId.startsWith(host + '/')) ||
      (device.sessionId && device.sessionId !== session)) return;
    const generation = this.pageGeneration;
    const attempt = this.deviceOpenAttempt;
    const allowed = this.store.deviceActionGuard(host);
    const current = (): boolean => {
      if (generation !== this.pageGeneration || attempt !== this.deviceOpenAttempt || !this.isOnScreen ||
        this.changingTarget || this.hostId !== host || this.rawSessionId() !== session ||
        !this.foreground || this.inactive || !allowed()) return false;
      const owner = this.store.findSession(host + '/' + session);
      return owner !== undefined && owner.hostId === host && !owner.archivedAt;
    };
    if (!current()) return;
    this.openingDeviceId = device.id;
    try {
      await this.refreshDevicesList();
      if (!current() || this.deviceLoad !== 'ready') return;
      this.addSheetOpen = false;
      const latest = this.devices.find((d: MobileDeviceInfo): boolean => d.id === device.id);
      if (!latest || latest.state === 'unavailable' || (latest.sessionId && latest.sessionId !== session)) {
        this.store.showToast(devicePreviewText(this.language).refreshOwner);
        return;
      }
      const canOpen = (): boolean => current() && this.deviceLoad === 'ready' && this.openingDeviceId === device.id &&
        this.devices.some((d: MobileDeviceInfo): boolean =>
          d.id === device.id && d.sessionId === latest.sessionId && d.state !== 'unavailable');
      const before = this.devices;
      const opened = latest.sessionId === session && latest.state !== 'shutdown'
        ? latest : await this.store.deviceOpen(host, device.id, session, canOpen);
      if (!current()) return;
      if (!opened || !deviceOpenMatches(latest, opened, session, this.devices, before !== this.devices)) {
        this.store.showToast(devicePreviewText(this.language).refreshOwner);
        return;
      }
      if (before === this.devices) {
        this.deviceRevision++;
        this.deviceLoad = 'ready';
        this.devices = this.devices.filter((d: MobileDeviceInfo): boolean =>
          d.id !== device.id && d.id !== opened.id).concat([opened]);
      }
      this.selectTab('device', opened.id);
    } catch (err) {
      if (current()) this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === this.pageGeneration && attempt === this.deviceOpenAttempt) this.openingDeviceId = '';
    }
  }

  private async revokeAgentTerminalAccess(term: TerminalInfoFull): Promise<void> {
    const rawSid = this.rawSessionId();
    if (rawSid.length === 0) {
      this.store.showToast(terminalPageText(this.language).revokeFailed);
      return;
    }
    const generation = this.pageGeneration;
    try {
      await this.store.requestHost(
        this.hostId,
        'terminals.revokeAccess',
        buildTerminalsRevokeAccessParams(rawSid, term.id),
      );
      if (generation !== this.pageGeneration) return;
      this.store.showToast(formatLiveCopy(this.copy().stopAgentUsingIt, 'agent', this.agentName()));
    } catch {
      if (generation !== this.pageGeneration) return;
      this.store.showToast(terminalPageText(this.language).revokeFailed);
      return;
    }
    await this.reloadAll(false);
  }

  private async submitRenameTerminal(): Promise<void> {
    const id = this.renamingTerminalId;
    const nextName = this.renameDraft.trim();
    this.renameSheetOpen = false;
    if (id.length === 0 || nextName.length === 0) return;
    const generation = this.pageGeneration;
    try {
      const updated = await this.store.terminalRename(this.hostId, id, nextName);
      if (generation === this.pageGeneration && updated !== null) {
        this.terminals = this.terminals.map((t: TerminalInfoFull): TerminalInfoFull => (t.id === id ? updated : t));
      }
    } catch (err) {
      if (generation !== this.pageGeneration) return;
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private requestCloseTerminal(terminalId: string): void {
    const current = this.terminals.find((t: TerminalInfoFull): boolean => t.id === terminalId) ?? null;
    if (terminalNeedsCloseConfirm(current)) {
      this.killConfirmTerminalId = terminalId;
      this.killConfirmOpen = true;
    } else {
      void this.killTerminalNow(terminalId);
    }
  }

  private async confirmKillTerminal(): Promise<void> {
    if (this.killConfirmOpen) await this.killTerminalNow(this.killConfirmTerminalId);
  }

  private async killTerminalNow(terminalId: string): Promise<void> {
    this.killConfirmOpen = false;
    this.killConfirmTerminalId = '';
    if (terminalId.length === 0 || !this.isOnScreen || this.appLocked() || this.locked ||
      !this.foreground || !this.terminalAllowed() || !this.store.hostOnline(this.hostId) ||
      !this.terminals.some((term: TerminalInfoFull): boolean => term.id === terminalId)) return;
    const generation = this.pageGeneration;
    try {
      await this.store.terminalKill(this.hostId, terminalId);
      if (generation === this.pageGeneration) await this.reloadAll(false);
    } catch (err) {
      if (generation !== this.pageGeneration) return;
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private referenceSurface(label: string): void {
    const snippet = `@${label} `;
    if (this.onReferenceInConversation !== undefined) {
      this.onReferenceInConversation(snippet);
    } else if (this.sessionId.length > 0) {
      this.store.setDraft(this.sessionId, snippet);
      this.store.showToast(this.copy().referenceInConversation);
    }
  }

  private selectFontSize(size: number): void {
    this.fontSize = terminalFontSize(size);
    writeAppearancePref(APPEARANCE_KEY_TERMINAL_SIZE, this.fontSize);
    this.fontSheetOpen = false;
  }

  private terminalTabMenu(term: TerminalInfoFull): MenuElement[] {
    const generation = this.pageGeneration;
    const revision = this.tabRevision;
    const valid = (): boolean => generation === this.pageGeneration && revision === this.tabRevision &&
      this.selectedKind === 'terminal';
    const items: MenuElement[] = [
      {
        value: this.copy().rename,
        action: (): void => {
          if (!valid()) return;
          this.renamingTerminalId = term.id;
          this.renameDraft = terminalDisplayName(term);
          this.renameSheetOpen = true;
        },
      },
      {
        value: terminalPageText(this.language).fontSize,
        action: (): void => { if (valid()) this.fontSheetOpen = true; },
      },
    ];
    if (!this.terminalOnly) {
      items.push({
        value: this.copy().referenceInConversation,
        action: (): void => { if (valid()) this.referenceSurface(`terminal:${terminalDisplayName(term)}`); },
      });
    }
    if (this.rawSessionId().length > 0 && term.owner === undefined && term.agentAllowed === true) {
      items.push({
        value: formatLiveCopy(this.copy().stopAgentUsingIt, 'agent', this.agentName()),
        action: (): void => {
          const current = this.terminals.find(t => t.id === term.id);
          if (!this.locked && valid() && current && !current.owner && current.agentAllowed) {
            void this.revokeAgentTerminalAccess(current);
          }
        },
      });
    }
    if (term.exitCode !== undefined || term.stale === true) {
      items.push({
        value: this.copy().restart,
        action: (): void => {
          const current = this.terminals.find(t => t.id === term.id);
          if (this.locked || !valid() || !current ||
            (current.exitCode === undefined && !current.stale)) return;
          void this.store.terminalRestart(this.hostId, term.id).then((): void => {
            if (valid()) void this.reloadAll(false);
          }).catch((): void => {
            if (valid()) this.store.showToast(terminalPageText(this.language).unconfirmed);
          });
        },
      });
    }
    items.push({
      value: this.copy().killTerminal,
      action: (): void => {
        if (valid()) this.requestCloseTerminal(term.id);
      },
    });
    return items;
  }

  private deviceTabMenu(dev: MobileDeviceInfo): MenuElement[] {
    const items: MenuElement[] = [
      {
        value: this.copy().referenceInConversation,
        action: (): void => this.referenceSurface(`device:${dev.name}`),
      },
      {
        value: deviceDisconnectLabel(dev, this.copy()),
        action: (): void => {
          const generation = this.pageGeneration;
          void this.store.deviceClose(this.hostId, dev.id, this.rawSessionId(), false).then((): void => {
            if (generation !== this.pageGeneration) return;
            if (this.selectedKind === 'device' && this.selectedId === dev.id) this.pickDefaultSelection();
            void this.reloadAll(false);
          });
        },
      },
    ];
    if (dev.kind !== 'physical' && dev.state !== 'shutdown') {
      items.push({
        value: this.copy().shutDown,
        action: (): void => {
          const generation = this.pageGeneration;
          void this.store.deviceClose(this.hostId, dev.id, this.rawSessionId(), true).then((): void => {
            if (generation !== this.pageGeneration) return;
            if (this.selectedKind === 'device' && this.selectedId === dev.id) this.pickDefaultSelection();
            void this.reloadAll(false);
          });
        },
      });
    }
    return items;
  }

  private deviceStateLabel(dev: MobileDeviceInfo): string {
    if (dev.state === 'booted') return this.copy().deviceRunning;
    if (dev.state === 'connected') return this.copy().deviceConnected;
    if (dev.state === 'booting') return this.copy().startingDevice;
    if (dev.state === 'unavailable') return this.copy().devicePlugIn;
    return this.copy().deviceShutdown;
  }

  @Builder
  private BrowserTabs(compact: boolean) {
    YuyuBrowserTabs({
      store: this.store,
      hostId: this.hostId,
      sessionId: this.sessionId,
      palette: this.palette,
      language: this.language,
      compact: compact,
      active: (): boolean => this.isOnScreen && this.foreground && this.browserSession() && !this.appLocked(),
      onReference: this.onReferenceInConversation,
      onLinkConfirmation: this.onClose,
    });
  }

  @Builder
  private FontSheet() {
    Column({ space: 8 }) {
      Text(terminalPageText(this.language).fontSize)
        .fontSize(16).fontWeight(600).fontColor(this.palette.ink).padding({ bottom: 6 });
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center }) {
        ForEach(TERMINAL_FONT_SIZES, (size: number) => {
          Button(size.toString())
            .fontSize(size).width(44).height(44).margin(3).borderRadius(12)
            .fontColor(this.fontSize === size ? this.palette.onFill : this.palette.ink)
            .backgroundColor(this.fontSize === size ? this.palette.control : this.palette.subtle)
            .onClick((): void => this.selectFontSize(size));
        }, (size: number): string => size.toString());
      }
    }.padding(20).width('100%').backgroundColor(this.palette.card);
  }

  @Builder
  private DeviceListStatus() {
    if (!this.store.hostOnline(this.hostId) || this.deviceLoad === 'failed') {
      Text(!this.store.hostOnline(this.hostId) ? terminalPageText(this.language).offline
        : devicePreviewText(this.language).listFailed).fontSize(13.5).fontColor(this.palette.ink2);
      Button(terminalPageText(this.language).retry)
        .onClick((): void => { void this.retryDevices(); });
    } else if (this.deviceLoad === 'loading') {
      TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 });
    } else {
      Text(this.copy().noOtherDevices).fontSize(13.5).fontColor(this.palette.ink3);
    }
  }

  @Builder
  private AddSurfaceSheet() {
    Column({ space: 14 }) {
      Text(this.copy().terminalsAndDevices)
        .fontSize(17)
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%');

      Row({ space: 10 }) {
        Row() { YuyuIcon({ icon: 'terminal', iconSize: 16, tint: this.palette.iconInk }); }
          .width(34).height(34).borderRadius(10).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center);
        Text(this.copy().newTerminal)
          .fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
        YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.control });
      }
      .width('100%')
      .padding(12)
      .borderRadius(14)
      .backgroundColor(this.palette.subtle)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => { void this.createNewTerminal(); });

      Text(formatLiveCopy(this.copy().devicesOnHost, 'host', this.hostName()))
        .fontSize(12.5)
        .fontWeight(600)
        .fontColor(this.palette.ink3)
        .width('100%');

      if (!this.store.hostOnline(this.hostId) || this.deviceLoad !== 'ready' || this.availableToAddDevices().length === 0) {
        this.DeviceListStatus();
      } else {
        Scroll() {
          Column({ space: 8 }) {
            ForEach(this.availableToAddDevices(), (dev: MobileDeviceInfo) => {
              this.DevicePickerRow(dev);
            }, (dev: MobileDeviceInfo): string => this.pickerKey(dev));
          }.width('100%');
        }.constraintSize({ maxHeight: 280 }).width('100%');
      }
    }
    .padding(20)
    .width('100%')
    .backgroundColor(this.palette.card);
  }

  @Builder
  private DevicePickerRow(dev: MobileDeviceInfo) {
    Row({ space: 10 }) {
      Row() { YuyuIcon({ icon: 'phone', iconSize: 16, tint: dev.state === 'unavailable' ? this.palette.disabled : this.palette.ink }); }
        .width(34).height(34).borderRadius(10).backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.lineSubtle })
        .justifyContent(FlexAlign.Center);
      Column({ space: 2 }) {
        Text(dev.name)
          .fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor(dev.state === 'unavailable' ? this.palette.ink3 : this.palette.ink)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(`${dev.platform.toUpperCase()} · ${dev.kind}${dev.osVersion ? ' · ' + dev.osVersion : ''}`)
          .fontSize(11.5).fontColor(this.palette.ink3);
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);

      Text(this.deviceStateLabel(dev))
        .fontSize(11.5)
        .fontWeight(FontWeight.Medium)
        .fontColor(dev.state === 'booted' || dev.state === 'connected' ? this.palette.ok : this.palette.ink3)
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(999)
        .backgroundColor(dev.state === 'booted' || dev.state === 'connected' ? this.palette.successTint : this.palette.card);
    }
    .width('100%')
    .padding(11)
    .borderRadius(12)
    .backgroundColor(this.palette.subtle)
    .opacity(dev.state === 'unavailable' ? 0.55 : 1)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      void this.openDeviceSurface(dev);
    });
  }

  @Builder
  private RenameSheet() {
    Column({ space: 14 }) {
      Text(this.copy().rename).fontSize(17).fontWeight(600).fontColor(this.palette.ink).width('100%');
      TextInput({ text: this.renameDraft })
        .fontSize(14).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle).borderRadius(12).padding(12)
        .onChange((v: string): void => { this.renameDraft = v; });
      Row({ space: 10 }) {
        Button(this.copy().cancel)
          .height(40).layoutWeight(1).fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick((): void => { this.renameSheetOpen = false; });
        Button(this.copy().save)
          .height(40).layoutWeight(1).fontWeight(600).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .onClick((): void => { void this.submitRenameTerminal(); });
      }.width('100%');
    }.padding(20).width('100%').backgroundColor(this.palette.card);
  }

  @Builder
  private KillConfirmSheet() {
    TerminalKillConfirmSheet({
      language: this.language,
      isDark: this.isDark,
      onCancel: (): void => {
        this.killConfirmOpen = false;
        this.killConfirmTerminalId = '';
      },
      onConfirm: (): void => { void this.confirmKillTerminal(); },
    });
  }

  build() {
    Column({ space: 0 }) {
      // Standalone header when pushed directly
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.onClose !== undefined) {
            Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => { this.onClose?.(); } }); }
              .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
              .accessibilityGroup(true)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.language === 'zh-CN' ? '返回' : 'Back')
              .onClick((): void => { this.onClose?.(); });
          }
          Text(this.terminalOnly ? terminalPageText(this.language).terminal : this.copy().terminalsAndDevices)
            .fontSize(16.5).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Row() { YuyuIcon({ icon: 'refresh', iconSize: 15, tint: this.palette.ink2 }).accessibilityLevel('no-hide-descendants'); }
            .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '刷新' : 'Refresh')
            .onClick((): void => { void this.reloadAll(false); });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 8 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);
      }

      // Unified horizontal Terminals + Devices tab bar with pinned `+` button
      Row({ space: 8 }) {
        List({ space: 6, scroller: this.tabScroller }) {
          ForEach(this.terminals, (term: TerminalInfoFull) => {
            ListItem() {
              SurfaceTabPill({
                icon: 'terminal',
                title: terminalDisplayName(term),
                subtitle: this.unreadTerminals.includes(term.id) ? terminalPageText(this.language).newOutput : '',
                tabState: resolveTerminalTabState(term, this.selectedKind === 'terminal' && this.selectedId === term.id),
                selected: this.selectedKind === 'terminal' && this.selectedId === term.id,
                busy: term.busy && term.exitCode === undefined && term.stale !== true,
                palette: this.palette,
                isDark: this.isDark,
                onSelect: (): void => this.selectTab('terminal', term.id),
              });
            }
          }, (term: TerminalInfoFull): string => `t:${term.id}:${term.control?.kind ?? ''}:${term.busy ? '1' : '0'}:${terminalDisplayName(term)}`);

          ForEach(this.openDevices(), (dev: MobileDeviceInfo) => {
            ListItem() {
              SurfaceTabPill({
                icon: 'phone',
                title: dev.name,
                tabState: this.deviceTabState(dev, this.selectedKind === 'device' && this.selectedId === dev.id),
                selected: this.selectedKind === 'device' && this.selectedId === dev.id,
                busy: this.openingDeviceId === dev.id || dev.state === 'booting',
                palette: this.palette,
                isDark: this.isDark,
                onSelect: (): void => this.selectTab('device', dev.id),
              });
            }
          }, (dev: MobileDeviceInfo): string => `d:${this.pickerKey(dev)}:${dev.operator?.user ? 'u' : (dev.operator !== undefined ? 'a' : '')}`);
        }
        .listDirection(Axis.Horizontal)
        .contentStartOffset(12)
        .contentEndOffset(6)
        .height(34)
        .scrollBar(BarState.Off)
        .layoutWeight(1);

        // Selected tab actions menu (when a terminal or device is active)
        if (this.selectedKind === 'terminal' && this.selectedTerminal() !== null) {
          Row() { YuyuIcon({ icon: 'more', iconSize: 16, tint: this.palette.ink }).accessibilityLevel('no-hide-descendants'); }
            .width(36)
            .height(36)
            .borderRadius(18)
            .backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '更多' : 'More')
            .enabled(!this.locked)
            .bindMenu(this.terminalTabMenu(this.selectedTerminal()!));
        } else if (this.selectedKind === 'device' && this.selectedDevice() !== null) {
          Row() { YuyuIcon({ icon: 'more', iconSize: 16, tint: this.palette.ink }).accessibilityLevel('no-hide-descendants'); }
            .width(36)
            .height(36)
            .borderRadius(18)
            .backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '更多' : 'More')
            .bindMenu(this.deviceTabMenu(this.selectedDevice()!));
        }

        // Pinned Add (+) button
        Row() {
          if (this.busy) {
            TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 13 });
          } else {
            YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.control });
          }
        }
        .width(36)
        .height(36)
        .borderRadius(18)
        .backgroundColor(this.palette.controlTint)
        .justifyContent(FlexAlign.Center)
        .margin({ right: 12 })
        .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.language === 'zh-CN' ? '新建' : 'Add')
        .enabled(this.terminalOnly ? this.listReady && !this.busy && !this.locked && this.startFolder() !== undefined
          : this.selectedKind !== 'terminal' || !this.locked)
        .onClick((): void => {
          if (this.terminalOnly) void this.createNewTerminal();
          else this.addSheetOpen = true;
        });
      }
      .width('100%')
      .padding({ top: 6, bottom: 8 })
      .backgroundColor(this.palette.app)
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      if (this.terminalOnly && this.listReady && !this.locked) {
        if (this.projectPath.length > 0) {
          Text(this.projectPath + ' · ' + terminalPageText(this.language).noSession)
            .fontSize(12).fontColor(this.palette.ink3).padding(8).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        } else if (!this.startFolder()) {
          Text(terminalPageText(this.language).noProject)
            .fontSize(12).fontColor(this.palette.ink3).padding(8);
        } else if (this.selectedTerminal() !== null && this.selectedTerminal()?.projectPath !== this.home) {
          Text(formatLiveCopy(terminalPageText(this.language).startedAt, 'path', this.selectedTerminal()?.projectPath ?? ''))
            .fontSize(12).fontColor(this.palette.ink3).padding(8).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }

      if (this.hasBrowserTabs() && this.selectedKind !== 'none') {
        this.BrowserTabs(true);
      }

      // Active surface body
      if (this.terminalOnly && (!this.store.hostOnline(this.hostId) || !this.terminalAllowed())) {
        Column({ space: 12 }) {
          if (!this.store.hostOnline(this.hostId)) {
            Text(terminalPageText(this.language).offline).fontColor(this.palette.ink2);
          } else {
            Text(terminalPageText(this.language).accessRequired)
              .fontSize(14).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
            Button(terminalPageText(this.language).remoteAccess)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
              .onClick((): void => { this.onRemoteAccess?.(); });
          }
        }.layoutWeight(1).width('100%').padding(24).justifyContent(FlexAlign.Center);
      } else if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (!this.locked && this.loadError.length > 0) {
        Column({ space: 12 }) {
          Text(this.loadError).fontColor(this.palette.danger);
          Button(terminalPageText(this.language).retry)
            .onClick((): void => { void this.reloadAll(false); });
        }.layoutWeight(1).width('100%').padding(20).justifyContent(FlexAlign.Center);
      } else if (this.selectedKind === 'terminal' && this.selectedTerminal() !== null) {
        Column() {
          // Mount each terminal with its own canvas and callbacks. ArkUI applies sibling props one at a time.
          ForEach([this.tabRevision], (revision: number) => {
            TerminalPage({
              store: this.store,
              hostId: this.hostId,
              terminalId: this.selectedId,
              locked: this.locked,
              unlockError: this.unlockError,
              onUnlock: (): void => { if (revision === this.tabRevision) void this.unlockTerminal(false); },
              onWriteUnconfirmed: (): void => { if (revision === this.tabRevision) this.writeUnconfirmed(); },
              canInput: (): boolean => revision === this.tabRevision && this.listReady && this.terminalPresent &&
                !this.locked && !this.appLocked() &&
                this.store.hostOnline(this.hostId) && this.terminalAllowed(),
              fontSize: this.fontSize,
              initialInfo: this.selectedTerminal(),
              palette: this.palette,
              language: this.language,
              isDark: this.isDark,
              embedded: true,
              sessionId: this.rawSessionId(),
              agentName: this.agentName(),
              hostName: this.hostName(),
              onInfoChange: (updated: TerminalInfoFull): void => {
                if (revision !== this.tabRevision || this.selectedId !== updated.id) return;
                this.terminals = this.terminals.map((t: TerminalInfoFull): TerminalInfoFull => (t.id === updated.id ? updated : t));
              },
            });
          }, (revision: number): string => String(revision));
        }.layoutWeight(1).width('100%');
      } else if (this.selectedKind === 'device' && this.selectedDevice() !== null) {
        Column() {
          DeviceViewerPage({
            store: this.store,
            hostId: this.hostId,
            sessionId: this.rawSessionId(),
            fullSessionId: this.sessionId,
            initialDevice: this.selectedDevice()!,
            onStart: (device: MobileDeviceInfo): void => { void this.openDeviceSurface(device); },
            palette: this.palette,
            language: this.language,
            isDark: this.isDark,
            embedded: true,
            hostName: this.hostName(),
            agentName: this.agentName(),
            environment: this.environment,
            onClose: (): void => {
              this.pickDefaultSelection();
              void this.reloadAll(false);
            },
            onDeviceChange: (updated: MobileDeviceInfo): void => {
              this.devices = this.devices.map((d: MobileDeviceInfo): MobileDeviceInfo => (d.id === updated.id ? updated : d));
            },
          });
        }.layoutWeight(1).width('100%');
      } else if (this.terminalOnly) {
        Column({ space: 12 }) {
          if (this.locked) {
            Text(this.unlockError || this.copy().terminalLockedHint).fontColor(this.palette.ink2);
            Button(this.copy().unlock).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
              .onClick((): void => { void this.unlockTerminal(false); });
          } else if (this.busy) {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 });
          } else if (this.startFolder()) {
            Text(terminalPageText(this.language).nothingOpen).fontColor(this.palette.ink2);
            Button(this.copy().newTerminal).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
              .onClick((): void => { void this.createNewTerminal(); });
          }
        }.layoutWeight(1).width('100%').padding(20).justifyContent(FlexAlign.Center);
      } else if (this.selectedKind === 'none' && this.hasBrowserTabs()) {
        Column() {
          this.BrowserTabs(false);
        }.layoutWeight(1).width('100%');
      } else {
        // Empty / Device Picker state
        Scroll() {
          Column({ space: 14 }) {
            Column({ space: 8 }) {
              YuyuIcon({ icon: this.selectedKind === 'picker' ? 'phone' : 'terminal', iconSize: 28, tint: this.palette.faint });
              Text(this.selectedKind === 'picker'
                ? formatLiveCopy(this.copy().devicesOnHost, 'host', this.hostName())
                : (this.botChat ? this.copy().noTerminalInChat : this.copy().nothingOpenInSession))
                .fontSize(15).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
              if (this.selectedKind === 'picker') {
                Text(this.copy().deviceBootingHint)
                  .fontSize(12.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
              } else if (this.botChat) {
                Text(this.copy().noTerminalInChatHint)
                  .fontSize(12.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
              }
              Button(this.copy().newTerminal)
                .height(38).fontSize(13.5).fontWeight(600)
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                .margin({ top: 4 })
                .onClick((): void => { void this.createNewTerminal(); });
            }
            .width('100%')
            .padding({ top: 16, bottom: 8 })
            .alignItems(HorizontalAlign.Center);

            if (!this.store.hostOnline(this.hostId) || this.deviceLoad !== 'ready' || this.pickerDevices().length === 0) {
              this.DeviceListStatus();
            } else {
              Column({ space: 8 }) {
                Text(formatLiveCopy(this.copy().devicesOnHost, 'host', this.hostName()))
                  .fontSize(12.5).fontWeight(600).fontColor(this.palette.ink3).width('100%');
                ForEach(this.pickerDevices(), (dev: MobileDeviceInfo) => {
                  this.DevicePickerRow(dev);
                }, (dev: MobileDeviceInfo): string => this.pickerKey(dev));
              }.width('100%');
            }
          }
          .width('100%')
          .padding(16);
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%')
        .backgroundColor(this.palette.desk);
      }
      Column().width(0).height(0).bindSheet($$this.fontSheetOpen, this.FontSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.FIT_CONTENT, showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.addSheetOpen, this.AddSurfaceSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.MEDIUM, showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.renameSheetOpen, this.RenameSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.MEDIUM, showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.killConfirmOpen, this.KillConfirmSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.FIT_CONTENT, showClose: false,
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
