// Full Computer / Host hub page (1:1 port of Kettu/Hosts/HostView.swift):
// - OS mark + connection status + host rename sheet
// - Live Diagnostics banners (recording timer + debug mode)
// - Figure strip (Running / Needs you / All)
// - Live Load & Power summary card (taps to HostLoadPage)
// - Agents quick toggle list
// - Projects list with ProjectIconMark, ProjectIconPickerSheet, and HostFolderBrowser
// - Manage hub linking all 13 host administration destinations
// - Relay preference selector, connection details, and Remove computer confirmation

import { terminalPageText } from '../yuyu/YuyuProjectToolsText';
import {
  buildHostRelayChain,
  classifyHostActiveRoute,
  hostRelayRouteFromSlot,
  hostRemoteDesktopPath,
  IOS_PARITY_UI,
  directOnlyUnreachableDetailText,
  ownRelayDisplayName,
  parseHostRelayRouteUi,
  PRO_RELAY,
  sanitizeOfficialRegionLabel,
  updateTargetVersion,
} from '@yuyu/kit';
import type {
  HostActiveRouteInfo,
  HostRelayChainItem,
  HostRelayPreferenceUi,
  HostRelayRoutePreference,
  HostRemoteDesktopPath,
  HostSummary,
  LiveLoadState,
  Project,
  RecordedSpan,
  RichAgentStatus,
} from '@yuyu/kit';
import { devicePreviewText } from '../yuyu/YuyuDeviceText';
import { hostFilesCopy } from '../yuyu/YuyuHostFilesText';
import type { AppStore } from '../state/AppStore';
import { computerRemoval } from '../yuyu/parity/YuyuComputersActions';
import type { ComputerRemoval } from '../yuyu/parity/YuyuComputersActions';
import { storageDestination } from '../state/HostStorageProtocol';
import { hostStorageStrings } from '../yuyu/HostStorageStrings';
import type { LiveProject } from '../state/LiveSessions';
import { RolesProtocol, rolesUnsupported } from '../state/RolesProtocol';
import { roleText } from '../yuyu/YuyuRoleText';
import { SettingsScroll } from '../state/SettingsScroll';
import { revealComputerSection } from './HostsView';
import {
  emptyRelaySnapshot,
  RELAY_REGION_STATE_KEY,
  relayRegions,
  RelayRegionSnapshot,
} from '../state/RelayRegionStore';
import { AgentBubble } from '../components/AgentMark';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { projectStrings } from '../theme/ProjectStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import { relayComboStrings } from '../theme/RelayComboStrings';
import { desktopStrings } from '../yuyu/RemoteDesktopStrings';
import { HostRenameSheet } from '../components/HostRenameSheet';
import { sessionCardText } from '../yuyu/YuyuSessionCardText';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostDiagnosticsBanners } from '../components/HostDiagnosticsSection';
import { HostFolderBrowser } from '../components/HostFolderBrowser';
import { HostMarkTile, platformDisplayName } from '../components/HostIcon';
import { HostLoadLine } from '../components/HostLoadParts';
import { AgentSwitch } from '../components/AgentSettingsControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { ProjectIconMark } from '../components/ProjectIconMark';
import { ProjectIconPickerSheet } from '../components/ProjectIconPickerSheet';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { ModelProvidersPage } from './ModelProvidersPage';
import { SshServersPage } from './SshServersPage';
import { CloudSyncPage } from './CloudSyncPage';
import { RemoteAccessPage } from './RemoteAccessPage';
import { minTouchRegion } from '../theme/TouchRegion';

export type HostManageDestination =
  | 'general'
  | 'files'
  | 'agents'
  | 'harnesses'
  | 'roles'
  | 'memory'
  | 'computerUse'
  | 'storage'
  | 'importSessions'
  | 'diagnostics'
  | 'report'
  | 'sharing'
  | 'updates'
  | 'plugins'
  | 'notifications'
  | 'artifactsPermissions'
  | 'devices'
  | 'mobileDevices'
  | 'archived'
  | 'load'
  | 'terminal'
  | 'remoteDesktop'
  | 'providers'
  | 'ssh'
  | 'sync'
  | 'remoteAccess';

@Component
export struct HostViewPage {
  @StorageLink(RELAY_REGION_STATE_KEY) regions: RelayRegionSnapshot = emptyRelaySnapshot();
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('probeFiles') hostId: string = '';
  initialAction: '' | 'network' | 'sessions' | 'saved' | 'commands' | 'permissions' | 'developerTools' | 'screenSetup' = '';
  onInitialConsumed?: () => void;
  private cancelAction?: () => void;
  /** The page is built anew when the one opened from it closes, so its place is kept outside it. */
  routeId: number = 0;
  scroll: SettingsScroll<number> = new SettingsScroll<number>();
  private readonly scroller: Scroller = new Scroller();
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onNavigate: (dest: HostManageDestination, recordedSpan?: RecordedSpan) => void = () => {};
  onOpenAgent: (agentId: string) => void = () => {};

  @Prop @Watch('probeRoles') roleConnection: number = -1;
  @State rolesAvailable: boolean = false;
  private roleProbe: number = 0;
  @State showRenameSheet: boolean = false;
  private renameEdit: number = 0;
  @State showFolderBrowser: boolean = false;
  @State showIconPicker: boolean = false;
  @State iconPickerProject: Project | null = null;
  @State confirmRemoveHost: boolean = false;
  private removal?: ComputerRemoval;
  @State projectQuery: string = '';
  @State activeSubPage: '' | 'providers' | 'ssh' | 'sync' | 'remoteAccess' = '';

