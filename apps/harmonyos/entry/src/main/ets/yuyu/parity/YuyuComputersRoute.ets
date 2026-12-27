import { initialAccountState } from '@yuyu/kit';
import type { AccountComputer, AccountViewState, DesktopEvent, HostSummary } from '@yuyu/kit';
import { HostRenameSheet } from '../../components/HostRenameSheet';
import { showAppAlert } from '../../state/AppAlert';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import { ACCOUNT_COMPUTERS_KEY, AccountComputersState, emptyAccountComputers, emptyOwnRelayComputers,
  OWN_RELAY_COMPUTERS_KEY, OwnRelayComputersState } from '../../state/AccountComputers';
import { ACCOUNT_STATE_KEY, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { RolesProtocol, rolesUnsupported } from '../../state/RolesProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { ComputerActions, computerIdentity, pairingPicks, signedInComputerOwner } from './YuyuComputersActions';
import { chosenComputer, computerDiscovery, tabComputers } from './YuyuComputersModel';
import type { ComputerAction, ComputerDestination, ComputerFacts, ComputersDestination, ComputersLink } from './YuyuComputersModel';
import { YuyuComputersPage } from './YuyuComputersPage';

interface ComputerRead {
  facts: ComputerFacts;
  listReads: number;
  online: boolean;
  pairedAt: number;
  detail: boolean;
  watching: boolean;
  pending: Set<() => void>;
}

interface SessionListReply { full?: boolean; changed?: Object[]; }

@Component
export struct YuyuComputersRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @StorageProp(ACCOUNT_COMPUTERS_KEY) devices: AccountComputersState = emptyAccountComputers();
  @StorageProp(OWN_RELAY_COMPUTERS_KEY) own: OwnRelayComputersState = emptyOwnRelayComputers();
  @StorageProp(INSTANCE_STATE_KEY) @Watch('sync') instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('sync') adding: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onChoose: (id: string) => void = () => {};
  onOpen: (link: ComputersDestination) => void = () => {};
  onHost: (id: string, action: ComputerDestination) => void = () => {};
  onAgent: (id: string, agentId: string) => void = () => {};
  onTeam: (serverId: string, teamId: string) => void = () => {};

  @State private choice: string = '';
  @State private facts: ComputerFacts[] = [];
  private confirmedLists: Map<string, string> = new Map();
  private reads: Map<string, ComputerRead> = new Map();
  @State private owner: number = -1;
  @State private renaming: boolean = false;
  @State private renameId: string = '';
  private renameIdentity: string = '';
  private renameEdit: number = 0;
  private removing?: () => boolean;
  private actions: ComputerActions = new ComputerActions();
  private stopConnections?: () => void;

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange((): void => this.sync());
    this.sync();
    if (this.devices.status !== 'ready' || this.adding) void this.store.refreshDevices();
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopConnections = undefined;
    this.removing = undefined;
    this.renaming = false;
    this.confirmedLists.clear();
    this.clear();
  }

  private targetChanged(): void {
    this.choice = this.hostId;
    this.sync();
  }

  private drop(id: string): void {
    const read = this.reads.get(id);
    if (!read) return;
    this.reads.delete(id);
    read.pending.forEach((cancel: () => void): void => cancel());
    if (read.watching) this.store.stopWatchingHostLoad(id);
  }

  private clear(): void {
    this.reads.forEach((read: ComputerRead, id: string): void => this.drop(id));
  }

  // Each record belongs to a single attempt. A repeated selection of the same id gets a new record.
  private current(read: ComputerRead): boolean {
    const id = read.facts.hostId;
    return this.reads.get(id) === read && this.owner === accountSession.sessionGeneration &&
      this.store.hostConnectionGeneration(id) === read.facts.generation && this.store.hostOnline(id);
  }

  private sync(): void {
    this.reconcile(false);
  }

  private reconcile(refresh: boolean): void {
    if (!this.stopConnections) return;
    let changed = false;
    if (this.owner !== accountSession.sessionGeneration) {
      this.owner = accountSession.sessionGeneration;
      this.actions = new ComputerActions();
      this.removing = undefined;
      this.choice = this.hostId;
      this.confirmedLists.clear();
      this.clear();
      changed = true;
    }
    if (this.removing && !this.removing()) this.removing = undefined;
    if (this.renaming && this.renameIdentity !== computerIdentity(this.store, this.renameId)) this.renaming = false;
    const hosts = tabComputers(this.store.hosts);
    const selected = chosenComputer(hosts, this.choice);
    const visible = this.adding ? [] : hosts.filter(h => !selected || selected === h.id);
    this.reads.forEach((read: ComputerRead, id: string): void => {
      const host = visible.find(h => h.id === id);
      if (host && read.detail === (id === selected) && host.pairedAt === read.pairedAt &&
        read.facts.generation === this.store.hostConnectionGeneration(id) && read.online === this.store.hostOnline(id)) {
        if (this.acceptSharedList(read)) changed = true;
        return;
      }
      this.drop(id);
      changed = true;
    });
    for (const host of visible) {
      if (this.reads.has(host.id)) continue;
      this.begin(host, selected === host.id, refresh);
      changed = true;
    }
    if (changed) this.publish();
  }

  private publish(): void {
    this.facts = Array.from(this.reads.values()).map((read: ComputerRead): ComputerFacts => {
      const f = read.facts;
      return { hostId: f.hostId, generation: f.generation, mine: f.mine, features: f.features.slice(),
        sessionsRead: f.sessionsRead, sessionsIssue: f.sessionsIssue, recovered: f.recovered,
        desktop: f.desktop, detailsFailed: f.detailsFailed };
    });
  }

  private listKey(id: string, pairedAt: number): string {
    return JSON.stringify([pairedAt, this.store.hostConnectionGeneration(id), this.store.failedListHosts.includes(id)]);
  }

  private begin(host: HostSummary, detail: boolean, refresh: boolean): void {
    const id = host.id;
    const online = this.store.hostOnline(id);
    const mine = this.store.hasPairedHost(id);
    const features: ComputerAction[] = ['newSession', 'archived', 'agents', 'ssh', 'remoteAccess'];
    const failed = this.store.failedListHosts.includes(id);
    if (refresh || !online) this.confirmedLists.delete(id);
    const confirmed = this.confirmedLists.get(id) === this.listKey(id, host.pairedAt);
    const facts: ComputerFacts = { hostId: id, generation: this.store.hostConnectionGeneration(id), mine, features,
      sessionsRead: confirmed || (!failed && this.store.sessions.some(s => s.hostId === id)),
      recovered: confirmed && failed };
    const read: ComputerRead = { facts, listReads: this.store.sessionListReads[id] ?? 0, online,
      pairedAt: host.pairedAt, detail, watching: false, pending: new Set() };
    this.reads.set(id, read);
    if (!online) return;
    if (this.store.isHostLoadSupported(id)) {
      read.watching = true;
      this.store.startWatchingHostLoad(id);
    }
    // A shared read may still be in flight when this page checks for an empty list.
    if (!facts.sessionsRead && (!failed || refresh)) void this.sessions(read);
    if (!mine) return;
    if (this.store.hostUpdateSupportedByHost[id] === undefined) void this.probe(read, 'updates.status');
    if (!detail) return;
    features.push('devices', 'providers', 'general', 'harnesses', 'memory', 'commands', 'workflows', 'permissions',
      'artifactsPermissions', 'mobileDevices', 'developerTools', 'plugins', 'notifications', 'rename');
    if (!this.store.hostDetails(id)) void this.probe(read, 'host.info');
    if (!this.store.hostSettings(id)) void this.probe(read, 'settings.get');
    if (!this.store.hostRichAgents(id).length) void this.probe(read, 'agents.list');
    if (this.store.hostDiagnostics(id)) features.push('diagnostics');
    else void this.probe(read, 'diagnostics.status');
    if (this.store.desktopReachable(id)) void this.probe(read, 'remoteDesktop.status');
    void this.probe(read, 'files');
    void this.probe(read, 'roles');
  }

  private async request(read: ComputerRead, method: string, params: Object | null): Promise<Object | null> {
    let stop: (() => void) | undefined;
    try {
      return await this.store.requestHost(read.facts.hostId, method, params, (cancel: () => void): void => {
        read.pending.add(cancel);
        stop = cancel;
      }, (): boolean => this.current(read));
    } finally {
      if (stop) read.pending.delete(stop);
    }
  }

  private acceptSharedList(read: ComputerRead): boolean {
    const id = read.facts.hostId;
    const latest = this.store.sessionListReads[id] ?? 0;
    if (!read.online || latest <= read.listReads || this.store.failedListHosts.includes(id)) return false;
    read.listReads = latest;
    read.facts.sessionsRead = true;
    read.facts.sessionsIssue = undefined;
    read.facts.recovered = false;
    this.confirmedLists.set(id, this.listKey(id, read.pairedAt));
    return true;
  }

  private async sessions(read: ComputerRead): Promise<void> {
    try {
      const list = await this.request(read, 'sessions.list', null) as SessionListReply;
      if (!this.current(read)) return;
      if (!Array.isArray(list) && !(list?.full === true && Array.isArray(list.changed))) throw new Error('Invalid list');
      const id = read.facts.hostId;
      this.confirmedLists.set(id, this.listKey(id, read.pairedAt));
      read.facts.sessionsRead = true;
      read.facts.recovered = this.store.failedListHosts.includes(id);
    } catch (error) {
      if (!this.current(read) || read.facts.sessionsRead) return;
      if (!this.acceptSharedList(read)) {
        read.facts.sessionsIssue = rolesUnsupported(error as Error) ? 'unsupported' : 'failed';
      }
    }
    this.publish();
  }

  private async probe(read: ComputerRead, method: string): Promise<void> {
    const id = read.facts.hostId;
    try {
      if (method === 'files') {
        const files = await this.store.probeHostFiles(id);
        if (!this.current(read) || !files) return;
        read.facts.features.push('files');
      } else if (method === 'roles') {
        await new RolesProtocol(this.store, id).editable();
        if (!this.current(read)) return;
        read.facts.features.push('roles');
      } else {
        const empty: Record<string, Object> = {};
        const reply = await this.request(read, method, method === 'remoteDesktop.status' ? empty : null);
        if (!this.current(read)) return;
        if (!reply) throw new Error('Missing reply');
        if (method === 'remoteDesktop.status') read.facts.desktop = reply as DesktopEvent;
        if (method === 'diagnostics.status') read.facts.features.push('diagnostics');
      }
    } catch (error) {
      if (!this.current(read) || rolesUnsupported(error as Error)) return;
      read.facts.detailsFailed = true;
    }
    this.publish();
  }

  private active(): boolean {
    return this.stopConnections !== undefined && this.owner === accountSession.sessionGeneration;
  }

  private run(key: string, work: () => Promise<void>): void {
    const actions = this.actions;
    void actions.run(key, this.store, this.strings.language, (): boolean => this.active() && this.actions === actions, work);
  }

  private async open(link: ComputersLink): Promise<void> {
    if (!this.active()) return;
    if (link === 'refresh') {
      const discovery = this.store.refreshDevices();
      this.clear();
      this.reconcile(true);
      await discovery;
    } else if (link === 'scan' || link === 'code') {
      if (!this.store.pairing.active) {
        this.run('pair', async (): Promise<void> => { this.store.openPairingSheet(); });
      }
    } else this.onOpen(link);
  }

  private review(key: string): void {
    const request = this.store.frontPairingRequest;
    if (!request || request.key !== key || !this.store.pairingRequestDismissed ||
      !request.targets.every(target => this.store.hostOnline(target.hostId))) return;
    this.run('review/' + key, async (): Promise<void> => { this.store.reopenPairingRequestSheet(); });
  }

  private pair(shown: AccountComputer[], groupOwner?: string): void {
    if (!this.active() || !shown.length || this.store.pairing.active) return;
    const owner = signedInComputerOwner(this.account, this.instance);
    if (owner !== signedInComputerOwner(accountSession.state, this.instance) ||
      (groupOwner !== undefined && (!owner || groupOwner !== owner))) return;
    const latest = computerDiscovery(owner, this.devices, this.own, this.instance.policy, this.adding);
    const picks = pairingPicks(shown, latest, groupOwner !== undefined);
    if (!picks.length) return;
    this.run('pair', async (): Promise<void> => {
      if (groupOwner !== undefined) await this.store.pairWithComputers(picks, owner);
      else await this.store.pairWithComputer(picks[0]);
    });
  }

  private hostAction(id: string, action: ComputerAction): void {
    if (!this.active()) return;
    if (action === 'remove') {
      this.confirmRemove(id);
    } else if (action === 'retry' || action === 'rename') {
      const read = this.reads.get(id);
      const host = this.store.hosts.find(item => item.id === id);
      if (!host || !read || !this.store.hasPairedHost(id) || host.pairedAt !== read.pairedAt ||
        read.facts.generation !== this.store.hostConnectionGeneration(id)) return;
      if (action === 'retry') {
        if (!read.online && !this.store.hostOnline(id)) this.run('retry/' + id, () => this.store.reconnect(id));
      } else if (!this.renaming && this.current(read)) {
        this.renameEdit++;
        this.renameId = id;
        this.renameIdentity = computerIdentity(this.store, id);
        this.renaming = true;
      }
    } else this.onHost(id, action);
  }

  private confirmRemove(id: string): void {
    if (!this.active() || this.removing) return;
    const host = tabComputers(this.store.hosts).find(item => item.id === id);
    if (!host) return;
    const identity = computerIdentity(this.store, id);
    const owner = this.owner;
    const pairing = this.store.hostPairingKey(id);
    const pairedAt = host.pairedAt;
    const name = host.name;
    const samePairing = (): boolean => this.store.hostPairingKey(id) === pairing &&
      this.store.hosts.some(item => item.id === id && item.pairedAt === pairedAt);
    const current = (): boolean => this.active() && this.owner === owner && this.removing === current && samePairing() &&
      computerIdentity(this.store, id) === identity && this.store.hosts.some(item => item.id === id && item.name === name);
    const cancel = (): void => { if (this.removing === current) this.removing = undefined; };
    this.removing = current;
    showAppAlert(this.getUIContext(), {
      title: this.strings.hostsRemoveConfirmTitle.replace('%s', () => name),
      message: this.strings.hostsRemoveConfirmBody,
      primaryButton: { value: this.strings.actionCancel, action: cancel },
      secondaryButton: { value: this.strings.hostsRemoveAction, fontColor: this.palette.dangerStrong,
        action: (): void => {
          this.run('remove/' + id, async (): Promise<void> => {
            try {
              await this.store.removeHost(id, samePairing);
              if (current() && this.store.hostStorageError) this.store.showToast(this.strings.hostStorageFailed, '', undefined, 'alert');
            } finally {
              cancel();
            }
          });
        } },
    }, current, (): void => { cancel(); this.confirmRemove(id); });
  }

  private renameGuard(): () => boolean {
    const edit = this.renameEdit;
    const identity = this.renameIdentity;
    const id = this.renameId;
    return (): boolean => this.active() && this.renaming && edit === this.renameEdit && this.renameId === id &&
      this.store.hostOnline(id) && this.store.hasPairedHost(id) && identity === computerIdentity(this.store, id);
  }

  @Builder
  private RenameSheet() {
    HostRenameSheet({ store: this.store, palette: this.palette, strings: this.strings, hostId: this.renameId,
      initialName: this.store.hosts.find(h => h.id === this.renameId)?.name ?? '', current: this.renameGuard(),
      onClose: (): void => { this.renaming = false; } });
  }

  build() {
    Stack() {
      YuyuComputersPage({
        store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
        topInset: this.topInset, bottomInset: this.bottomInset, adding: this.adding, choice: this.choice,
        pairingsRead: this.store.hosts.length > 0 || this.store.nothingPaired, facts: this.facts, actionEpoch: this.owner,
        onOpen: (link: ComputersLink): Promise<void> => this.open(link),
        onChoose: (id: string): void => { this.choice = id; this.sync(); this.onChoose(id); },
        onHost: (id: string, action: ComputerAction): void => this.hostAction(id, action), onAgent: this.onAgent,
        onRequestRemove: (id: string): void => this.confirmRemove(id),
        onReviewPairing: (key: string): void => this.review(key),
        onConnect: (row: AccountComputer): void => this.pair([row]),
        onConnectAll: (rows: AccountComputer[], owner: string): void => this.pair(rows, owner), onTeam: this.onTeam,
      });
      Column().width(0).height(0).bindSheet($$this.renaming, this.RenameSheet, {
        height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
      });
    }.width('100%').height('100%');
  }
}
