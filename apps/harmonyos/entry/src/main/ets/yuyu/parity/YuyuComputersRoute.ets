import { initialAccountState } from '@yuyu/kit';
import type { AccountComputer, AccountViewState, DesktopEvent, HostSignal, HostSummary, RecordedSpan } from '@yuyu/kit';
import { HostRenameSheet } from '../../components/HostRenameSheet';
import { showAppAlert } from '../../state/AppAlert';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, instanceStore, InstanceViewSnapshot } from '../../state/InstanceStore';
import { ACCOUNT_COMPUTERS_KEY, AccountComputersState, emptyAccountComputers, emptyOwnRelayComputers,
  OWN_RELAY_COMPUTERS_KEY, OwnRelayComputersState } from '../../state/AccountComputers';
import { ACCOUNT_STATE_KEY, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { backSteps } from '../../state/BackSteps';
import { HostStorageClient } from '../../state/HostStorageProtocol';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { RolesProtocol, rolesUnsupported } from '../../state/RolesProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { ComputerActions, computerIdentity, computerRemoval, pairingPicks, signedInComputerOwner } from './YuyuComputersActions';
import { applyComputerReport, chosenComputer, computerDiscovery, computerQuotas, pairingScope, rememberComputer,
  restoreComputer, selectedComputers, tabComputers } from './YuyuComputersModel';
import type { ComputerAction, ComputerDestination, ComputerFacts, ComputerRecording, ComputerSummary, ComputersDestination, ComputersLink } from './YuyuComputersModel';
import { YuyuComputersPage } from './YuyuComputersPage';

const CHOICE_KEY = 'yuyu.computers.choices';
PersistentStorage.persistProp(CHOICE_KEY, '[]');
const MAX_COMPUTER_READS = 3;

interface ComputerRead {
  facts: ComputerFacts;
  summary: ComputerSummary;
  queue: Array<() => Promise<void>>;
  running: number;
  reports: Set<string>;
  listReads: number;
  online: boolean;
  signal?: HostSignal;
  pairedAt: number;
  pairing: string;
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
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('checkRename') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('sync') adding: boolean = false;
  @Prop showBack: boolean = false;
  @Prop @Watch('sync') pageVisible: boolean = true;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onChoose: (id: string) => void = () => {};
  onOpen: (link: ComputersDestination) => void = () => {};
  onHost: (id: string, action: ComputerDestination) => void = () => {};
  onReport: (id: string, span: RecordedSpan) => void = () => {};
  onQuota: (id: string) => void = () => {};
  onAgent: (id: string, agentId: string) => void = () => {};
  onTeam: (serverId: string, teamId: string) => boolean = () => false;

  @Prop isWide: boolean = false;
  @StorageLink(CHOICE_KEY) remembered: string = '[]';
  // Undefined waits for the pairing list. An empty selection explicitly means All.
  @State private choice: string | undefined = undefined;
  private choiceScope: string = '';
  private chosenPairing: string = '';
  private diagnosticsAttempt: number = 0;
  private choiceStep: number = 0;
  @State private facts: ComputerFacts[] = [];
  private confirmedLists: Map<string, string> = new Map();
  private reads: Map<string, ComputerRead> = new Map();
  @State private owner: number = -1;
  @State private renaming: boolean = false;
  @State private renameId: string = '';
  private renameIdentity: string = '';
  private renameLocks: number = 0;
  @State private advancedHost: string = '';
  private advancedIdentity: string = '';
  private advancedStep: number = 0;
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
    this.closeChoiceStep();
    this.stopConnections?.();
    this.stopConnections = undefined;
    this.removing = undefined;
    this.renaming = false;
    this.confirmedLists.clear();
    this.clear();
  }

  private openAdvanced(id: string): void {
    const read = this.reads.get(id);
    if (!this.active() || !read || !read.detail || !read.facts.mine || !this.current(read) ||
      this.advancedHost || securityLock.isLocked) return;
    this.advancedHost = id;
    this.advancedIdentity = computerIdentity(this.store, id);
    this.advancedStep = backSteps.open((): void => this.closeAdvanced());
  }

  private closeAdvanced(): void {
    if (this.advancedStep) backSteps.close(this.advancedStep);
    this.advancedStep = 0;
    this.advancedHost = '';
  }

  private closeChoiceStep(): void {
    this.closeAdvanced();
    if (this.choiceStep) backSteps.close(this.choiceStep);
    this.choiceStep = 0;
  }

  private scope(): string {
    if (!this.instance.activeId) return '';
    const owner = signedInComputerOwner(this.account, this.instance);
    if (!owner && this.account.status !== 'signedOut') return '';
    return JSON.stringify([this.instance.activeId, owner]);
  }

  private choose(id: string): void {
    if (!this.active() || this.scope() !== this.choiceScope) return;
    const selected = id ? tabComputers(this.store.hosts).find(host => host.id === id) : undefined;
    if (id && !selected) return;
    this.closeChoiceStep();
    this.choice = id;
    this.chosenPairing = selected ? this.store.hostPairingKey(id) : '';
    if (this.choiceScope && !this.showBack && !this.adding && !this.hostId) {
      this.remembered = rememberComputer(this.remembered, this.choiceScope, selected, this.chosenPairing);
    }
    if (id) this.choiceStep = backSteps.open((): void => this.choose(''));
    this.sync();
    this.onChoose(id);
  }

  private targetChanged(): void {
    this.closeChoiceStep();
    this.choice = this.hostId || undefined;
    this.chosenPairing = '';
    this.sync();
  }

  private drop(id: string): void {
    const read = this.reads.get(id);
    if (!read) return;
    this.reads.delete(id);
    read.queue = [];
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
      this.store.hostPairingKey(id) === read.pairing && this.store.hostConnectionGeneration(id) === read.facts.generation &&
      this.store.hostOnline(id);
  }

  private sync(): void {
    this.reconcile(false);
  }

  private reconcile(refresh: boolean): void {
    if (!this.stopConnections) return;
    if (!this.pageVisible) {
      this.clear();
      if (this.facts.length) this.facts = [];
      return;
    }
    let changed = false;
    const scope = this.scope();
    if (this.owner !== accountSession.sessionGeneration || scope !== this.choiceScope) {
      this.choiceScope = scope;
      this.owner = accountSession.sessionGeneration;
      this.closeChoiceStep();
      this.actions = new ComputerActions();
      this.removing = undefined;
      this.choice = this.hostId || undefined;
      this.chosenPairing = '';
      this.confirmedLists.clear();
      this.clear();
      changed = true;
    }
    if (this.removing && !this.removing()) this.removing = undefined;
    this.checkRename();
    const hosts = tabComputers(this.store.hosts);
    const readingPairings = hosts.length === 0 && !this.store.nothingPaired;
    if (!this.hostId && !this.showBack && !this.adding && !readingPairings) {
      if (this.choice && !hosts.some(h => h.id === this.choice && this.store.hostPairingKey(h.id) === this.chosenPairing)) {
        this.closeChoiceStep();
        this.choice = undefined;
      }
      if (this.choice === undefined && hosts.length > 0) {
        const saved = scope ? restoreComputer(this.remembered, scope, hosts,
          (id: string): string => this.store.hostPairingKey(id)) : undefined;
        this.choice = saved ?? hosts[0].id;
        this.chosenPairing = this.choice ? this.store.hostPairingKey(this.choice) : '';
      }
    }
    const selected = chosenComputer(hosts, this.choice ?? '');
    if (this.advancedHost && (this.adding || this.advancedHost !== selected ||
      this.advancedIdentity !== computerIdentity(this.store, this.advancedHost))) this.closeAdvanced();
    if (this.choiceStep && !readingPairings && (this.adding || hosts.length <= 1 || !selected)) {
      this.closeChoiceStep();
      this.choice = '';
    }
    const visible = this.adding ? [] : hosts.filter(h => !selected || selected === h.id);
    this.reads.forEach((read: ComputerRead, id: string): void => {
      const host = visible.find(h => h.id === id);
      // A first connection can fail without advancing the connection generation.
      if (host && read.detail === (id === selected) && host.pairedAt === read.pairedAt &&
        (read.online || !read.detail || read.signal === host.signal) &&
        read.pairing === this.store.hostPairingKey(id) &&
        read.facts.generation === this.store.hostConnectionGeneration(id) && read.online === this.store.hostOnline(id)) {
        this.systemReports(read);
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
    this.startReads();
  }

  // The visible rows share a small budget. A hidden or replaced selection owns no more slots.
  private startReads(): void {
    if (!this.active()) return;
    const reads = Array.from(this.reads.values());
    let free = MAX_COMPUTER_READS;
    for (const read of reads) free -= read.running;
    for (const read of reads) {
      while (free > 0 && read.queue.length && this.current(read)) {
        const work = read.queue.shift()!;
        read.running++;
        free--;
        void work().finally((): void => {
          read.running--;
          if (this.current(read)) this.startReads();
        });
      }
    }
  }

  private publish(): void {
    this.facts = Array.from(this.reads.values()).map((read: ComputerRead): ComputerFacts => {
      const f = read.facts;
      return { hostId: f.hostId, generation: f.generation, mine: f.mine, features: f.features.slice(),
        sessionsRead: f.sessionsRead, sessionsIssue: f.sessionsIssue, recovered: f.recovered,
        desktop: f.desktop, detailsFailed: f.detailsFailed, roleCount: f.roleCount, summary: read.summary };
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
    const read: ComputerRead = { facts, summary: {}, queue: [], running: 0, reports: new Set<string>(),
      listReads: this.store.sessionListReads[id] ?? 0, online, signal: host.signal,
      pairedAt: host.pairedAt, pairing: this.store.hostPairingKey(id), detail, watching: false, pending: new Set() };
    this.reads.set(id, read);
    if (!online) {
      if (detail && mine && host.connectionReason !== 'removed' && host.connectionReason !== 'rejected') {
        // A cold start can mark a computer offline without ever having reached it.
        const since = this.store.hostOfflineSince?.[id];
        if (read.listReads > 0 || this.store.demoOnly) {
          read.summary.lastOnline = since;
        } else if (host.signal === 'offline' || host.signal === 'unreachable' ||
          (host.signal === undefined && host.connection === 'offline')) {
          try {
            const saved = this.store.deviceCache?.lists(id)?.savedAt;
            if (saved && (!since || saved <= since)) read.summary.lastOnline = saved;
          } catch {
            // The offline status is still useful without a readable cache.
          }
        }
      }
      return;
    }
    if (this.store.isHostLoadSupported(id)) {
      read.watching = true;
      this.store.startWatchingHostLoad(id);
    }
    // A shared read may still be in flight when this page checks for an empty list.
    if (!facts.sessionsRead && (!failed || refresh)) read.queue.push(() => this.sessions(read));
    if (!mine) return;
    if (detail) {
      read.queue.push(() => this.probe(read, 'diagnostics.status'));
      if (this.store.desktopReachable(id)) read.queue.push(() => this.probe(read, 'remoteDesktop.status'));
      read.queue.push(() => this.probe(read, 'files'), () => this.probe(read, 'agents.list'));
    }
    if (this.store.hostUpdateSupportedByHost[id] === undefined) read.queue.push(() => this.probe(read, 'updates.status'));
    if (!detail) return;
    features.push('devices', 'providers', 'general', 'harnesses', 'memory', 'commands', 'workflows', 'permissions',
      'artifactsPermissions', 'mobileDevices', 'developerTools', 'plugins', 'notifications', 'rename');
    if (!this.store.hostDetails(id)) read.queue.push(() => this.probe(read, 'host.info'));
    if (!this.store.hostSettings(id)) read.queue.push(() => this.probe(read, 'settings.get'));
    read.queue.push(() => this.probe(read, 'roles'));
    for (const method of ['memory.overview', 'sshVault.get', 'artifacts.consents', 'devices.allowed']) {
      read.queue.push(() => this.report(read, method));
    }
    this.systemReports(read);
  }

  private systemReports(read: ComputerRead): void {
    if (!read.detail || !read.online || !read.facts.mine) return;
    const details = this.store.hostDetails(read.facts.hostId);
    const methods: string[] = ['remote.status'];
    if (details?.storage) methods.push('storage.scan');
    if (details?.configSync && this.instance.policy.allowCloudSync) methods.push('sync.status');
    for (const method of methods) {
      if (read.reports.has(method)) continue;
      read.reports.add(method);
      read.queue.push(() => this.report(read, method));
    }
  }

  private async report(read: ComputerRead, method: string): Promise<void> {
    if (method === 'sync.status' && (!this.instance.policy.allowCloudSync ||
      !this.store.hostDetails(read.facts.hostId)?.configSync)) {
      read.reports.delete(method);
      return;
    }
    if (method === 'storage.scan' && !this.store.hostDetails(read.facts.hostId)?.storage) {
      read.reports.delete(method);
      return;
    }
    try {
      if (method === 'storage.scan') {
        const storage = new HostStorageClient({
          requestHost: (_hostId: string, name: string, params: Object | null): Promise<Object | null> =>
            this.request(read, name, params),
        });
        const scan = await storage.scan(read.facts.hostId);
        if (!this.current(read)) return;
        read.summary.bytes = scan.totalBytes;
      } else {
        const reply = await this.request(read, method, null);
        if (!this.current(read) || !reply) return;
        if (method === 'sync.status' && !this.instance.policy.allowCloudSync) return;
        applyComputerReport(read.summary, method, reply);
      }
      this.publish();
    } catch {
      // Optional summaries do not determine whether the underlying settings page can open.
    }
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
        const roles = await new RolesProtocol(this.store, id).editable();
        if (!this.current(read)) return;
        read.facts.roleCount = roles.roles.length;
        read.facts.features.push('roles');
      } else {
        const empty: Record<string, Object> = {};
        const reply = await this.request(read, method, method === 'remoteDesktop.status' ? empty : null);
        if (!this.current(read)) return;
        if (!reply) throw new Error('Missing reply');
        if (method === 'agents.list') read.summary.quotas = computerQuotas(id, reply);
        if (method === 'remoteDesktop.status') read.facts.desktop = reply as DesktopEvent;
        if (method === 'diagnostics.status') {
          read.summary.diagnostics = ++this.diagnosticsAttempt;
          read.facts.features.push('diagnostics');
        }
      }
    } catch (error) {
      if (!this.current(read) || rolesUnsupported(error as Error)) return;
      read.facts.detailsFailed = true;
    }
    this.publish();
  }

  private active(): boolean {
    return this.pageVisible && this.stopConnections !== undefined && this.owner === accountSession.sessionGeneration;
  }

  private run(key: string, work: () => Promise<void>): void {
    const actions = this.actions;
    void actions.run(key, this.store, this.strings.language, (): boolean => this.active() && this.actions === actions, work);
  }

  private async open(link: ComputersLink): Promise<void> {
    if (!this.active()) return;
    if (link === 'back' && this.advancedHost) {
      this.closeAdvanced();
    } else if (link === 'back' && this.choiceStep) {
      this.choose('');
    } else if (link === 'refresh') {
      const discover = this.adding || !chosenComputer(tabComputers(this.store.hosts), this.choice ?? '');
      const discovery = discover ? this.store.refreshDevices() : undefined;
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

  private pairSelected(keys: string[], scope: string): void {
    if (!this.adding || !this.active() || this.store.pairing.active || this.security.locked || securityLock.isLocked ||
      this.instance.leavingId || this.instance.activeId !== instanceStore.activeInstance().id || instanceStore.gate()) return;
    const owner = signedInComputerOwner(accountSession.state, this.instance);
    if (!owner || owner !== signedInComputerOwner(this.account, this.instance) ||
      scope !== pairingScope(owner, this.instance.activeId, this.owner, securityLock.lockCount)) return;
    const devices = AppStorage.get<AccountComputersState>(ACCOUNT_COMPUTERS_KEY);
    if (!devices) return;
    const latest = computerDiscovery(owner, devices, this.own, instanceStore.activePolicy(), this.adding);
    const picks = selectedComputers(keys, latest);
    if (!picks.length) return;
    this.run('pair', async (): Promise<void> => { await this.store.pairWithComputers(picks, owner); });
  }

  private stopRecording(target: ComputerRecording): void {
    const id = target.host;
    const read = this.reads.get(id);
    if (!read || !read.detail || !read.facts.mine || read.summary.diagnostics !== target.attempt) return;
    const valid = (): boolean => this.active() && this.current(read) && !securityLock.isLocked &&
      securityLock.lockCount === target.locks && this.store.hasPairedHost(id) &&
      this.store.hosts.some(host => host.id === id && host.pairedAt === read.pairedAt);
    const canSend = (): boolean => {
      const recording = this.store.hostDiagnostics(id)?.recording;
      return valid() && recording?.startedAt === target.startedAt && recording?.sessionId === target.sessionId;
    };
    void this.actions.run('stop-recording/' + id, this.store, this.strings.language, valid, async (): Promise<void> => {
      if (!canSend()) return;
      const result = await this.store.stopDiagnosticsRecording(id, canSend);
      if (!valid() || !result?.span) return;
      if (this.store.hostDiagnostics(id)?.recording && !canSend()) return;
      this.onReport(id, result.span);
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
      } else if (!this.renaming && !this.security.locked && !securityLock.isLocked && this.current(read)) {
        this.renameEdit++;
        this.renameId = id;
        this.renameIdentity = computerIdentity(this.store, id);
        this.renameLocks = securityLock.lockCount;
        this.renaming = true;
      }
    } else this.onHost(id, action);
  }

  private confirmRemove(id: string): void {
    if (!this.active() || this.removing) return;
    const target = computerRemoval(this.store, id);
    if (!target) return;
    const owner = this.owner;
    const current = (): boolean => this.active() && this.owner === owner && this.removing === current && target.current();
    const cancel = (): void => { if (this.removing === current) this.removing = undefined; };
    this.removing = current;
    showAppAlert(this.getUIContext(), {
      title: this.strings.hostsRemoveConfirmTitle.replace('%s', () => target.name),
      message: this.strings.hostsRemoveConfirmBody,
      primaryButton: { value: this.strings.actionCancel, action: cancel },
      secondaryButton: { value: this.strings.hostsRemoveAction, fontColor: this.palette.dangerStrong,
        action: (): void => {
          this.run('remove/' + id, async (): Promise<void> => {
            try {
              await this.store.removeHost(id, target.samePairing);
              if (current() && this.store.hostStorageError) this.store.showToast(this.strings.hostStorageFailed, '', undefined, 'alert');
            } finally {
              cancel();
            }
          });
        } },
    }, current, (): void => { cancel(); this.confirmRemove(id); });
  }

  private checkRename(): void {
    if (this.renaming && (this.security.locked || securityLock.isLocked || this.renameLocks !== securityLock.lockCount ||
      this.renameIdentity !== computerIdentity(this.store, this.renameId))) this.renaming = false;
  }

  private renameGuard(): () => boolean {
    const edit = this.renameEdit;
    const identity = this.renameIdentity;
    const locks = this.renameLocks;
    const id = this.renameId;
    return (): boolean => this.active() && this.renaming && edit === this.renameEdit && this.renameId === id &&
      !securityLock.isLocked && locks === securityLock.lockCount && this.store.hostOnline(id) &&
      this.store.hasPairedHost(id) && identity === computerIdentity(this.store, id);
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
        topInset: this.topInset, bottomInset: this.bottomInset, adding: this.adding, showBack: this.showBack, choice: this.choice ?? '',
        pairingsRead: this.store.hosts.length > 0 || this.store.nothingPaired, facts: this.facts, actionEpoch: this.owner,
        onOpen: (link: ComputersLink): Promise<void> => this.open(link),
        onChoose: (id: string): void => this.choose(id),
        advanced: this.advancedHost.length > 0, pageVisible: this.pageVisible, onAdvanced: (id: string): void => this.openAdvanced(id),
        onStopRecording: (target: ComputerRecording): void => this.stopRecording(target),
        onHost: (id: string, action: ComputerAction): void => this.hostAction(id, action), onAgent: this.onAgent, onQuota: this.onQuota,
        onRequestRemove: (id: string): void => this.confirmRemove(id),
        onReviewPairing: (key: string): void => this.review(key),
        onConnect: (row: AccountComputer): void => this.pair([row]),
        onConnectSelected: (keys: string[], scope: string): void => this.pairSelected(keys, scope),
        onConnectAll: (rows: AccountComputer[], owner: string): void => this.pair(rows, owner), onTeam: this.onTeam,
      });
      Column().width(0).height(0).bindSheet($$this.renaming, this.RenameSheet, {
        height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
      });
    }.width('100%').height('100%');
  }
}
