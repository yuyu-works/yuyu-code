import {
  formatDiskBytes, formatLoadPercent, formatSponsorRouteLabel, hostMemoryPercent, initialAccountState,
  IOS_PARITY_UI, sanitizeOfficialRegionLabel, TEAM_INSTANCES, updateTargetVersion,
} from '@yuyu/kit';
import type { AccountComputer, AccountViewState, HostSummary, TeamDeskState } from '@yuyu/kit';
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
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import { emptyRelaySnapshot, RELAY_REGION_STATE_KEY, RelayRegionSnapshot } from '../../state/RelayRegionStore';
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
  addComputerLinks, chosenComputer, computerDiscovery, computersModel, computerTeams, tabComputers,
} from './YuyuComputersModel';
import type {
  ComputerAction, ComputerDiscovery, ComputerFacts, ComputerRow, ComputersLink, ComputersView,
} from './YuyuComputersModel';
import { computersWords, ComputersWords } from './YuyuComputersText';

interface Line {
  title: string;
  icon: string;
  note?: string;
  platform?: string;
  status?: string;
  danger?: boolean;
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
export struct YuyuComputersPage {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  // The route remembers this tab's choice separately from the rest of the app.
  @Prop choice: string = '';
  @Prop adding: boolean = false;
  @Prop pairingsRead: boolean = false;
  @Prop actionEpoch: number = 0;
  @Prop facts: ComputerFacts[] = [];
  @StorageProp(INSTANCE_STATE_KEY) instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageProp(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageProp(ACCOUNT_COMPUTERS_KEY) devices: AccountComputersState = emptyAccountComputers();
  @StorageProp(OWN_RELAY_COMPUTERS_KEY) own: OwnRelayComputersState = emptyOwnRelayComputers();
  @StorageProp(RELAY_REGION_STATE_KEY) regions: RelayRegionSnapshot = emptyRelaySnapshot();
  @StorageProp(TEAM_STATE_KEY) teams: TeamDeskState | null = null;
  @State private refreshing: boolean = false;
  private pulling: boolean = false;
  @State private drawerOpen: boolean = false;
  @State private pulledUp: boolean = false;
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menuHost: string = '';

  onChoose: (id: string) => void = () => {};
  onOpen: (link: ComputersLink) => Promise<void> = async () => {};
  onHost: (id: string, action: ComputerAction) => void = () => {};
  onAgent: (id: string, agentId: string) => void = () => {};
  onRequestRemove: (id: string) => void = () => {};
  onReviewPairing: (key: string) => void = () => {};
  onConnect: (computer: AccountComputer) => void = () => {};
  onConnectAll: (computers: AccountComputer[], owner: string) => void = () => {};
  onTeam: (serverId: string, teamId: string) => void = () => {};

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

  private capture(tap?: () => void): () => void {
    const epoch = this.actionEpoch;
    return (): void => { if (epoch === this.actionEpoch) tap?.(); };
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
        line.note = this.activity(row) || row.counts?.total.toString();
        break;
      case 'agents': line.title = mcpStrings(s.language).allAgents; line.icon = 'layers'; break;
      case 'providers': line.title = p.providersTitle; line.icon = 'plug'; break;
      case 'roles': line.title = roleText(s.language).roles; line.icon = 'users'; break;
      case 'harnesses': line.title = w.harnesses; line.icon = 'terminal'; break;
      case 'general': line.title = w.defaults; line.icon = 'new-session'; break;
      case 'memory': line.title = h.hostManageMemory; line.icon = 'brain'; break;
      case 'ssh': line.title = p.sshTitle; line.icon = 'server'; break;
      case 'commands': line.title = sessionStrings(s.language).commands; line.icon = 'code'; break;
      case 'workflows': line.title = s.youWorkflows; line.icon = 'workflow'; break;
      case 'permissions': line.title = w.permissions; line.icon = 'shield'; break;
      case 'artifactsPermissions': line.title = w.pageAccess; line.icon = 'lock'; break;
      case 'mobileDevices': line.title = w.deviceAccess; line.icon = 'phone'; break;
      case 'developerTools': line.title = w.developer; line.icon = 'branch'; break;
      case 'plugins': line.title = h.hostManagePlugins; line.icon = 'apps'; break;
      case 'computerUse': line.title = h.hostManageComputerUse; line.icon = 'computer'; break;
      case 'notifications': line.title = h.hostManageNotifications; line.icon = 'bell'; break;
      case 'remoteAccess': line.title = w.remote; line.icon = 'shield-check'; break;
      case 'sharing': line.title = h.hostManageSharing; line.icon = 'globe'; break;
      case 'storage': line.title = s.youStorage; line.icon = 'database'; break;
      case 'importSessions': line.title = hostStorageStrings(s.language).imports; line.icon = 'download'; break;
      case 'sync': line.title = p.syncTitle; line.icon = 'cloud'; break;
      case 'updates':
        line.title = h.hostManageUpdates;
        line.icon = 'download';
        const update = this.store.hostUpdateTrackersByHost[row.id]?.status;
        if (update) line.note = updateTargetVersion(update);
        break;
      case 'diagnostics': line.title = h.hostManageDiagnostics; line.icon = 'wrench'; break;
      case 'details': line.title = s.hostsDetails; line.icon = 'info'; break;
      case 'archived': line.title = h.hostManageArchived; line.icon = 'archive-box'; break;
      case 'newSession': line.title = w.newHere; line.icon = 'new-session'; break;
      case 'rename': line.title = yuyuAppText(s.language).renameHost; line.icon = 'edit'; break;
      case 'retry': line.title = s.hostsReconnect; line.icon = 'refresh'; break;
      case 'remove': line.title = s.hostsRemoveFromDevice; line.icon = 'unlink'; line.danger = true; break;
    }
    return line;
  }

