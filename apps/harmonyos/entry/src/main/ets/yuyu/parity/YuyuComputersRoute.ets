import { initialAccountState } from '@yuyu/kit';
import type { AccountComputer, AccountViewState, DesktopEvent, HostSummary } from '@yuyu/kit';
import { ACCOUNT_COMPUTERS_KEY, AccountComputersState, emptyAccountComputers } from '../../state/AccountComputers';
import { ACCOUNT_STATE_KEY, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { RolesProtocol, rolesUnsupported } from '../../state/RolesProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { chosenComputer, tabComputers } from './YuyuComputersModel';
import type { ComputerAction, ComputerFacts, ComputersLink } from './YuyuComputersModel';
import { YuyuComputersPage } from './YuyuComputersPage';

interface ComputerRead {
  facts: ComputerFacts;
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
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('sync') adding: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onChoose: (id: string) => void = () => {};
  onOpen: (link: ComputersLink) => void = () => {};
  onHost: (id: string, action: ComputerAction) => void = () => {};
  onAgent: (id: string, agentId: string) => void = () => {};
  onRequestRemove: (id: string) => void = () => {};
  onReviewPairing: (key: string) => void = () => {};
  onConnect: (computer: AccountComputer) => void = () => {};
  onConnectAll: (computers: AccountComputer[], owner: string) => void = () => {};
  onTeam: (serverId: string, teamId: string) => void = () => {};

  @State private choice: string = '';
  @State private facts: ComputerFacts[] = [];
  private confirmedLists: Map<string, string> = new Map();
  private reads: Map<string, ComputerRead> = new Map();
  private owner: number = -1;
  private stopConnections?: () => void;

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange((): void => this.sync());
    this.sync();
    if (this.devices.status !== 'ready' || this.adding) void this.store.refreshDevices();
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopConnections = undefined;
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
      this.choice = this.hostId;
      this.confirmedLists.clear();
      this.clear();
      changed = true;
    }
    const hosts = tabComputers(this.store.hosts);
    const selected = chosenComputer(hosts, this.choice);
    const visible = this.adding ? [] : hosts.filter(h => !selected || selected === h.id);
    this.reads.forEach((read: ComputerRead, id: string): void => {
      const host = visible.find(h => h.id === id);
      if (host && read.detail === (id === selected) && host.pairedAt === read.pairedAt &&
        read.facts.generation === this.store.hostConnectionGeneration(id) && read.online === this.store.hostOnline(id)) return;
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
    const read: ComputerRead = { facts, online, pairedAt: host.pairedAt, detail, watching: false, pending: new Set() };
    this.reads.set(id, read);
    if (!online) return;
    if (this.store.isHostLoadSupported(id)) {
      read.watching = true;
      this.store.startWatchingHostLoad(id);
    }
    // AppStore exposes failures and rows, but no completion flag for an empty list.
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
      if (!this.current(read)) return;
      read.facts.sessionsIssue = rolesUnsupported(error as Error) ? 'unsupported' : 'failed';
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

  private open(link: ComputersLink): void {
    if (!this.stopConnections) return;
    if (link === 'refresh') {
      void this.store.refreshDevices();
      this.clear();
      this.reconcile(true);
    }
    this.onOpen(link);
  }

  build() {
    YuyuComputersPage({
      store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
      topInset: this.topInset, bottomInset: this.bottomInset, adding: this.adding, choice: this.choice,
      pairingsRead: this.store.hosts.length > 0 || this.store.nothingPaired, facts: this.facts,
      onOpen: (link: ComputersLink): void => this.open(link),
      onChoose: (id: string): void => { this.choice = id; this.sync(); this.onChoose(id); },
      onHost: this.onHost, onAgent: this.onAgent, onRequestRemove: this.onRequestRemove,
      onReviewPairing: this.onReviewPairing, onConnect: this.onConnect, onConnectAll: this.onConnectAll, onTeam: this.onTeam,
    });
  }
}
