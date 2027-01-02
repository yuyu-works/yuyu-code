import {
  compareSemver, directOnlyUnreachableDetailText, formatDeviceJoinHosts, formatDiskBytes, formatRecordingElapsed, formatLoadPercent, formatSponsorRouteLabel, hostMemoryPercent, initialAccountState,
  IOS_PARITY_UI, sanitizeOfficialRegionLabel, TEAM_INSTANCES, trackerIsRestarting, trackerIsRestartTimedOut, updateTargetVersion,
} from '@yuyu/kit';
import type { AccountComputer, AccountViewState, DeviceJoinHost, HostSummary, RichAgentStatus, TeamDeskState } from '@yuyu/kit';
import { Drawer, DrawerBar } from '../../components/Drawer';
import { GlassButton, TitlePill } from '../../components/GlassParts';
import { HostIcon } from '../../components/HostIcon';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { YuyuIcon } from '../../components/YuyuIcon';
import {
  ACCOUNT_COMPUTERS_KEY, AccountComputersState, emptyAccountComputers, emptyOwnRelayComputers,
  OWN_RELAY_COMPUTERS_KEY, OwnRelayComputersState,
} from '../../state/AccountComputers';
import { ACCOUNT_STATE_KEY } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, instanceStore, InstanceViewSnapshot } from '../../state/InstanceStore';
import { emptyRelaySnapshot, RELAY_REGION_STATE_KEY, RelayRegionSnapshot } from '../../state/RelayRegionStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { TEAM_STATE_KEY } from '../../state/TeamState';
import { damagedPairingsStrings } from '../../theme/DamagedPairingsStrings';
import { hostAdminStrings } from '../../theme/HostAdminStrings';
import { mcpStrings } from '../../theme/McpStrings';
import { BarSize, DrawerSize, HomeSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { providersThemesStrings } from '../../theme/ProvidersThemesStrings';
import { sessionStrings } from '../../theme/SessionStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { connectionSponsorStrings } from '../ConnectionStrings';
import { hostStorageStrings } from '../HostStorageStrings';
import { yuyuAppText } from '../YuyuAppText';
import { devicePreviewText } from '../YuyuDeviceText';
import { hostFilesCopy } from '../YuyuHostFilesText';
import { yuyuInstanceCopy } from '../YuyuInstanceText';
import { pairingText } from '../YuyuPairingText';
import { partsWords } from '../YuyuParityText';
import { terminalPageText } from '../YuyuProjectToolsText';
import { roleText } from '../YuyuRoleText';
import { computerWaitingCount } from '../YuyuWaitingText';
import {
  addComputerLinks, chosenComputer, computerDiscovery, computerFigure, computerOfflineTime, computerPickKey,
  computersModel, computerSyncDetail, computerTeams, MAX_COMPUTER_PICKS, pairingScope, selectedComputers, tabComputers,
} from './YuyuComputersModel';
import type {
  ComputerAction, ComputerDiscovery, ComputerFacts, ComputerRecording, ComputerRow, ComputersLink, ComputersView,
} from './YuyuComputersModel';
import { computersWords, ComputersWords } from './YuyuComputersText';

interface Line {
  title: string;
  icon: string;
  note?: string;
  platform?: string;
  status?: string;
  share?: number;
  quotaHost?: string;
  recording?: ComputerRecording;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
  key?: string;
  tap?: () => void;
}

interface Card {
  title?: string;
  lines: Line[];
  buttons?: Line[];
  footer?: string;
}

@Component
struct RecordingDuration {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop startedAt: number;
  @Prop ink: string;
  @State private now: number = 0;
  private timer: number = -1;

  aboutToAppear(): void {
    this.now = this.store.hostClockNow(this.hostId);
    this.timer = setInterval((): void => { this.now = this.store.hostClockNow(this.hostId); }, 1000);
  }

  aboutToDisappear(): void {
    clearInterval(this.timer);
    this.timer = -1;
  }

  build() {
    Text(formatRecordingElapsed(this.startedAt, this.now))
      .fontSize(scaledFont(TypeSize.facts, this.store.textSizeIndex)).fontColor(this.ink);
  }
}

@Component
export struct YuyuComputersPage {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  // The route remembers this tab's choice separately from the rest of the app.
  @Prop @Watch('revealChoice') choice: string = '';
  private chips: Scroller = new Scroller();
  @Prop @Watch('endSelection') adding: boolean = false;
  @Prop @Watch('syncDeviceJoinsViewing') advanced: boolean = false;
  @Prop @Watch('syncDeviceJoinsViewing') pageVisible: boolean = true;
  @Prop showBack: boolean = false;
  @Prop pairingsRead: boolean = false;
  @Prop @Watch('endSelection') actionEpoch: number = 0;
  @Prop facts: ComputerFacts[] = [];
  @StorageProp(INSTANCE_STATE_KEY) instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageProp(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageProp(ACCOUNT_COMPUTERS_KEY) @Watch('refreshPicks') devices: AccountComputersState = emptyAccountComputers();
  @StorageProp(OWN_RELAY_COMPUTERS_KEY) own: OwnRelayComputersState = emptyOwnRelayComputers();
  @StorageProp(RELAY_REGION_STATE_KEY) regions: RelayRegionSnapshot = emptyRelaySnapshot();
  @StorageProp(TEAM_STATE_KEY) teams: TeamDeskState | null = null;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('lockChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @State private refreshing: boolean = false;
  @State private pickingFor: string = '';
  @State private picked: string[] = [];
  private pulling: boolean = false;
  @State private drawerOpen: boolean = false;
  @State private drawerLocks: number = 0;
  @State private pulledUp: boolean = false;
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menuHost: string = '';
  private menuLocks: number = 0;
  private mounted: boolean = false;

  onChoose: (id: string) => void = () => {};
  onOpen: (link: ComputersLink) => Promise<void> = async () => {};
  onHost: (id: string, action: ComputerAction) => void = () => {};
  onAdvanced: (id: string) => void = () => {};
  onStopRecording: (target: ComputerRecording) => void = () => {};
  onQuota: (id: string) => void = () => {};
  onAgent: (id: string, agentId: string) => void = () => {};
  onRequestRemove: (id: string) => void = () => {};
  onReviewPairing: (key: string) => void = () => {};
  onConnect: (computer: AccountComputer) => void = () => {};
  onConnectAll: (computers: AccountComputer[], owner: string) => void = () => {};
  onConnectSelected: (keys: string[], scope: string) => void = () => {};
  onTeam: (serverId: string, teamId: string) => boolean = () => false;

  aboutToAppear(): void {
    this.mounted = true;
    this.syncDeviceJoinsViewing();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.store.setDeviceJoinsViewing(false);
  }

  private showingDeviceJoins(): boolean {
    if (!this.mounted || !IOS_PARITY_UI || !this.pageVisible || this.security.locked || securityLock.isLocked) {
      return false;
    }
    return !(this.advanced && this.view().chosen?.online === true);
  }

  private syncDeviceJoinsViewing(): void {
    this.store.setDeviceJoinsViewing(this.showingDeviceJoins());
  }

  private words(): ComputersWords {
    return computersWords(this.strings.language);
  }

  private view(): ComputersView {
    return computersModel(this.store, this.pairingsRead, this.choice, this.facts, this.instance.policy);
  }

  private owner(): string {
    if (this.account.status !== 'signedIn' ||
      (this.account.instanceId && this.account.instanceId !== this.instance.activeId)) return '';
    return this.account.reading?.account.id ?? '';
  }

  private discovery(): ComputerDiscovery {
    return computerDiscovery(this.owner(), this.devices, this.own, this.instance.policy, this.adding);
  }

  private route(host: HostSummary): string {
    const s = this.strings;
    const copy = sessionStrings(s.language);
    if (host.connectionReason === 'removed' || host.connectionReason === 'rejected') return copy.removed;
    if (host.signal === 'connecting') return s.connecting;
    if (host.signal === 'reconnecting') return hostAdminStrings(s.language).reconnecting;
    if (host.connectionReason === 'update_client') return copy.updateClient;
    if (host.connectionReason === 'update_host') return copy.updateHost;
    if (host.signal === 'unreachable' && host.connectionReason === 'company_relay') return yuyuInstanceCopy(s.language).ownRelayDenied;
    if (host.signal === 'unreachable') return s.hostsCantConnect;
    if (host.signal === 'offline' || host.connection === 'offline') return s.hostsOffline;
    if (host.connection === 'direct') return s.hostsOnline + ' · ' + providersThemesStrings(s.language).localNetworkLabel;
    if (host.relayIsOwn) return s.hostsOnline + ' · ' + s.hostsRouteOwnBadge;
    const region = sanitizeOfficialRegionLabel(host.relayRegion, '');
    if (this.regions.sponsorRows.some(item => item.origin === host.relayOrigin)) {
      const copy = connectionSponsorStrings(s.language);
      return s.hostsOnline + ' · ' + formatSponsorRouteLabel(region, copy.sponsorNode, copy.sponsorNodeRegion);
    }
    return s.hostsOnline + ' · ' + (region ? s.hostsRelayRegion.replace('%s', region) : s.hostsRouteOfficialBadge);
  }

  private meters(row: ComputerRow): string {
    const h = hostAdminStrings(this.strings.language);
    const load = this.store.hostLoadState(row.id)?.load;
    const parts: string[] = [];
    const cpu = load?.cpu.percent ?? row.host.cpuPercent;
    const memory = load ? hostMemoryPercent(load.memory) : row.host.memoryPercent;
    if (cpu !== undefined) parts.push(h.loadCpu + ' ' + formatLoadPercent(cpu));
    if (memory !== undefined) parts.push(h.loadMemory + ' ' + formatLoadPercent(memory));
    if (load?.disk) parts.push(h.loadDiskFree + ' ' + formatDiskBytes(load.disk.free));
    return parts.join(' · ');
  }

  private activity(row: ComputerRow): string {
    const s = this.strings;
    if (row.state === 'unsupported') return this.words().unsupported;
    if (row.state === 'failed') return this.words().sessionsFailed;
    if (row.state === 'reading') return sessionStrings(s.language).loading;
    if (!row.counts || !row.online) return '';
    const parts: string[] = [];
    if (row.counts.waiting) parts.push(computerWaitingCount(s.language, row.counts.waiting));
    if (row.counts.running) parts.push(row.counts.running + s.hostsRunningSuffix);
    return parts.join(' · ');
  }

  private openAction(row: ComputerRow, action: ComputerAction): void {
    const live = this.view().rows.find(item => item.id === row.id);
    if (!live || live.generation !== row.generation || live.host.pairedAt !== row.host.pairedAt) return;
    if (!live.menu.includes(action) && !live.quick.includes(action) && !live.status.includes(action) &&
      !live.sections.some(section => section.group !== 'later' && section.actions.includes(action))) return;
    if (action === 'remove') this.onRequestRemove(row.id);
    else this.onHost(row.id, action);
  }

  private requestIdentity(): string {
    const card = this.store.frontPairingRequest;
    if (!card) return '';
    return JSON.stringify([card.key, card.targets.map(target => [target.hostId, this.store.hostConnectionGeneration(target.hostId)])]);
  }

  private lockChanged(): void {
    if (this.security.locked) this.endSelection();
    if (this.security.locked || (this.menuOpen && this.menuLocks !== securityLock.lockCount) ||
      (this.drawerOpen && this.drawerLocks !== securityLock.lockCount)) {
      this.menuOpen = false;
      this.menuHost = '';
      this.drawerOpen = false;
      this.pulledUp = false;
    }
    this.syncDeviceJoinsViewing();
  }

  private capture(tap?: () => void, locks?: number): () => void {
    const epoch = this.actionEpoch;
    return (): void => {
      if (locks !== undefined && locks !== securityLock.lockCount) return;
      if (!this.security.locked && !securityLock.isLocked && epoch === this.actionEpoch) tap?.();
    };
  }

  private configuredAgents(id: string): RichAgentStatus[] {
    const groups = new Map<string, RichAgentStatus[]>();
    for (const agent of this.store.hostRichAgents(id)) {
      if (!agent.installed || agent.outdated || agent.uninstalled || agent.registered === false) continue;
      const key = agent.harnessId ?? agent.id;
      const group = groups.get(key);
      if (group) group.push(agent);
      else groups.set(key, [agent]);
    }
    const result: RichAgentStatus[] = [];
    groups.forEach((group: RichAgentStatus[]): void => {
      for (const agent of group) result.push(agent);
    });
    return result;
  }

  private action(row: ComputerRow, action: ComputerAction): Line {
    const s = this.strings;
    const h = hostAdminStrings(s.language);
    const p = providersThemesStrings(s.language);
    const w = this.words();
    const line: Line = {
      title: '', icon: '', key: JSON.stringify([row.id, row.host.pairedAt, row.generation, action]),
      tap: (): void => {
        if (!this.adding && this.selected() === row.id) this.openAction(row, action);
      },
    };
    switch (action) {
      case 'network':
        line.title = h.loadNetwork;
        line.icon = 'relay';
        line.status = this.route(row.host);
        line.note = this.store.hostDetails(row.id)?.system;
        if (row.host.latencyMs !== null && row.host.latencyMs !== undefined) {
          line.status += ' · ' + row.host.latencyMs + ' ms';
        }
        break;
      case 'load':
        line.title = h.loadTitle;
        line.icon = 'activity';
        line.note = this.meters(row);
        break;
      case 'terminal': line.title = terminalPageText(s.language).terminal; line.icon = 'terminal'; break;
      case 'files': line.title = hostFilesCopy(s.language).hostManageFiles; line.icon = 'folder'; break;
      case 'devices': line.title = devicePreviewText(s.language).devices; line.icon = 'phone'; break;
      case 'remoteDesktop':
      case 'screenSetup': line.title = w.screen; line.icon = 'pointer'; break;
      case 'sessions':
      case 'saved':
        line.title = action === 'saved' ? w.saved : s.tabSessions;
        line.icon = 'sessions';
        line.status = row.counts?.total.toString();
        line.note = this.activity(row);
        break;
      case 'agents':
        line.title = mcpStrings(s.language).allAgents;
        line.icon = 'layers';
        if (this.store.hostRichAgentsByHost[row.id]) line.status = String(this.configuredAgents(row.id).length);
        break;
      case 'providers':
        line.title = p.providersTitle;
        line.icon = 'plug';
        line.status = this.store.hostProvidersByHost[row.id]?.length.toString();
        break;
      case 'roles':
        line.title = roleText(s.language).roles;
        line.icon = 'users';
        if (row.roleCount) line.status = String(row.roleCount);
        break;
      case 'harnesses':
        line.title = w.harnesses;
        line.icon = 'terminal';
        const installed = this.store.hostRichAgents(row.id).filter(agent =>
          !agent.custom && agent.installed && !agent.outdated && !agent.uninstalled).length;
        if (installed) line.status = w.installedCount.replace('%d', String(installed));
        break;
      case 'general':
        line.title = w.defaults;
        line.icon = 'new-session';
        const defaultId = this.store.hostSettings(row.id)?.general?.defaultAgent;
        if (defaultId) {
          line.note = this.store.hostRichAgents(row.id).find(agent => agent.id === defaultId)?.name ??
            this.store.agentDisplayName(row.id, defaultId);
        }
        break;
      case 'memory':
        line.title = h.hostManageMemory;
        line.icon = 'brain';
        if (row.summary?.memoryOn === false) line.status = w.off;
        else if (row.summary?.memoryOn) {
          line.status = row.summary.memories?.toString() ?? w.on;
          line.note = row.summary.memories === undefined ? w.countNotRead : w.on;
        } else line.note = w.notRead;
        break;
      case 'ssh':
        line.title = p.sshTitle;
        line.icon = 'server';
        if (!row.online) break;
        if (row.summary?.vaultOn === false) {
          line.status = w.off;
          break;
        }
        line.status = row.summary?.servers?.toString();
        // The vault snapshot reports enablement and servers, not the keychain's lock state.
        line.note = row.summary?.vaultOn ? w.vaultOn : w.notRead;
        const now = Date.now();
        const leases = this.store.sshLeasesByHost[row.id]?.filter(lease =>
          lease.expiresAt === null || this.store.onPhoneClock(row.id, lease.expiresAt) > now);
        const inUse = row.summary?.leases ?? leases?.length;
        if (inUse) {
          const note = w.leasesInUse.replace('%d', String(inUse));
          if (line.status) line.note += ' · ' + note;
          else line.status = note;
        }
        break;
      case 'commands': line.title = sessionStrings(s.language).commands; line.icon = 'code'; break;
      case 'workflows':
        line.title = s.youWorkflows;
        line.icon = 'workflow';
        if (this.store.workflowsLoadedByHost[row.id] && !this.store.workflowsErrorByHost[row.id]) {
          line.status = String(this.store.workflowsForHost(row.id).length);
        }
        break;
      case 'permissions':
        line.title = w.permissions;
        line.icon = 'shield';
        if (row.summary?.pages !== undefined && row.summary.devicesAllowed !== undefined) {
          line.status = w.alwaysAllowed.replace('%d', String(row.summary.pages + row.summary.devicesAllowed));
        } else line.note = w.notRead;
        break;
      case 'artifactsPermissions':
        line.title = w.pageAccess;
        line.icon = 'lock';
        const pages = row.summary?.pages;
        if (pages === undefined) line.note = w.notRead;
        else line.status = pages === 1 ? w.oneAllowedPage : w.allowedPages.replace('%d', String(pages));
        break;
      case 'mobileDevices':
        line.title = w.deviceAccess;
        line.icon = 'phone';
        if (row.summary?.devicesAllowed === undefined) line.note = w.notRead;
        else line.status = w.alwaysAllowed.replace('%d', String(row.summary.devicesAllowed));
        break;
      case 'developerTools': line.title = w.developer; line.icon = 'branch'; line.note = w.developerHint; break;
      case 'plugins': line.title = h.hostManagePlugins; line.icon = 'apps'; break;
      case 'computerUse': line.title = h.hostManageComputerUse; line.icon = 'computer'; break;
      case 'notifications': line.title = h.hostManageNotifications; line.icon = 'bell'; break;
      case 'remoteAccess':
        line.title = w.remote;
        line.icon = 'shield-check';
        const devices = row.summary?.devices;
        if (devices !== undefined) line.status = devices === 1 ? w.oneDevice : w.deviceCount.replace('%d', String(devices));
        else if (row.online) line.note = w.notRead;
        break;
      case 'sharing': line.title = h.hostManageSharing; line.icon = 'globe'; break;
      case 'storage':
        line.title = s.youStorage;
        line.icon = 'database';
        const bytes = row.summary?.bytes;
        if (bytes !== undefined) line.status = formatDiskBytes(bytes);
        else line.note = w.notRead;
        break;
      case 'importSessions': line.title = hostStorageStrings(s.language).imports; line.icon = 'download'; break;
      case 'sync':
        line.title = p.syncTitle;
        line.icon = 'cloud';
        const state = row.summary?.sync;
        if (row.summary?.pending) line.status = w.pending.replace('%d', String(row.summary.pending));
        else if (state === 'synced') line.status = p.syncStatusSynced;
        else if (state === 'syncing') line.status = p.syncStatusSyncing;
        else if (state === 'off') line.status = w.off;
        else if (state === 'noKey') line.status = p.syncStatusUninitialized;
        else if (state === 'error') line.status = p.syncStatusError;
        else if (state) line.status = computerSyncDetail(state, s.language);
        break;
      case 'updates':
        line.title = h.hostManageUpdates;
        line.icon = 'download';
        const update = this.store.hostUpdateTrackersByHost[row.id]?.status;
        if (update) line.note = updateTargetVersion(update);
        break;
      case 'diagnostics':
        line.title = w.advanced;
        line.icon = 'wrench';
        line.note = w.advancedHint;
        line.tap = (): void => {
          if (this.selected() === row.id && this.store.hostConnectionGeneration(row.id) === row.generation) {
            this.onAdvanced(row.id);
          }
        };
        break;
      case 'details': line.title = s.hostsDetails; line.icon = 'info'; break;
      case 'archived': line.title = h.hostManageArchived; line.icon = 'archive-box'; break;
      case 'newSession': line.title = w.newHere; line.icon = 'new-session'; break;
      case 'rename': line.title = yuyuAppText(s.language).renameHost; line.icon = 'edit'; break;
      case 'retry': line.title = s.hostsReconnect; line.icon = 'refresh'; break;
      case 'remove': line.title = s.hostsRemoveFromDevice; line.icon = 'unlink'; line.danger = true; break;
    }
    return line;
  }

  private updateSummary(item: Line, rows: ComputerRow[]): void {
    const revision = this.store.hostUpdatesRevision;
    void revision;
    const agentRevision = this.store.hostAdminRevision;
    void agentRevision;
    const visible = new Set<string>(rows.map(row => row.id));
    let latest = '';
    let count = 0;
    for (const host of this.store.fleetUpdateSummary().primaryHosts) {
      if (!visible.has(host.id) || !host.canTrigger || (host.phase !== 'ready' && host.phase !== 'available')) continue;
      const version = host.targetVersion;
      if (!version || version === this.store.hostUpdateTrackersByHost[host.id]?.status?.dismissed) continue;
      count++;
      if (!latest || compareSemver(version, latest) > 0) latest = version;
    }
    const agents = this.store.agentUpdates().groups().filter(group => group.pending).length;
    if (!count && !agents) return;
    const words = this.words();
    const parts: string[] = [];
    if (latest) parts.push(words.updateVersion.replace('%s', latest));
    if (agents) parts.push(agents === 1 ? words.oneAgent : words.agentCount.replace('%d', String(agents)));
    item.note = parts.join(' · ');
    item.status = String(count + agents);
  }

  private link(target: ComputersLink, view?: ComputersView): Line {
    const s = this.strings;
    const w = this.words();
    const h = hostAdminStrings(s.language);
    const item: Line = { title: '', icon: '', key: target, tap: (): void => {
      if (target === 'download' && !this.instance.policy.allowOfficialWebsiteLinks) return;
      if (!TEAM_INSTANCES && (target === 'servers' || (target === 'invite' && !this.teams?.hosted))) return;
      if (target === 'servers' || target === 'invite') this.drawerOpen = false;
      this.onOpen(target);
    } };
    switch (target) {
      case 'add': item.title = s.addComputer; item.icon = 'plus'; break;
      case 'refresh': item.title = s.retry; item.icon = 'refresh'; break;
      case 'usage': item.title = s.tabUsage; item.icon = 'usage'; item.note = w.limits; break;
      case 'network':
        item.title = h.loadNetwork;
        item.icon = 'relay';
        item.note = w.routes;
        const routes = view?.rows.filter(row => row.online).length ?? 0;
        if (routes) item.status = routes === 1 ? w.oneRoute : w.routeCount.replace('%d', String(routes));
        break;
      case 'updates':
        item.title = h.hostManageUpdates;
        item.icon = 'download';
        if (view) this.updateSummary(item, view.rows);
        break;
      case 'otherAccounts':
        item.title = sessionStrings(s.language).otherAccount;
        item.icon = 'users';
        if (view?.other) item.status = String(view.other);
        break;
      case 'scan': item.title = w.scan; item.icon = 'scan'; break;
      case 'code': item.title = w.code; item.icon = 'keyboard'; break;
      case 'ownRelay': item.title = w.own; item.icon = 'relay'; break;
      case 'download': item.title = w.send; item.icon = 'send-up'; break;
      case 'servers': item.title = yuyuInstanceCopy(s.language).serverSwitcherTitle; item.icon = 'server-stack'; break;
      case 'invite': item.title = w.invite; item.icon = 'users'; break;
      case 'back': item.title = s.back; item.icon = 'back'; break;
      case 'damaged': item.title = s.hostStorageFailed; item.icon = 'alert'; break;
    }
    return item;
  }

  private notices(cards: Card[], view: ComputersView): void {
    const s = this.strings;
    if (view.state === 'failed' || this.store.hostStorageError) {
      const line = this.link('damaged');
      const damaged = damagedPairingsStrings(s.language);
      const n = this.store.unreadableHostIds.length;
      if (this.store.hostsUnread) line.title = damaged.closedTitle;
      else if (n) line.title = n === 1 ? damaged.oneDamaged : damaged.manyDamaged.replace('%d', String(n));
      cards.push({ lines: [line] });
    }
    const knownHosts: DeviceJoinHost[] = this.store.hosts.map((host: HostSummary): DeviceJoinHost => ({
      hostId: host.id,
      hostName: host.name,
      platform: host.platform,
    }));
    for (const join of this.store.deviceJoins) {
      const copy = pairingText(s.language);
      const hostLabels = formatDeviceJoinHosts(join, knownHosts, s.language);
      cards.push({ lines: [{ title: copy.joined.replace('%t', new Date(join.receivedAt).toLocaleTimeString())
        .replace('%d', () => join.name).replace('%h', () => hostLabels.join(s.language === 'zh-CN' ? '、' : ', ')),
        icon: 'shield', note: copy.manage }] });
    }
    const card = this.store.frontPairingRequest;
    if (card) {
      const key = card.key;
      const identity = this.requestIdentity();
      const pending: Line = {
        key: identity, title: s.hostsPendingApprovalTitle.replace('{count}', String(Math.max(1, this.store.pendingPairingCount))),
        icon: 'shield', note: s.hostsPendingApprovalBody.replace('{device}', () => card.device.name)
          .replace('{host}', () => card.targets.map(target => target.hostName).join(', ')),
        tap: (): void => { if (this.requestIdentity() === identity) this.onReviewPairing(key); },
      };
      cards.push({ lines: [pending] });
    }
  }

  private diagnostics(cards: Card[], row: ComputerRow): void {
    const attempt = row.summary?.diagnostics;
    if (!row.online || attempt === undefined) return;
    const status = this.store.hostDiagnostics(row.id);
    const copy = hostAdminStrings(this.strings.language);
    const recording = status?.recording;
    if (recording) {
      const target: ComputerRecording = { host: row.id, locks: securityLock.lockCount, attempt,
        startedAt: recording.startedAt, sessionId: recording.sessionId };
      cards.push({ lines: [{ title: copy.recordingBannerTitle, icon: 'timer', recording: target,
        status: copy.stopAndReport, tap: (): void => this.onStopRecording(target) }] });
    }
    if (status?.debugMode) {
      cards.push({ lines: [this.diagnosticsLink(row, copy.debugModeBanner)] });
    } else if (!this.advanced) {
      cards.push({ lines: [this.diagnosticsLink(row)] });
    }
  }

  private diagnosticsLink(row: ComputerRow, debugTitle?: string): Line {
    const pairing = this.store.hostPairingKey(row.id);
    return {
      key: JSON.stringify([row.id, pairing, row.host.pairedAt, row.generation, debugTitle ? 'debug' : 'diagnostics']),
      title: debugTitle ?? this.words().logs, icon: 'bug', status: debugTitle ? this.strings.hostsDetails : undefined,
      tap: (): void => {
        if (!this.adding && this.selected() === row.id && this.store.hostPairingKey(row.id) === pairing) {
          this.openAction(row, 'diagnostics');
        }
      },
    };
  }

  private advancedCards(row: ComputerRow): Card[] {
    const h = hostAdminStrings(this.strings.language);
    const list: Card[] = [];
    const proxy = this.store.hostSettings(row.id)?.proxy;
    const open = (): void => this.openAction(row, 'diagnostics');
    if (proxy) {
      const mode = proxy.mode === 'off' ? h.proxyDirect : proxy.mode === 'custom' ? h.proxyCustom : h.proxySystem;
      list.push({ title: h.loadNetwork, lines: [{ title: h.proxySectionTitle, icon: 'globe', status: mode, tap: open }] });
    }
    this.diagnostics(list, row);
    list.push({ lines: [this.diagnosticsLink(row)] });
    if (row.sections.some(group => group.actions.includes('sharing'))) {
      list.push({ title: this.strings.accountThisComputer, lines: [this.action(row, 'sharing')] });
    }
    const local: Line[] = [];
    if (row.menu.includes('rename')) {
      const rename = this.action(row, 'rename');
      rename.note = row.host.name;
      local.push(rename);
    }
    if (row.menu.includes('remove')) local.push(this.action(row, 'remove'));
    if (local.length > 0) list.push({ lines: local });
    return list;
  }

  private detail(cards: Card[], row: ComputerRow): void {
    const s = this.strings;
    const w = this.words();
    const section = hostAdminStrings(s.language);
    if (row.online) {
      if (row.state === 'unsupported' || row.detailsFailed) {
        cards.push({ lines: [{ title: row.state === 'unsupported' ? w.unsupported : w.detailsFailed, icon: 'computer' }] });
      }
      cards.push({ lines: row.status.map(action => this.action(row, action)),
        buttons: row.quick.map(action => this.action(row, action)) });
      this.diagnostics(cards, row);
    } else {
      const status: Line = { icon: 'wifi-off', title: this.route(row.host) };
      if (row.removed) {
        cards.push({ lines: [status, this.link('scan'), this.action(row, 'remove')] });
        return;
      }
      const tracker = this.store.hostUpdateTrackersByHost[row.id];
      if (tracker && trackerIsRestarting(tracker) && !trackerIsRestartTimedOut(tracker)) {
        cards.push({ lines: [{ title: w.restarting, icon: 'refresh' }] });
      } else if (row.menu.includes('retry')) {
        const directOnly = this.store.isDirectOnlyUnreachableHost(row.id);
        const last = computerOfflineTime(row.summary?.lastOnline, s.language, Date.now());
        const since = computerOfflineTime(this.store.hostOfflineSince[row.id], s.language, Date.now());
        if (last) status.status = w.lastOnline.replace('%s', last);
        else if (since && !row.host.connectionReason && !directOnly) status.title = s.homeHeaderOfflineSince.replace('{when}', since);
        else if (since) status.status = since;
        if (directOnly) status.note = directOnlyUnreachableDetailText(s.language, this.store.isPhoneDevice());
        else if (!row.host.connectionReason) status.note = w.away;
        const lines = [status, this.action(row, 'retry')];
        if (row.status.includes('diagnostics')) lines.push(this.diagnosticsLink(row));
        cards.push({ lines });
      } else cards.push({ lines: [status] });
    }
    for (const group of row.sections) {
      const lines: Line[] = [];
      if (group.actions.includes('agents') && row.online) {
        const agents = this.configuredAgents(row.id).slice(0, 3);
        for (const agent of agents) {
          const figure = computerFigure(row.id, row.summary, agent, this.store.planLimitDisplayMode, s.language,
            this.store.hostClockNow(row.id));
          const signedOut = agent.signIn === 'required' || agent.signIn === 'expired' || agent.credentialExpired;
          const status = agent.enabled === false ? w.off : signedOut ? section.agentNotSignedIn : figure?.text ?? w.missingLimit;
          lines.push({ title: agent.name, status, share: figure?.share, quotaHost: figure ? row.id : undefined, icon: 'sparkles', key: row.id + '/' + row.generation + '/' + agent.id,
            note: signedOut ? undefined : agent.account?.plan ?? agent.cli?.version,
            tap: (): void => {
              const live = this.view().chosen;
              if (live?.id === row.id && live.generation === row.generation && live.online &&
                live.sections.some(item => item.actions.includes('agents'))) this.onAgent(row.id, agent.id);
            } });
        }
      }
      for (const target of group.actions) {
        if (target === 'sharing' && group.actions.includes('diagnostics')) continue;
        const line = this.action(row, target);
        if (group.group === 'later') line.tap = undefined;
        lines.push(line);
      }
      const title = group.group === 'agents' ? providersThemesStrings(s.language).providersWizardStep3 :
        group.group === 'tools' ? w.tools : group.group === 'computer' ? s.accountThisComputer :
          group.group === 'later' ? w.later : s.tabSessions;
      cards.push({ title, lines });
    }
    if (row.state === 'offline') cards.push({ lines: [this.action(row, 'remove')] });
  }

  private selectionScope(): string {
    return this.adding ? pairingScope(this.owner(), this.instance.activeId, this.actionEpoch, securityLock.lockCount) : '';
  }

  private endSelection(): void {
    this.pickingFor = '';
    this.picked = [];
  }

  private refreshPicks(): void {
    if (!this.pickingFor) return;
    if (this.pickingFor !== this.selectionScope()) this.endSelection();
    else if (this.devices.status === 'ready' && this.picked.length && !selectedComputers(this.picked, this.discovery()).length) {
      this.picked = [];
    }
  }

  private pickLine(row: AccountComputer, scope: string): Line {
    const key = computerPickKey(row);
    const words = pairingText(this.strings.language);
    const checked = this.picked.includes(key);
    return { title: row.name, icon: 'computer', platform: row.platform, key: scope + key, checked,
      status: checked ? words.selected : words.choose, disabled: !checked && this.picked.length >= MAX_COMPUTER_PICKS,
      tap: (): void => {
        if (this.pickingFor !== scope || scope !== this.selectionScope() || !selectedComputers([key], this.discovery()).length) return;
        if (this.picked.includes(key)) this.picked = this.picked.filter(item => item !== key);
        else if (this.picked.length < MAX_COMPUTER_PICKS) this.picked = this.picked.concat(key);
      } };
  }

  private discovered(row: AccountComputer, own: boolean = false): Line {
    const s = this.strings;
    const line: Line = { title: row.name, icon: 'computer', key: row.id, platform: row.platform };
    const state = row.state;
    if (state.kind === 'connect') {
      const owner = this.owner();
      line.status = s.acctConnect;
      const key = JSON.stringify([owner, row.id, state.host]);
      line.key = key;
      line.tap = (): void => {
        if (!own && this.pickingFor && this.pickingFor === this.selectionScope()) return;
        const latest = this.discovery();
        const current = (own ? latest.own : latest.account).find(item => item.state.kind === 'connect' &&
          JSON.stringify([owner, item.id, item.state.host]) === key);
        if (current && this.owner() === owner) this.onConnect(current);
      };
    } else if (state.kind === 'added') {
      const card = this.store.frontPairingRequest;
      if (card && card.targets.some(target => target.hostId === state.hostId)) {
        const key = card.key;
        const identity = this.requestIdentity();
        line.key = identity + '/' + row.id;
        line.status = s.hostsPendingReview;
        line.tap = (): void => { if (this.requestIdentity() === identity) this.onReviewPairing(key); };
      } else line.status = s.acctAdded;
    } else line.status = state.kind === 'remoteOff' ? s.acctRemoteOff : s.acctOffline;
    return line;
  }

  private discoveredCards(cards: Card[]): void {
    const w = this.words();
    const s = this.strings;
    const d = this.discovery();
    const scope = this.selectionScope();
    const selecting = scope.length > 0 && scope === this.pickingFor;
    const lines = d.account.map(row => selecting && row.state.kind === 'connect' ?
      this.pickLine(row, scope) : this.discovered(row));
    const words = pairingText(s.language);
    if (selecting) {
      const keys = this.picked.slice();
      lines.unshift({ title: s.actionCancel, icon: 'close', key: scope,
        tap: (): void => { if (this.pickingFor === scope) this.endSelection(); } });
      lines.push({ title: words.connect.replace('%d', String(keys.length)), icon: 'link',
        key: scope + JSON.stringify(keys), disabled: !selectedComputers(keys, d).length,
        tap: (): void => {
          if (this.pickingFor !== scope || scope !== this.selectionScope() ||
            JSON.stringify(keys) !== JSON.stringify(this.picked) || !selectedComputers(keys, this.discovery()).length) return;
          this.endSelection();
          this.onConnectSelected(keys, scope);
        } });
    } else if (scope && d.account.some(row => row.state.kind === 'connect')) {
      lines.unshift({ title: words.select, icon: 'check', key: scope, tap: (): void => {
        if (scope !== this.selectionScope() || this.pickingFor === scope) return;
        this.picked = [];
        this.pickingFor = scope;
      } });
    }
    if (d.state === 'reading') lines.push({ title: w.looking, icon: 'search' });
    if (d.state === 'failed') lines.push({ title: w.failed, icon: 'refresh', note: s.retry,
      tap: (): void => void this.onOpen('refresh') });
    if (this.adding && d.state === 'empty') lines.push({ title: w.accountEmpty, icon: 'computer' });
    if (!selecting && d.group.length > 1) {
      const owner = this.owner();
      const key = JSON.stringify(d.group.map(row => [row.id, row.state]));
      lines.push({ key: owner + key, title: w.connectAll.replace('%d', String(d.group.length)), icon: 'link',
        tap: (): void => {
          if (this.pickingFor && this.pickingFor === this.selectionScope()) return;
          const live = this.discovery().group;
          if (this.owner() === owner && JSON.stringify(live.map(row => [row.id, row.state])) === key) this.onConnectAll(live, owner);
        } });
    }
    if (lines.length) cards.push({ title: this.adding ? w.account : s.acctDevicesTitle, lines });
    const own = d.own.map(row => this.discovered(row, true));
    if (this.own.status === 'loading') own.push({ title: sessionStrings(s.language).loading, icon: 'search' });
    if (this.own.status === 'companyBlocked' || this.own.status === 'keyRefused' || this.own.status === 'unsupported' || this.own.status === 'unreachable') {
      own.push({ icon: 'relay', title: this.own.status === 'companyBlocked' ? yuyuInstanceCopy(s.language).ownRelayDenied :
        this.own.status === 'keyRefused' ? s.ownDiscKeyRefused :
        this.own.status === 'unsupported' ? s.ownDiscUnsupported : s.ownDiscUnreachable,
        tap: (): void => void this.onOpen('ownRelay') });
    }
    if (own.length) cards.push({ title: s.ownDiscSectionTitle, lines: own });
  }

  private cards(): Card[] {
    const list: Card[] = [];
    const w = this.words();
    const view = this.view();
    if (this.advanced && view.chosen?.online) {
      if (view.chosen.sections.some(group => group.actions.includes('diagnostics'))) {
        return this.advancedCards(view.chosen);
      }
      return [{ lines: [{ title: view.chosen.detailsFailed ? w.detailsFailed :
        sessionStrings(this.strings.language).loading, icon: 'computer' }] }];
    }
    this.notices(list, view);
    if (this.adding) {
      this.discoveredCards(list);
      list.push({ title: w.installed, lines: addComputerLinks(this.instance.policy, true).map(a => this.link(a)),
        footer: w.hint });
      const missing = addComputerLinks(this.instance.policy, false);
      if (missing.length) list.push({ title: w.missing, lines: missing.map(a => this.link(a)) });
      return list;
    }
    if (view.chosen) {
      if (view.rows.length === 1) {
        // Build the summary even before the computer reports desktop update support.
        const strategy = this.link('updates', view);
        if (strategy.status || (view.across.includes('updates') &&
          this.store.fleetUpdateSummary().primaryHosts.some(host => host.id === view.rows[0].id))) {
          strategy.title = hostAdminStrings(this.strings.language).fleetSheetTitle;
          list.push({ lines: [strategy] });
        }
      }
      this.detail(list, view.chosen);
    } else {
      if (view.state === 'reading') {
        list.push({ lines: [{ title: sessionStrings(this.strings.language).loading, icon: 'computer' }] });
      } else if (view.state === 'empty') {
        list.push({ lines: [{ title: w.empty, icon: 'computer' }, this.link('add')] });
      }
      if (view.rows.length) {
        const lines: Line[] = [];
        for (const row of view.rows) {
          const note = [row.status.includes('load') ? this.meters(row) : '', this.activity(row),
            row.detailsFailed ? w.detailsFailed : ''].filter(part => !!part);
          lines.push({ title: row.host.name, icon: 'computer', platform: row.host.platform,
            note: note.join(' · '), status: this.route(row.host), key: row.id, tap: (): void => this.onChoose(row.id) });
        }
        list.push({ lines });
        list.push({ title: w.across, lines: view.across.map(link => this.link(link, view)) });
      }
      this.discoveredCards(list);
    }
    if (view.other) list.push({ lines: [this.link('otherAccounts', view)] });
    return list;
  }

  private teamLines(): Line[] {
    if (!TEAM_INSTANCES && !this.teams?.hosted) return [];
    const lines: Line[] = TEAM_INSTANCES ? [this.link('servers'), this.link('invite')] : [this.link('invite')];
    const servers = this.instance.instances.filter(record => instanceStore.canSelectInstance(record.id));
    const rows = computerTeams(true, this.teams, servers,
      this.instance.certAlert?.recordId ?? '', this.strings.language);
    for (const team of rows) {
      lines.push({ icon: 'users', title: team.name, note: team.detail, key: team.serverId + '/' + team.teamId,
        tap: (): void => {
          if (this.onTeam(team.serverId, team.teamId)) this.drawerOpen = false;
        } });
    }
    for (const line of lines) line.tap = this.capture(line.tap, this.drawerLocks);
    return lines;
  }

  private revealChoice(): void {
    this.syncDeviceJoinsViewing();
    if (this.advanced || this.adding || this.hosts().length < 2) return;
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const rail = utils.getRectangleById('computer-chips');
    const chip = utils.getRectangleById('computer-chip-' + this.selected());
    if (!rail.size.width || !chip.size.width) return;
    const left = chip.windowOffset.x - rail.windowOffset.x;
    const right = left + chip.size.width - rail.size.width;
    const delta = left < 0 || chip.size.width > rail.size.width ? left : Math.max(0, right);
    if (!delta) return;
    const offset = this.chips.currentOffset().xOffset + ui.px2vp(delta);
    this.chips.scrollTo({ xOffset: Math.max(0, offset), yOffset: 0 });
  }

  private showMenu(hostId: string, trigger: string): void {
    if (this.security.locked || securityLock.isLocked) return;
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const area = utils.getRectangleById('computers-stage');
    const button = utils.getRectangleById(trigger);
    if (!area.size.width || !area.size.height || !button.size.width || !button.size.height) return;
    this.menuHost = hostId;
    this.menuLocks = securityLock.lockCount;
    this.anchor = {
      id: trigger, x: ui.px2vp(button.windowOffset.x - area.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - area.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(area.size.width), hostHeight: ui.px2vp(area.size.height), prefer: 'down', end: true,
    };
    this.menuOpen = true;
  }

  private entries(): PopEntry[] {
    const row = this.view().rows.find(item => item.id === this.menuHost);
    if (!row) return [];
    return row.menu.map((target: ComputerAction): PopEntry => {
      const item = this.action(row, target);
      const entry = PopEntry.row(item.title, item.icon, this.capture((): void => this.openAction(row, target), this.menuLocks));
      return item.danger ? entry.dangerous() : entry;
    });
  }

  private fontPoints(points: number): number {
    return scaledFont(points, this.store.textSizeIndex);
  }

  @Builder
  private Item(item: Line) {
    Row({ space: 12 }) {
      if (item.platform) {
        HostIcon({ platform: item.platform, iconSize: HomeSize.mark, tint: this.palette.ink });
      } else {
        YuyuIcon({ icon: item.icon, iconSize: 21, tint: item.danger ? this.palette.dangerStrong : this.palette.ink2 })
          .accessibilityLevel('no-hide-descendants');
      }
      Column({ space: 4 }) {
        Text(item.title).fontSize(this.fontPoints(TypeSize.row)).fontWeight(FontWeight.Medium)
          .fontColor(item.danger ? this.palette.dangerStrong : this.palette.ink).wordBreak(WordBreak.BREAK_WORD);
        if (item.recording) {
          RecordingDuration({ store: this.store, hostId: item.recording.host, startedAt: item.recording.startedAt,
            ink: this.palette.ink2 });
        }
        if (item.quotaHost && item.status) {
          Column({ space: 4 }) {
            if (item.share !== undefined) {
              Stack({ alignContent: Alignment.Start }) {
                Row().height(5).width(40).backgroundColor(this.palette.subtle);
                Row().height(5).width(40 * item.share).backgroundColor(this.palette.ink2);
              }.borderRadius(3).clip(true).accessibilityLevel('no-hide-descendants');
            }
            Text(item.status).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
              .padding({ left: 8, right: 8, top: 3, bottom: 3 }).backgroundColor(this.palette.subtle)
              .borderRadius(HomeSize.selectedRadius);
          }.constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button })
            .alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Center)
            .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(item.title + ' ' + item.status)
            .onClick(this.capture((): void => { if (item.quotaHost) this.onQuota(item.quotaHost); }));
        } else if (item.status) {
          Text(item.status).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 }).backgroundColor(this.palette.subtle)
            .borderRadius(HomeSize.selectedRadius);
        }
        if (item.note) {
          Text(item.note).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
            .wordBreak(WordBreak.BREAK_WORD);
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      if (item.checked) {
        YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.success })
          .accessibilityLevel('no-hide-descendants');
      } else if (item.tap && item.checked === undefined) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
          .accessibilityLevel('no-hide-descendants');
      }
    }
    .constraintSize({ minHeight: HomeSize.row }).width('100%').padding({ top: 12, bottom: 12 })
    .accessibilityGroup(!item.quotaHost).accessibilityText([item.title, item.status ?? '', item.note ?? ''].join(' '))
    .accessibilityRole(item.tap ? AccessibilityRoleType.BUTTON : AccessibilityRoleType.TEXT)
    .enabled(!item.disabled).opacity(item.disabled ? HomeSize.dimmed : 1)
    .onClick(this.capture(item.tap));
  }

  @Builder
  private Quick(buttons: Line[]) {
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
      ForEach(buttons, (item: Line) => {
        Column({ space: 6 }) {
          YuyuIcon({ icon: item.icon, iconSize: 21, tint: this.palette.ink })
            .accessibilityLevel('no-hide-descendants');
          Text(item.title).fontSize(this.fontPoints(TypeSize.facts)).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink).textAlign(TextAlign.Center);
        }
        .width(buttons.length === 1 || this.store.textSizeIndex >= 5 ? '100%' :
          this.store.textSizeIndex > 2 || buttons.length === 2 || this.strings.language === 'en' ? '48%' : buttons.length === 3 ? '32%' : '23%')
        .constraintSize({ minHeight: 62 }).justifyContent(FlexAlign.Center).padding(6).margin({ bottom: 8 })
        .backgroundColor(this.palette.subtle).borderRadius(HomeSize.selectedRadius)
        .accessibilityGroup(true).accessibilityText(item.title).accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick(this.capture(item.tap));
      }, (item: Line): string => JSON.stringify(item));
    }.width('100%');
  }

  @Builder
  private Group(card: Card) {
    Column({ space: BarSize.gap }) {
      if (card.title) {
        Text(card.title).fontSize(this.fontPoints(TypeSize.facts)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2).padding({ left: 6 });
      }
      Column() {
        ForEach(card.lines, (item: Line, index: number) => {
          if (index > 0) {
            Divider().color(this.palette.lineSubtle).margin({ left: 34 });
          }
          this.Item(item);
        }, (item: Line, index: number): string => String(index) + JSON.stringify(item));
        if (card.buttons && card.buttons.length > 0) {
          this.Quick(card.buttons);
        }
      }
      .width('100%').padding({ left: 14, right: 14, top: 2, bottom: 2 })
      .borderRadius(DrawerSize.groupRadius).backgroundColor(this.palette.card);
      if (card.footer) {
        Text(card.footer).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2).padding({ left: 6 });
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private Chip(id: string, title: string, platform: string, status: string) {
    Row({ space: 8 }) {
      if (platform) {
        HostIcon({ platform, iconSize: 17, tint: this.palette.ink2 });
      } else {
        YuyuIcon({ icon: 'apps', iconSize: 17, tint: this.palette.ink2 })
          .accessibilityLevel('no-hide-descendants');
      }
      Text(title).fontSize(this.fontPoints(TypeSize.detail)).fontColor(this.palette.ink)
        .fontWeight(FontWeight.Medium).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      if (status) {
        Text(status).fontSize(this.fontPoints(TypeSize.small)).fontColor(this.palette.ink2)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .id('computer-chip-' + id).padding({ left: 12, right: 12, top: 6, bottom: 6 })
    .constraintSize({ minHeight: BarSize.button })
    .backgroundColor(this.palette.card)
    .border({ width: this.selected() === id ? 1.5 : 0.5, color: this.selected() === id ? this.palette.control : this.palette.line })
    .borderRadius(HomeSize.selectedRadius).accessibilityGroup(true).accessibilityText(title + ' ' + status)
    .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilitySelected(this.selected() === id)
    .onClick((): void => this.onChoose(id))
    .gesture(LongPressGesture().onAction((): void => { if (id) this.showMenu(id, 'computer-chip-' + id); }));
  }

  private hosts(): HostSummary[] {
    return tabComputers(this.store.hosts);
  }

  private selected(): string {
    return chosenComputer(this.hosts(), this.choice);
  }

  private title(): string {
    if (this.adding) return this.strings.addComputer;
    const hosts = this.hosts();
    return hosts.length === 1 ? hosts[0].name : this.strings.navHosts;
  }

  @State private headingWidth: number = 0;
  @State private actionsWidth: number = 0;

  private actionsBelowTitle(): boolean {
    if (this.adding || this.headingWidth <= 0 || this.actionsWidth <= 0) return false;
    const ui = this.getUIContext();
    const size = ui.getMeasureUtils().measureTextSize({
      textContent: this.title(), fontSize: `${this.fontPoints(TypeSize.navTitle)}fp`,
      fontWeight: FontWeight.Bold, maxLines: 1,
    });
    const leading = (TEAM_INSTANCES || this.teams?.hosted) ? BarSize.drawerButton + BarSize.gap : 0;
    return Math.ceil(ui.px2vp(Number(size.width))) + leading + BarSize.gap + this.actionsWidth > this.headingWidth;
  }

  @Builder
  private HeadActions() {
    Row({ space: BarSize.gap }) {
      if (this.selected()) {
        GlassButton({ icon: 'more', label: sessionStrings(this.strings.language).more,
          palette: this.palette, isDark: this.isDark,
          onTap: (): void => this.showMenu(this.selected(), 'computer-more') }).id('computer-more');
      }
      TitlePill({ title: hostAdminStrings(this.strings.language).add, icon: 'plus', palette: this.palette,
        isDark: this.isDark, textSizeIndex: this.store.textSizeIndex })
        .constraintSize({ minHeight: BarSize.button }).accessibilityText(this.strings.addComputer)
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => void this.onOpen('add'));
    }.onSizeChange((_: SizeOptions, size: SizeOptions): void => { this.actionsWidth = Number(size.width); });
  }

  @Builder
  private TitleRow(stacked: boolean) {
    Row({ space: BarSize.gap }) {
      if (this.adding || this.showBack) {
        GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark,
          onTap: (): void => void this.onOpen('back') });
      } else if (TEAM_INSTANCES || this.teams?.hosted) {
        GlassButton({ icon: 'users', label: yuyuInstanceCopy(this.strings.language).teamsGroupTitle,
          palette: this.palette, isDark: this.isDark, onTap: (): void => {
            if (this.security.locked || securityLock.isLocked) return;
            this.drawerLocks = securityLock.lockCount;
            this.drawerOpen = true;
          } });
      }
      if (stacked && this.hosts().length === 1 && !this.adding) {
        Text(this.title()).fontSize(this.fontPoints(TypeSize.tabTitle))
          .fontWeight(FontWeight.Bold).fontColor(this.palette.ink).layoutWeight(1).wordBreak(WordBreak.BREAK_WORD);
      } else if (this.adding) {
        Text(this.title()).maxFontSize(this.fontPoints(TypeSize.navTitle))
          .minFontSize(Math.min(13, this.fontPoints(TypeSize.navTitle)))
          .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD)
          .fontWeight(FontWeight.Bold).fontColor(this.palette.ink).layoutWeight(1);
      } else {
        Text(this.title()).maxFontSize(this.fontPoints(TypeSize.tabTitle))
          .minFontSize(this.fontPoints(TypeSize.navTitle))
          .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD)
          .fontWeight(FontWeight.Bold).fontColor(this.palette.ink).layoutWeight(1);
      }
      if (!this.adding && !stacked) {
        this.HeadActions();
      }
    }.width('100%').constraintSize({ minHeight: BarSize.top });
  }

  @Builder
  private Head() {
    Column({ space: BarSize.gap }) {
      if (this.actionsBelowTitle()) {
        this.TitleRow(true);
        this.HeadActions();
      } else {
        this.TitleRow(false);
      }
    }.width('100%').alignItems(HorizontalAlign.End)
    .onSizeChange((_: SizeOptions, size: SizeOptions): void => { this.headingWidth = Number(size.width); });
    if (!this.adding && this.hosts().length > 1) {
      Scroll(this.chips) {
        Row({ space: BarSize.gap }) {
          ForEach([hostAdminStrings(this.strings.language).hostStatAll], (title: string) => {
            this.Chip('', title, '', '');
          }, (title: string): string => title);
          ForEach(this.hosts(), (host: HostSummary) => {
            this.Chip(host.id, host.name, host.platform, this.route(host));
          }, (host: HostSummary): string => JSON.stringify([host.id, host.name, host.platform, this.route(host)]));
        }
      }.id('computer-chips').width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off)
      .onSizeChange((): void => this.revealChoice());
    }
  }

  @Builder
  private TeamDrawer() {
    DrawerBar({ title: yuyuInstanceCopy(this.strings.language).teamsGroupTitle,
      closeLabel: partsWords(this.strings.language).closeDrawer, palette: this.palette,
      isDark: this.isDark, textSizeIndex: this.store.textSizeIndex, onClose: (): void => { this.drawerOpen = false; } });
    Scroll() {
      Column() {
        ForEach(this.teamLines(), (line: Line) => {
          this.Item(line);
        }, (line: Line): string => JSON.stringify([this.drawerLocks, line]));
      }.width('100%').padding(BarSize.edge);
    }.width('100%').layoutWeight(1).align(Alignment.Top);
  }

  private async pullToRefresh(): Promise<void> {
    if (this.pulling) return;
    this.pulling = true;
    try {
      if (this.adding) await this.onOpen('refresh');
    } finally {
      this.pulling = false;
      this.refreshing = false;
    }
  }

  @Builder
  private ComputerList() {
    Scroll() {
      Column({ space: BarSize.edge }) {
        if (this.advanced) {
          Row({ space: BarSize.gap }) {
            GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark,
              onTap: (): void => void this.onOpen('back') });
            Text(this.words().advanced + ' · ' + (this.view().chosen?.host.name ?? ''))
              .fontSize(this.fontPoints(TypeSize.navTitle)).fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink).layoutWeight(1).wordBreak(WordBreak.BREAK_WORD);
          }.width('100%');
        } else {
          this.Head();
        }
        ForEach(this.cards(), (card: Card) => {
          this.Group(card);
        }, (card: Card, index: number): string => JSON.stringify([this.actionEpoch, index, card]));
        GlassButton({ icon: 'refresh', label: this.strings.acctRefresh, palette: this.palette,
          isDark: this.isDark, onTap: (): void => void this.onOpen('refresh') });
      }
      .constraintSize({ maxWidth: 760 }).width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: BarSize.edge, right: BarSize.edge, bottom: BarSize.edge + this.bottomInset,
        top: this.showBack || this.advanced || this.adding ? BarSize.edge : 0 });
    }
    .width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
    .accessibilityLevel(this.drawerOpen || this.menuOpen ? 'no-hide-descendants' : 'auto');
  }

  build() {
    if (IOS_PARITY_UI) {
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.adding) {
          Refresh({ refreshing: $$this.refreshing }) {
            this.ComputerList();
          }.width('100%').height('100%').onRefreshing((): void => { void this.pullToRefresh(); });
        } else if (this.store.hosts.length > 0) {
          Refresh({ refreshing: $$this.refreshing }) {
            this.ComputerList();
          }.width('100%').height('100%').onRefreshing((): void => {
            if (!this.adding) void this.onOpen('refresh');
            this.refreshing = false;
          });
        } else {
          this.ComputerList();
        }
        if (TEAM_INSTANCES || this.teams?.hosted) {
          Drawer({ open: this.drawerOpen, side: 'left', palette: this.palette, isDark: this.isDark,
            closeLabel: partsWords(this.strings.language).closeDrawer, reduceMotion: this.store.reduceMotion,
            pulledUp: $pulledUp, onPutAway: (): void => { this.drawerOpen = false; },
            content: (): void => { this.TeamDrawer(); } });
        }
        PopMenu({ bottomInset: this.bottomInset, open: this.menuOpen, anchor: this.anchor, entries: (): PopEntry[] => this.entries(),
          palette: this.palette, isDark: this.isDark, textSizeIndex: this.store.textSizeIndex,
          closeLabel: partsWords(this.strings.language).closeMenu, reduceMotion: this.store.reduceMotion,
          onClose: (): void => { this.menuOpen = false; } });
      }
      .id('computers-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
      .padding({ top: this.topInset }).onSizeChange((): void => { this.menuOpen = false; });
    }
  }
}