  private link(target: ComputersLink): Line {
    const s = this.strings;
    const w = this.words();
    const h = hostAdminStrings(s.language);
    const item: Line = { title: '', icon: '', key: target, tap: (): void => {
      if (target === 'download' && !this.instance.policy.allowOfficialWebsiteLinks) return;
      if ((target === 'servers' || target === 'invite') && !TEAM_INSTANCES) return;
      if (target === 'servers' || target === 'invite') this.drawerOpen = false;
      this.onOpen(target);
    } };
    switch (target) {
      case 'add': item.title = s.addComputer; item.icon = 'plus'; break;
      case 'refresh': item.title = s.retry; item.icon = 'refresh'; break;
      case 'usage': item.title = s.tabUsage; item.icon = 'usage'; item.note = w.limits; break;
      case 'network': item.title = h.loadNetwork; item.icon = 'relay'; item.note = w.routes; break;
      case 'updates': item.title = h.hostManageUpdates; item.icon = 'download'; break;
      case 'otherAccounts': item.title = sessionStrings(s.language).otherAccount; item.icon = 'users'; break;
      case 'scan': item.title = w.scan; item.icon = 'scan'; break;
      case 'code': item.title = w.code; item.icon = 'keyboard'; break;
      case 'ownRelay': item.title = w.own; item.icon = 'relay'; break;
      case 'overSsh': item.title = w.ssh; item.icon = 'server'; item.note = w.sshHint; break;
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
    for (const join of this.store.deviceJoins) {
      const copy = pairingText(s.language);
      cards.push({ lines: [{ title: copy.joined.replace('%t', new Date(join.receivedAt).toLocaleTimeString())
        .replace('%d', () => join.name).replace('%h', () => join.hosts.join(s.language === 'zh-CN' ? '、' : ', ')),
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
    } else {
      const status: Line = { icon: 'wifi-off', title: this.route(row.host) };
      if (row.removed) {
        cards.push({ lines: [status, this.link('scan'), this.action(row, 'remove')] });
        return;
      }
      if (row.menu.includes('retry')) {
        if (!row.host.connectionReason) status.note = w.away;
        cards.push({ lines: [status, this.action(row, 'retry')] });
      } else cards.push({ lines: [status] });
    }
    for (const group of row.sections) {
      const lines: Line[] = [];
      if (group.actions.includes('agents') && row.online) {
        const agents = this.store.hostRichAgents(row.id).filter(agent => !agent.uninstalled &&
          agent.registered !== false && !agent.hidden).slice(0, 3);
        for (const agent of agents) {
          lines.push({ title: agent.name, icon: 'sparkles', key: row.id + '/' + row.generation + '/' + agent.id,
            note: agent.signIn === 'required' ? section.agentNotSignedIn : agent.account?.plan ?? agent.cli?.version,
            tap: (): void => {
              const live = this.view().chosen;
              if (live?.id === row.id && live.generation === row.generation && live.online &&
                live.sections.some(item => item.actions.includes('agents'))) this.onAgent(row.id, agent.id);
            } });
        }
      }
      for (const target of group.actions) {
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

  private discovered(row: AccountComputer): Line {
    const s = this.strings;
    const line: Line = { title: row.name, icon: 'computer', key: row.id, platform: row.platform };
    const state = row.state;
    if (state.kind === 'connect') {
      const owner = this.owner();
      line.status = s.acctConnect;
      const key = JSON.stringify([owner, row.id, state.host]);
      line.key = key;
      line.tap = (): void => {
        const latest = this.discovery();
        const current = latest.account.concat(latest.own).find(item => item.state.kind === 'connect' &&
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
    const lines = d.account.map(row => this.discovered(row));
    if (d.state === 'reading') lines.push({ title: w.looking, icon: 'search' });
    if (d.state === 'failed') lines.push({ title: w.failed, icon: 'refresh', note: s.retry,
      tap: (): void => void this.onOpen('refresh') });
    if (this.adding && d.state === 'empty') lines.push({ title: w.accountEmpty, icon: 'computer' });
    if (d.group.length > 1) {
      const owner = this.owner();
      const key = JSON.stringify(d.group.map(row => [row.id, row.state]));
      lines.push({ key: owner + key, title: w.connectAll.replace('%d', String(d.group.length)), icon: 'link',
        tap: (): void => {
          const live = this.discovery().group;
          if (this.owner() === owner && JSON.stringify(live.map(row => [row.id, row.state])) === key) this.onConnectAll(live, owner);
        } });
    }
    if (lines.length) cards.push({ title: this.adding ? w.account : s.acctDevicesTitle, lines });
    const own = d.own.map(row => this.discovered(row));
    if (this.own.status === 'loading') own.push({ title: sessionStrings(s.language).loading, icon: 'search' });
    if (this.own.status === 'keyRefused' || this.own.status === 'unsupported' || this.own.status === 'unreachable') {
      own.push({ icon: 'relay', title: this.own.status === 'keyRefused' ? s.ownDiscKeyRefused :
        this.own.status === 'unsupported' ? s.ownDiscUnsupported : s.ownDiscUnreachable,
        tap: (): void => void this.onOpen('ownRelay') });
    }
    if (own.length) cards.push({ title: s.ownDiscSectionTitle, lines: own });
  }

  private cards(): Card[] {
    const list: Card[] = [];
    const w = this.words();
    const view = this.view();
    this.notices(list, view);
    if (this.adding) {
      this.discoveredCards(list);
      list.push({ title: w.installed, lines: addComputerLinks(this.instance.policy, true).map(a => this.link(a)),
        footer: w.hint });
      list.push({ title: w.missing, lines: addComputerLinks(this.instance.policy, false).map(a => this.link(a)) });
      return list;
    }
    if (view.chosen) {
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
        list.push({ title: w.across, lines: view.across.map(link => this.link(link)) });
      }
      this.discoveredCards(list);
    }
    if (view.other) list.push({ lines: [this.link('otherAccounts')] });
    return list;
  }

  private teamLines(): Line[] {
    if (!TEAM_INSTANCES) return [];
    const lines: Line[] = [this.link('servers'), this.link('invite')];
    const rows = computerTeams(TEAM_INSTANCES, this.teams, this.instance.instances,
      this.instance.certAlert?.recordId ?? '', this.strings.language);
    for (const team of rows) {
      lines.push({ icon: 'users', title: team.name, note: team.detail, key: team.serverId + '/' + team.teamId,
        tap: (): void => { this.drawerOpen = false; this.onTeam(team.serverId, team.teamId); } });
    }
    return lines;
  }

  private showMenu(hostId: string, trigger: string): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const area = utils.getRectangleById('computers-stage');
    const button = utils.getRectangleById(trigger);
    if (!area.size.width || !area.size.height || !button.size.width || !button.size.height) return;
    this.menuHost = hostId;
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
      const entry = PopEntry.row(item.title, item.icon, this.capture((): void => this.openAction(row, target)));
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
        YuyuIcon({ icon: item.icon, iconSize: 21, tint: item.danger ? this.palette.danger : this.palette.ink2 });
      }
      Column({ space: 4 }) {
        Text(item.title).fontSize(this.fontPoints(TypeSize.row)).fontWeight(FontWeight.Medium)
          .fontColor(item.danger ? this.palette.danger : this.palette.ink).wordBreak(WordBreak.BREAK_WORD);
        if (item.status) {
          Text(item.status).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 }).backgroundColor(this.palette.subtle)
            .borderRadius(HomeSize.selectedRadius);
        }
        if (item.note) {
          Text(item.note).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
            .wordBreak(WordBreak.BREAK_WORD);
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      if (item.tap) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
      }
    }
    .constraintSize({ minHeight: HomeSize.row }).width('100%').padding({ top: 12, bottom: 12 })
    .accessibilityGroup(true).accessibilityText([item.title, item.status ?? '', item.note ?? ''].join(' '))
    .onClick(this.capture(item.tap));
  }

  @Builder
  private Quick(buttons: Line[]) {
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
      ForEach(buttons, (item: Line) => {
        Column({ space: 6 }) {
          YuyuIcon({ icon: item.icon, iconSize: 21, tint: this.palette.ink });
          Text(item.title).fontSize(this.fontPoints(TypeSize.facts)).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink).textAlign(TextAlign.Center);
        }
        .width(this.store.textSizeIndex > 2 || buttons.length === 2 ? '48%' :
          buttons.length === 1 ? '100%' : buttons.length === 3 ? '32%' : '23%')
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
        YuyuIcon({ icon: 'apps', iconSize: 17, tint: this.palette.ink2 });
      }
      Text(title).fontSize(this.fontPoints(TypeSize.detail)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
      if (status) {
        Text(status).fontSize(this.fontPoints(TypeSize.small)).fontColor(this.palette.ink2);
      }
    }
    .id('computer-chip-' + id).padding({ left: 12, right: 12, top: 6, bottom: 6 })
    .constraintSize({ minHeight: BarSize.button }).backgroundColor(this.palette.card)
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
    const leading = TEAM_INSTANCES ? BarSize.drawerButton + BarSize.gap : 0;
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
      if (this.adding) {
        GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark,
          onTap: (): void => void this.onOpen('back') });
      } else if (TEAM_INSTANCES) {
        GlassButton({ icon: 'users', label: yuyuInstanceCopy(this.strings.language).teamsGroupTitle,
          palette: this.palette, isDark: this.isDark, onTap: (): void => { this.drawerOpen = true; } });
      }
      if (this.adding || (stacked && this.hosts().length === 1)) {
        Text(this.title()).fontSize(this.fontPoints(this.adding ? TypeSize.navTitle : TypeSize.tabTitle))
          .fontWeight(FontWeight.Bold).fontColor(this.palette.ink).layoutWeight(1).wordBreak(WordBreak.BREAK_WORD);
      } else {
        Text(this.title()).maxFontSize(this.fontPoints(TypeSize.tabTitle))
          .minFontSize(this.fontPoints(TypeSize.navTitle)).maxLines(1)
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
      Scroll() {
        Row({ space: BarSize.gap }) {
          ForEach([hostAdminStrings(this.strings.language).hostStatAll], (title: string) => {
            this.Chip('', title, '', '');
          }, (title: string): string => title);
          ForEach(this.hosts(), (host: HostSummary) => {
            this.Chip(host.id, host.name, host.platform, this.route(host));
          }, (host: HostSummary): string => JSON.stringify([host.id, host.name, host.platform, this.route(host)]));
        }
      }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off);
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
        }, (line: Line): string => JSON.stringify(line));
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
        this.Head();
        ForEach(this.cards(), (card: Card) => {
          this.Group(card);
        }, (card: Card, index: number): string => JSON.stringify([this.actionEpoch, index, card]));
        GlassButton({ icon: 'refresh', label: this.strings.acctRefresh, palette: this.palette,
          isDark: this.isDark, onTap: (): void => void this.onOpen('refresh') });
      }
      .constraintSize({ maxWidth: 760 }).width('100%').alignItems(HorizontalAlign.Start).padding(BarSize.edge);
    }
    .width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Auto)
    .accessibilityLevel(this.drawerOpen || this.menuOpen ? 'no-hide-descendants' : 'auto');
  }