  @State showFiles: boolean = true;
  @State private headerWidth: number = 0;
  private filesProbe: number = 0;

  private stackHeaderButton(): boolean {
    const threshold = this.store.textSizeIndex > 2 ? 520 : 440;
    return this.headerWidth > 0 ? this.headerWidth < threshold : this.store.textSizeIndex > 2;
  }

  probeRoles(): void {
    const probe = ++this.roleProbe;
    if (this.roleConnection < 0) return;
    void new RolesProtocol(this.store, this.hostId).editable().then((): void => {
      if (probe === this.roleProbe) this.rolesAvailable = true;
    }).catch((error: Error): void => {
      if (probe === this.roleProbe) this.rolesAvailable = !rolesUnsupported(error);
    });
  }

  private probeFiles(): void {
    this.cancelAction?.();
    this.cancelAction = undefined;
    const probe = ++this.filesProbe;
    this.showFiles = true;
    void this.store.probeHostFiles(this.hostId).then((supported: boolean): void => {
      if (probe === this.filesProbe) this.showFiles = supported;
    });
  }

  aboutToAppear(): void {
    this.probeRoles();
    this.probeFiles();
    void this.store.loadHostAdminCore(this.hostId);
    if (this.store.isHostLoadSupported(this.hostId)) {
      this.store.startWatchingHostLoad(this.hostId);
    }
    this.openInitialAction();
  }

  private openInitialAction(): void {
    const action = this.initialAction;
    if (!action) return;
    this.initialAction = '';
    const id = this.hostId;
    const pairedAt = this.host()?.pairedAt;
    const current = this.store.pageEntryGuard();
    this.onInitialConsumed?.();
    if (!current() || id !== this.hostId) return;
    const missing = (): void => this.store.showToast(sessionCardText(this.strings.language === 'zh-CN').unavailable);
    const available = (): boolean => {
      const host = this.host();
      return host !== undefined && host.pairedAt === pairedAt && host.connectionReason !== 'other_account' &&
        host.connectionReason !== 'removed' && host.connectionReason !== 'rejected';
    };
    // Only the connection section has a corresponding destination on this page.
    if (action !== 'network' || !available()) {
      missing();
      return;
    }
    this.cancelAction = revealComputerSection(this.getUIContext(), this.scroller, 'host-detail:' + id,
      'host-network:' + id, (): boolean => current() && id === this.hostId, available, missing);
  }

  aboutToDisappear(): void {
    this.removal = undefined;
    this.cancelAction?.();
    this.cancelAction = undefined;
    this.showRenameSheet = false;
    this.roleProbe++;
    this.filesProbe++;
    if (this.store.isHostLoadSupported(this.hostId)) {
      this.store.stopWatchingHostLoad(this.hostId);
    }
  }

  private host(): HostSummary | undefined {
    const _rev = this.store.hostAdminRevision;
    const _regionRows = this.regions.rows.length;
    void _rev;
    void _regionRows;
    return this.store.hostById(this.hostId);
  }

  private online(): boolean {
    const h = this.host();
    return h !== undefined && this.store.hostSignal(h) === 'connected';
  }

  private loadState(): LiveLoadState | undefined {
    const _rev = this.store.hostLoadRevision;
    void _rev;
    return this.store.hostLoadByHost[this.hostId];
  }

  private projects(): Project[] {
    return this.store.hostProjectsByHost[this.hostId] ?? [];
  }