  build() {
    if (IOS_PARITY_UI) {
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.adding) {
          Refresh({ refreshing: $$this.refreshing }) {
            this.ComputerList();
          }.width('100%').height('100%').onRefreshing((): void => { void this.pullToRefresh(); });
        } else {
          this.ComputerList();
        }
        if (TEAM_INSTANCES) {
          Drawer({ open: this.drawerOpen, side: 'left', palette: this.palette, isDark: this.isDark,
            closeLabel: partsWords(this.strings.language).closeDrawer, reduceMotion: this.store.reduceMotion,
            pulledUp: $pulledUp, onPutAway: (): void => { this.drawerOpen = false; },
            content: (): void => { this.TeamDrawer(); } });
        }
        PopMenu({ open: this.menuOpen, anchor: this.anchor, entries: (): PopEntry[] => this.entries(),
          palette: this.palette, isDark: this.isDark, textSizeIndex: this.store.textSizeIndex,
          closeLabel: partsWords(this.strings.language).closeMenu, reduceMotion: this.store.reduceMotion,
          onClose: (): void => { this.menuOpen = false; } });
      }
      .id('computers-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
      .padding({ top: this.topInset, bottom: this.bottomInset }).onSizeChange((): void => { this.menuOpen = false; });
    }
  }
}