  private filteredProjects(): Project[] {
    const all = this.projects();
    const q = this.projectQuery.trim().toLowerCase();
    if (q.length === 0) return all;
    const out: Project[] = [];
    for (let i = 0; i < all.length; i++) {
      const p = all[i];
      if (p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)) {
        out.push(p);
      }
    }
    return out;
  }

  private projectSessionCount(projectPath: string): number {
    let count = 0;
    for (let i = 0; i < this.store.sessions.length; i++) {
      const s = this.store.sessions[i];
      if (s.hostId === this.hostId && s.archivedAt === undefined && s.projectPath === projectPath) {
        count++;
      }
    }
    return count;
  }

  private richAgents(): RichAgentStatus[] {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostRichAgentsByHost[this.hostId] ?? [];
  }

  private counts(): number[] {
    let running = 0;
    let needsYou = 0;
    let total = 0;
    for (let i = 0; i < this.store.sessions.length; i++) {
      const s = this.store.sessions[i];
      if (s.hostId !== this.hostId || s.archivedAt !== undefined) continue;
      total++;
      if (s.phase === 'running') running++;
      else if (s.phase === 'needs_you') needsYou++;
    }
    return [running, needsYou, total];
  }

  private updateBadgeText(): string {
    const _rev = this.store.hostUpdatesRevision;
    void _rev;
    const tracker = this.store.hostUpdateTrackersByHost[this.hostId];
    if (tracker === undefined) return '';
    if (tracker.completedUpdate !== undefined) return hostAdminStrings(this.strings.language).updateCompleted;
    const st = tracker.status;
    if (st === undefined) return '';
    const ver = updateTargetVersion(st);
    if (st.stateKind === 'ready' || st.stateKind === 'available') {
      return ver !== undefined ? `v${ver}` : hostAdminStrings(this.strings.language).updateAvailableLabel;
    }
    if (st.stateKind === 'downloading') {
      return `${Math.round(st.downloadingPercent ?? 0)}%`;
    }
    return '';
  }

  private statusText(h: HostSummary | undefined): string {
    if (!h) return '';
    const s = hostAdminStrings(this.strings.language);
    const sig = this.store.hostSignal(h);
    if (sig === 'connected') {
      if (h.connection === 'direct') {
        return providersThemesStrings(this.strings.language).localNetworkLabel;
      }
      if (h.connection === 'relay') {
        if (h.relayIsOwn === true) {
          return s.hostRelayOwn;
        }
        const cleanRegion = sanitizeOfficialRegionLabel(h.relayRegion, '');
        return cleanRegion.length > 0 ? `${s.hostRelayRoute} · ${cleanRegion}` : s.hostRelayRoute;
      }
      return s.hostDirectRoute;
    }
    if (sig === 'reconnecting') return s.reconnecting;
    if (sig === 'unreachable') return s.unreachable;
    return s.offline;
  }

  @Builder
  private HostHeaderIdentity() {
    Row({ space: 12 }) {
      HostMarkTile({
        platform: this.host()?.platform ?? '',
        palette: this.palette,
        tileSize: 44,
      });
      Column({ space: 4 }) {
        Text(this.host()?.name ?? '')
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .wordBreak(WordBreak.BREAK_WORD);
        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
          Text(this.statusText(this.host()))
            .fontSize(scaledFont(11, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.online() ? this.palette.success : this.palette.ink3)
            .padding({ left: 6.5, right: 6.5, top: 1.5, bottom: 1.5 })
            .backgroundColor(this.online() ? this.palette.successTint : this.palette.subtle)
            .borderRadius(999)
            .maxLines(1)
            .flexShrink(0)
            .margin({ right: 6, top: 2 });
          Text(`${platformDisplayName(this.host()?.platform)} · v${this.host()?.version ?? ''}`)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1)
            .margin({ top: 2 });
        }
        .width('100%');
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%');
  }

  @Builder
  private HostRenameButton() {
    Button(this.strings.raHostNameEditTitle)
      .constraintSize({ minHeight: 36 })
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .responseRegion(minTouchRegion(36))
      .fontSize(scaledFont(12, this.store.textSizeIndex))
      .fontColor(this.palette.control)
      .backgroundColor(this.palette.controlTint)
      .borderRadius(15)
      .flexShrink(0)
      .onClick((): void => {
        this.openRename();
      });
  }

  @Builder
  private StatBox(label: string, value: number, tint: string) {
    Column({ space: 2 }) {
      Text(`${value}`)
        .fontSize(scaledFont(20, this.store.textSizeIndex))
        .fontWeight(600)
        .fontColor(value > 0 ? tint : this.palette.ink);
      Text(label)
        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3);
    }
    .padding({ top: 10, bottom: 10 })
    .borderRadius(12)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .layoutWeight(1);
  }

  @Builder
  private SubPageRow(
    icon: string,
    label: string,
    sub: 'providers' | 'ssh' | 'sync' | 'remoteAccess',
    badge: string = '',
  ) {
    Row({ space: 12 }) {
      YuyuIcon({ icon, iconSize: 18, tint: this.palette.ink2 });
      Text(label)
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      if (badge.length > 0) {
        Text(badge)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ left: 8, right: 8, top: 2, bottom: 2 })
          .borderRadius(10)
          .backgroundColor(this.palette.controlTint);
      }
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
    }
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .width('100%')
    .onClick((): void => { this.activeSubPage = sub; });
  }

  private storageEntry(): HostManageDestination | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const details = this.store.hostDetailsByHost?.[this.hostId];
    return details === undefined ? undefined : storageDestination(details);
  }

  @Builder
  private StorageEntry() {
    if (this.storageEntry() === 'storage') {
      this.ManageRow('database', (): string => hostStorageStrings(this.strings.language).storage, 'storage');
      Divider().color(this.palette.lineSubtle).margin({ left: 44 });
    } else if (this.storageEntry() === 'importSessions') {
      this.ManageRow('download', (): string => hostStorageStrings(this.strings.language).imports, 'importSessions');
      Divider().color(this.palette.lineSubtle).margin({ left: 44 });
    }
  }

  @Builder
  private ManageRow(icon: string, label: string | (() => string), dest: HostManageDestination, badge: string = '', tint: string = '') {
    Row({ space: 12 }) {
      YuyuIcon({ icon, iconSize: 18, tint: tint.length > 0 ? tint : this.palette.ink2 });
      Text(dest === 'roles' ? roleText(this.strings.language).roles : (typeof label === 'string' ? label : label()))
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      if (badge.length > 0) {
        Text(badge)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ left: 8, right: 8, top: 2, bottom: 2 })
          .borderRadius(10)
          .backgroundColor(this.palette.controlTint);
      }
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
    }
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .width('100%')
    .onClick((): void => this.onNavigate(dest));
  }

  private relayChain(): HostRelayChainItem[] {
    const h = this.host();
    if (h === undefined) return [];
    const relay = this.store.savedHostRelay(h.id);
    const live = typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(h.id)
      : null;
    return buildHostRelayChain(h, relay, this.regions.rows, this.regions.ownRows, live);
  }

  private activeRouteInfo(): HostActiveRouteInfo | null {
    const h = this.host();
    if (h === undefined) return null;
    const relay = this.store.savedHostRelay(h.id);
    const live = typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(h.id)
      : null;
    return classifyHostActiveRoute(h, relay, this.regions.rows, this.regions.ownRows, live);
  }

  private rdPathInfo(): HostRemoteDesktopPath | null {
    const h = this.host();
    if (h === undefined) return null;
    const relay = this.store.savedHostRelay(h.id);
    const live = typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(h.id)
      : null;
    const eligible = !!relay && this.regions.rdNodes.length > 0 && relayRegions.allowsRdRelay(h.id, relay);
    return hostRemoteDesktopPath(h, relay, this.regions.rows, this.regions.ownRows, live, eligible);
  }

  private routeUi(): HostRelayPreferenceUi {
    const h = this.host();
    return parseHostRelayRouteUi(h?.relayPreference, this.relayChain());
  }

  private chainItemLabel(item: HostRelayChainItem): string {
    const c = relayComboStrings(this.strings.language);
    if (item.kind === 'official') return c.officialTitle;
    if (item.kind === 'community') return c.communityTitle;
    if (item.name !== undefined && item.name.length > 0) return item.name;
    if (item.origin !== undefined && item.origin.length > 0) return ownRelayDisplayName(item.origin);
    return c.ownDefaultName;
  }

  private defaultPreferRoute(): HostRelayRoutePreference {
    const ui = this.routeUi();
    if (ui.preferredSlot !== null) {
      return hostRelayRouteFromSlot(ui.preferredSlot);
    }
    const chain = this.relayChain();
    return chain.length > 0 ? hostRelayRouteFromSlot(chain[0].slot) : 'follow';
  }

  private rdPathText(): string {
    const c = relayComboStrings(this.strings.language);
    const rd = this.rdPathInfo();
    if (rd === null || rd.directOrP2pOnly) return c.routeRdDirectP2pOnly;
    const labels: string[] = [];
    for (let i = 0; i < rd.relayFallbacks.length; i++) {
      labels.push(this.chainItemLabel(rd.relayFallbacks[i]));
    }
    if (rd.desktopNode) labels.push(desktopStrings(this.strings.language).rdNode);
    return c.routeRdViaRelays.replace('%s', labels.join(' → '));
  }

  @Builder
  private RelayChoicePill(pref: HostRelayRoutePreference, label: string, active: boolean) {
    Button(label)
      .constraintSize({ minHeight: 36 })
      .padding({ left: 12, right: 12, top: 6, bottom: 6 })
      .responseRegion(minTouchRegion(36))
      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
      .fontWeight(active ? 600 : FontWeight.Normal)
      .fontColor(active ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(active ? this.palette.control : this.palette.subtle)
      .borderRadius(15)
      .onClick((): void => this.store.setHostRelayPreference(this.hostId, pref));
  }

  private askRemove(): void {
    if (IOS_PARITY_UI) {
      this.removal = computerRemoval(this.store, this.hostId);
      if (!this.removal) return;
    }
    this.confirmRemoveHost = true;
  }

  private removeConfirmedHost(): void {
    if (IOS_PARITY_UI) {
      if (!this.confirmRemoveHost) return;
      this.confirmRemoveHost = false;
      const target = this.removal;
      this.removal = undefined;
      if (!target || target.id !== this.hostId || !target.current()) return;
      void this.store.removeHost(target.id, target.samePairing);
    } else {
      void this.store.removeHost(this.hostId);
    }
    this.onBack();
  }

  private openRename(): void {
    this.renameEdit++;
    this.showRenameSheet = true;
  }

  private renameGuard(): () => boolean {
    const edit = this.renameEdit;
    const pairing = this.store.hostPairingKey(this.hostId);
    return (): boolean => this.showRenameSheet && edit === this.renameEdit &&
      pairing === this.store.hostPairingKey(this.hostId);
  }

  @Builder
  private RenameSheet() {
    HostRenameSheet({ store: this.store, palette: this.palette, strings: this.strings,
      hostId: this.hostId, initialName: this.host()?.name ?? '', current: this.renameGuard(),
      onClose: (): void => { this.showRenameSheet = false; } });
  }

  @Builder
  private FolderBrowserModal() {
    HostFolderBrowser({
      store: this.store,
      hostId: this.hostId,
      hostName: this.host()?.name ?? '',
      windows: this.host()?.platform === 'win32',
      palette: this.palette,
      strings: this.strings,
      textStep: this.store.textSizeIndex,
      onClose: (): void => { this.showFolderBrowser = false; },
      onAdded: (_hostId: string, _project: LiveProject): void => {
        this.showFolderBrowser = false;
      },
    });
  }

  @Builder
  private IconPickerModal() {
    if (this.iconPickerProject !== null) {
      ProjectIconPickerSheet({
        store: this.store,
        hostId: this.hostId,
        projectPath: this.iconPickerProject.path,
        projectName: this.iconPickerProject.name,
        initialIcon: this.iconPickerProject.icon,
        isRepo: this.iconPickerProject.isRepository,
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onDismiss: (): void => { this.showIconPicker = false; },
        onSaved: (): void => { this.showIconPicker = false; },
      });
    }
  }

  build() {
    if (this.activeSubPage === 'providers') {
      ModelProvidersPage({
        store: this.store,
        hostId: this.hostId,
        palette: this.palette,
        lang: this.strings.language,
        isDark: this.isDark,
        textScaleIndex: this.store.textSizeIndex,
        onBack: (): void => { this.activeSubPage = ''; },
      });
    } else if (this.activeSubPage === 'ssh') {
      SshServersPage({
        store: this.store,
        hostId: this.hostId,
        palette: this.palette,
        lang: this.strings.language,
        isDark: this.isDark,
        textScaleIndex: this.store.textSizeIndex,
        onBack: (): void => { this.activeSubPage = ''; },
      });
    } else if (this.activeSubPage === 'sync') {
      CloudSyncPage({
        store: this.store,
        hostId: this.hostId,
        palette: this.palette,
        lang: this.strings.language,
        isDark: this.isDark,
        textScaleIndex: this.store.textSizeIndex,
        onBack: (): void => { this.activeSubPage = ''; },
      });
    } else if (this.activeSubPage === 'remoteAccess') {
      RemoteAccessPage({
        store: this.store,
        hostId: this.hostId,
        palette: this.palette,
        isDark: this.isDark,
        strings: this.strings,
        onBack: (): void => { this.activeSubPage = ''; },
      });
    } else {
    Column() {
      PageTitleBar({
        title: this.host()?.name ?? hostAdminStrings(this.strings.language).hostOverviewTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        menu: {
          value: [
            {
              content: {
                icon: $r('sys.symbol.pencil_line'),
                label: this.strings.raHostNameEditTitle,
                action: () => {
                  this.openRename();
                },
              },
            },
            {
              content: {
                icon: $r('sys.symbol.arrow_clockwise'),
                label: this.strings.language === 'zh-CN' ? '重新连接' : 'Reconnect',
                action: () => {
                  void this.store.reconnect(this.hostId);
                },
              },
            },
            {
              content: {
                icon: $r('sys.symbol.trash'),
                label: hostAdminStrings(this.strings.language).hostRemoveComputer,
                action: () => {
                  this.askRemove();
                },
              },
            },
          ],
        },
        onBack: (): void => this.onBack(),
      });

      Scroll(this.scroller) {
        Column({ space: 16 }) {
          if (this.host() !== undefined) {
            // Diagnostics active banners (recording / debug mode)
            HostDiagnosticsBanners({
              store: this.store,
              hostId: this.hostId,
              palette: this.palette,
              language: this.strings.language,
              textSizeIndex: this.store.textSizeIndex,
              onStopAndReport: (span?: RecordedSpan): void => this.onNavigate('report', span),
              onOpenDiagnostics: (): void => this.onNavigate('diagnostics'),
            });

            // Host identity header card
            Column({ space: 10 }) {
              if (this.stackHeaderButton()) {
                Column({ space: 12 }) {
                  this.HostHeaderIdentity();
                  if (this.online()) {
                    this.HostRenameButton();
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .width('100%');
              } else {
                Row({ space: 12 }) {
                  Row() {
                    this.HostHeaderIdentity();
                  }
                  .layoutWeight(1);
                  if (this.online()) {
                    this.HostRenameButton();
                  }
                }
                .alignItems(VerticalAlign.Center)
                .width('100%');
              }
              if (this.store.isDirectOnlyUnreachableHost(this.hostId)) {
                Text(directOnlyUnreachableDetailText(this.strings.language, this.store.isPhoneDevice()))
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .lineHeight(scaledFont(18.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .wordBreak(WordBreak.BREAK_WORD)
                  .width('100%');
              }
            }
            .alignItems(HorizontalAlign.Start)
            .padding(14)
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%')
            .onAreaChange((_old: Area, area: Area): void => {
              const w = Number(area.width);
              if (w > 0 && Math.abs(w - this.headerWidth) > 1) this.headerWidth = w;
            });

            // Figure strip: Running / Needs you / All
            Row({ space: 10 }) {
              this.StatBox(hostAdminStrings(this.strings.language).hostStatRunning, this.counts()[0], this.palette.fox);
              this.StatBox(hostAdminStrings(this.strings.language).hostStatNeedsYou, this.counts()[1], this.palette.att);
              this.StatBox(hostAdminStrings(this.strings.language).hostStatAll, this.counts()[2], this.palette.control);
            }
            .width('100%');

            if (this.online()) {
              Row({ space: 12 }) {
                Row() {
                  YuyuIcon({ icon: 'computer', iconSize: 20, tint: this.palette.iconInk });
                }.width(36).height(36).justifyContent(FlexAlign.Center).backgroundColor(this.palette.subtle).borderRadius(11);
                Column({ space: 3 }) {
                  Text(desktopStrings(this.strings.language).title)
                    .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                  Text(desktopStrings(this.strings.language).entry)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                }.layoutWeight(1).alignItems(HorizontalAlign.Start);
                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
              }
              .width('100%').padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .onClick((): void => this.onNavigate('remoteDesktop'));
            }

            // Live Load summary row
            if (this.online() && this.store.isHostLoadSupported(this.hostId)) {
              Row({ space: 10 }) {
                Column({ space: 4 }) {
                  Row({ space: 6 }) {
                    Text(hostAdminStrings(this.strings.language).hostSectionLoad)
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontWeight(600)
                      .fontColor(this.palette.ink);
                    Text(providersThemesStrings(this.strings.language).liveBadge)
                      .fontSize(scaledFont(11, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.success)
                      .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                      .borderRadius(999)
                      .backgroundColor(this.palette.successTint);
                  }
                  if (this.loadState() !== undefined) {
                    HostLoadLine({
                      load: this.loadState()!.load,
                      palette: this.palette,
                      language: this.strings.language,
                      textSizeIndex: this.store.textSizeIndex,
                    });
                  } else {
                    Row({ space: 6 }) {
                      TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 13 });
                      Text(hostAdminStrings(this.strings.language).loadWaiting)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
              }
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%')
              .onClick((): void => this.onNavigate('load'));
            }

            // Agents quick list
            Column({ space: 8 }) {
              Row() {
                Text(hostAdminStrings(this.strings.language).hostSectionAgents)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });
                Blank();
                Text(hostAdminStrings(this.strings.language).hostManageAgents)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.control)
                  .onClick((): void => this.onNavigate('agents'));
              }
              .width('100%');

              Column() {
                if (this.richAgents().length === 0) {
                  Text(hostAdminStrings(this.strings.language).hostNoAgents)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .padding(14);
                } else {
                  ForEach(this.richAgents().slice(0, 6), (agent: RichAgentStatus, idx: number) => {
                    Column() {
                      if (idx > 0) {
                        Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      }
                      Row({ space: 10 }) {
                        Column() {
                          AgentBubble({
                            agentId: agent.id,
                            agentName: agent.name,
                            isDark: this.isDark,
                            bubbleColor: this.palette.subtle,
                            ink: this.palette.ink,
                            bubbleSize: 28,
                          });
                        }
                        .grayscale(agent.installed && agent.available ? 0 : 1)
                        .opacity(agent.installed && agent.available ? 1 : 0.45);
                        Column({ space: 2 }) {
                          Text(agent.name)
                            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                            .fontColor(this.palette.ink)
                            .maxLines(1);
                          Text(agent.installed
                            ? (agent.account?.email ?? hostAdminStrings(this.strings.language).agentInstalledBadge)
                            : hostAdminStrings(this.strings.language).agentMissingBadge)
                            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                            .fontColor(this.palette.ink3)
                            .maxLines(1);
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1)
                        .onClick((): void => this.onOpenAgent(agent.id));

                        if (this.online()) {
                          AgentSwitch({
                            store: this.store, hostId: this.hostId, agentId: agent.id, agentName: agent.name,
                            on: agent.enabled, palette: this.palette, language: this.strings.language,
                          });
                        }
                      }
                      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                      .width('100%');
                    }
                  }, (agent: RichAgentStatus): string => `${agent.id}:${agent.enabled}:${agent.available}:${agent.installed}`);
                }
              }
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }
            .width('100%');

            // Projects section with custom ProjectIconMark & picker + Folder browser
            Column({ space: 8 }) {
              Row() {
                Text(hostAdminStrings(this.strings.language).hostSectionProjects)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });
                Blank();
                if (this.online()) {
                  Text(`+ ${providersThemesStrings(this.strings.language).openProjectLabel}`)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .onClick((): void => { this.showFolderBrowser = true; });
                }
              }
              .width('100%');

              if (this.projects().length > 3) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'search', iconSize: 14, tint: this.palette.ink3 });
                  TextInput({
                    text: this.projectQuery,
                    placeholder: providersThemesStrings(this.strings.language).filterProjectsPlaceholder,
                  })
                    .layoutWeight(1)
                    .backgroundColor(Color.Transparent)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .padding(0)
                    .onChange((val: string): void => { this.projectQuery = val; });
                  if (this.projectQuery.length > 0) {
                    Stack({ alignContent: Alignment.Center }) {
                      YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
                        .accessibilityLevel('no-hide-descendants');
                    }
                    .width(32)
                    .height(32)
                    .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
                    .accessibilityRole(AccessibilityRoleType.BUTTON)
                    .accessibilityText(this.strings.nsClose)
                    .onClick((): void => { this.projectQuery = ''; });
                  }
                }
                .width('100%')
                .constraintSize({ minHeight: 40 })
                .padding({ left: 12, right: 6, top: 4, bottom: 4 })
                .borderRadius(10)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line });
              }

              Column() {
                if (this.filteredProjects().length === 0) {
                  Text(hostAdminStrings(this.strings.language).hostNoProjects)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .padding(14);
                } else {
                  ForEach(this.filteredProjects(), (project: Project, idx: number) => {
                    Column() {
                      if (idx > 0) {
                        Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      }
                      Row({ space: 10 }) {
                        Stack() {
                          ProjectIconMark({
                            icon: project.icon,
                            markSize: 20,
                            repo: project.isRepository,
                            palette: this.palette,
                          });
                        }
                        .width(34).height(34).borderRadius(9)
                        .backgroundColor(this.palette.subtle)
                        .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
                        .accessibilityRole(AccessibilityRoleType.BUTTON)
                        .accessibilityText(projectStrings(this.strings.language).customizeIcon)
                        .onClick((): void => {
                          if (this.online()) { this.iconPickerProject = project; this.showIconPicker = true; }
                        });

                        Column({ space: 2 }) {
                          Row({ space: 6 }) {
                            Text(project.name)
                              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink)
                              .maxLines(1);
                            if (this.projectSessionCount(project.path) > 0) {
                              Text(`${this.projectSessionCount(project.path)}`)
                                .fontSize(scaledFont(11, this.store.textSizeIndex))
                                .fontColor(this.palette.ink3)
                                .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                                .borderRadius(999)
                                .backgroundColor(this.palette.subtle);
                            }
                          }
                          Text(project.path)
                            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontColor(this.palette.ink3)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);

                        if (this.online()) {
                          YuyuIcon({ icon: 'appearance', iconSize: 15, tint: this.palette.ink3 });
                        }
                      }
                      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                      .width('100%')
                      .onClick((): void => {
                        if (this.online()) { this.iconPickerProject = project; this.showIconPicker = true; }
                      });
                    }
                  }, (project: Project): string => `${project.path}:${project.name}:${project.icon?.kind ?? ''}:${project.icon?.value ?? ''}`);
                }
              }
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }
            .width('100%');

            // On this computer (g11-computers hi-fi IA: Model Providers, SSH Servers, Cloud Sync, Memory, Remote Access)
            Column({ space: 8 }) {
              Text(providersThemesStrings(this.strings.language).onThisComputerSection)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column() {
                this.ManageRow('plug', providersThemesStrings(this.strings.language).providersTitle, 'providers');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('server', providersThemesStrings(this.strings.language).sshTitle, 'ssh');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('cloud', providersThemesStrings(this.strings.language).syncTitle, 'sync');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('brain', hostAdminStrings(this.strings.language).hostManageMemory, 'memory');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('terminal', terminalPageText(this.strings.language).terminal, 'terminal');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('shield', providersThemesStrings(this.strings.language).remoteAccessTitle, 'remoteAccess');
              }
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }
            .width('100%');

            // Manage hub section (Settings index)
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).hostSectionManage)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column() {
                if (this.showFiles) {
                  this.ManageRow('folder', (): string => hostFilesCopy(this.strings.language).hostManageFiles, 'files');
                  Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                }
                this.ManageRow('phone', (): string => devicePreviewText(this.strings.language).devices, 'devices');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('sliders', hostAdminStrings(this.strings.language).hostManageGeneral, 'general');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('sparkles', hostAdminStrings(this.strings.language).hostManageAgents, 'agents');
                if (this.rolesAvailable) {
                  Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                  this.ManageRow('user', '', 'roles');
                }
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('wrench', hostAdminStrings(this.strings.language).hostManageHarnesses, 'harnesses');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('computer', hostAdminStrings(this.strings.language).hostManageComputerUse, 'computerUse');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.StorageEntry();
                this.ManageRow('bell', hostAdminStrings(this.strings.language).hostManageNotifications, 'notifications');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('globe', hostAdminStrings(this.strings.language).hostManageSharing, 'sharing');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('apps', hostAdminStrings(this.strings.language).hostManagePlugins, 'plugins');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('download', hostAdminStrings(this.strings.language).hostManageUpdates, 'updates', this.updateBadgeText());
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('bug', hostAdminStrings(this.strings.language).hostManageDiagnostics, 'diagnostics');
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow(
                  'lock',
                  this.strings.language === 'zh-CN' ? '产物页面权限' : 'Page permissions',
                  'artifactsPermissions',
                );
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow(
                  'phone',
                  this.strings.language === 'zh-CN' ? '移动设备' : 'Mobile devices',
                  'mobileDevices',
                );
                Divider().color(this.palette.lineSubtle).margin({ left: 44 });
                this.ManageRow('archive', hostAdminStrings(this.strings.language).hostManageArchived, 'archived');
              }
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }
            .width('100%');

            // Relay route preference & Remove computer
            Column({ space: 10 }) {
              Text(hostAdminStrings(this.strings.language).hostSectionConnection)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column({ space: 10 }) {
                // Active failover / primary status row
                if (this.activeRouteInfo() !== null && this.host()?.connection !== 'offline') {
                  Row({ space: 8 }) {
                    Text(this.activeRouteInfo()!.isFailover
                      ? relayComboStrings(this.strings.language).routeFailoverBadge
                        .replace('%d', String(this.activeRouteInfo()!.activeRank ?? 2))
                      : (this.host()?.connection === 'direct'
                        ? relayComboStrings(this.strings.language).routeBadgeDirect
                        : relayComboStrings(this.strings.language).routePrimaryOnline))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.activeRouteInfo()!.isFailover ? this.palette.warning : this.palette.success)
                      .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
                      .backgroundColor(this.activeRouteInfo()!.isFailover ? this.palette.warningTint : this.palette.successTint)
                      .borderRadius(999);
                    Blank();
                    if (this.host()?.latencyMs !== null && this.host()?.latencyMs !== undefined) {
                      Text(`${this.host()?.latencyMs ?? ''} ms`)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);

                  if (this.activeRouteInfo()!.isFailover && this.activeRouteInfo()!.primarySlot !== null) {
                    Text(relayComboStrings(this.strings.language).routeFailoverDetail.replace(
                      '%s',
                      this.chainItemLabel(this.activeRouteInfo()!.primarySlot!),
                    ))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                      .backgroundColor(this.palette.warningTint)
                      .borderRadius(9)
                      .width('100%');
                  }
                }

                // Active host relay chain pills
                if (this.relayChain().length > 0) {
                  Flex({ wrap: FlexWrap.Wrap }) {
                    ForEach(this.relayChain(), (item: HostRelayChainItem) => {
                      Text(`${item.rank !== null ? `#${item.rank} ` : ''}${this.chainItemLabel(item)}`)
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontWeight(item.active ? FontWeight.Medium : FontWeight.Regular)
                        .fontColor(item.active ? this.palette.primaryInk : this.palette.ink2)
                        .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                        .backgroundColor(item.active ? this.palette.primaryBg : this.palette.subtle)
                        .borderRadius(999)
                        .margin({ right: 6, bottom: 6 });
                    }, (item: HostRelayChainItem) => `hv-chain/${item.slot}/${item.active}/${item.rank ?? 'auto'}`);
                  }
                  .width('100%');
                }

                if (PRO_RELAY || this.relayChain().length > 1) {
                  Row() {
                    Text(relayComboStrings(this.strings.language).routeOverrideLabel)
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink);
                  }
                  .width('100%');

                  Row({ space: 8 }) {
                    this.RelayChoicePill('follow', relayComboStrings(this.strings.language).routeOverrideFollow,
                      this.routeUi().mode === 'follow');
                    this.RelayChoicePill('auto', relayComboStrings(this.strings.language).routeOverrideAuto,
                      this.routeUi().mode === 'auto');
                    this.RelayChoicePill(this.defaultPreferRoute(), relayComboStrings(this.strings.language).routeOverridePrefer,
                      this.routeUi().mode === 'prefer');
                  }
                  .width('100%');

                  if (this.routeUi().mode === 'prefer' && this.relayChain().length > 0) {
                    Flex({ wrap: FlexWrap.Wrap }) {
                      ForEach(this.relayChain(), (item: HostRelayChainItem) => {
                        Text(this.chainItemLabel(item))
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontWeight(this.routeUi().preferredSlot === item.slot ? FontWeight.Medium : FontWeight.Regular)
                          .fontColor(this.routeUi().preferredSlot === item.slot ? this.palette.onFill : this.palette.ink2)
                          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                          .backgroundColor(this.routeUi().preferredSlot === item.slot ? this.palette.control : this.palette.subtle)
                          .borderRadius(999)
                          .margin({ right: 6, bottom: 6 })
                          .onClick((): void => {
                            this.store.setHostRelayPreference(this.hostId, hostRelayRouteFromSlot(item.slot));
                          });
                      }, (item: HostRelayChainItem) => `hv-pick/${item.slot}/${this.routeUi().preferredSlot ?? ''}`);
                    }
                    .width('100%');
                  }
                }

                // Remote Desktop cross-network QoS path
                if (this.relayChain().length > 0) {
                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                  Row({ space: 8 }) {
                    Text(relayComboStrings(this.strings.language).routeRdPathTitle)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                    Blank();
                    Text(this.rdPathText())
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.rdPathInfo()?.directOrP2pOnly === true ? this.palette.warning : this.palette.ink2)
                      .maxLines(2)
                      .textAlign(TextAlign.End)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Top);
                }
              }
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');

              if (this.confirmRemoveHost) {
                Column({ space: 8 }) {
                  Text(hostAdminStrings(this.strings.language).hostRemoveConfirm)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                  Row({ space: 10 }) {
                    Button(hostAdminStrings(this.strings.language).cancel)
                      .constraintSize({ minHeight: 42 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(42)).borderRadius(10).layoutWeight(1)
                      .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                      .onClick((): void => { this.confirmRemoveHost = false; });
                    Button(hostAdminStrings(this.strings.language).remove)
                      .constraintSize({ minHeight: 42 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(42)).borderRadius(10).layoutWeight(1)
                      .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                      .onClick((): void => this.removeConfirmedHost());
                  }
                }
                .padding(14)
                .borderRadius(14)
                .backgroundColor(this.palette.dangerTint)
                .border({ width: 0.5, color: this.palette.dangerBorder })
                .width('100%');
              } else {
                Button(hostAdminStrings(this.strings.language).hostRemoveComputer)
                  .width('100%')
                  .height(44)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.dangerStrong)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.dangerBorder })
                  .borderRadius(14)
                  .onClick((): void => this.askRemove());
              }
            }
            .id('host-network:' + this.hostId)
            .width('100%');
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%')
        .constraintSize({ maxWidth: 760 });
      }
      .id('host-detail:' + this.hostId)
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off)
      .initialOffset({ xOffset: 0, yOffset: this.scroll.offsetOf(this.routeId) })
      .onDidScroll((): void => this.scroll.moved(this.routeId, this.scroller.currentOffset().yOffset));

      // Separate zero-size sheet anchors so ArkUI binds each modal independently.
      Column().width(0).height(0).bindSheet($$this.showRenameSheet, this.RenameSheet, {
        height: SheetSize.FIT_CONTENT,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.showFolderBrowser, this.FolderBrowserModal, {
        height: SheetSize.LARGE,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.showIconPicker, this.IconPickerModal, {
        height: SheetSize.LARGE,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
        onDisappear: (): void => {
          this.showIconPicker = false;
          this.iconPickerProject = null;
        },
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
    }
  }
}
