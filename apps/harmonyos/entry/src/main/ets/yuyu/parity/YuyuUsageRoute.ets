import { openGuardedExternalLink } from '../../state/ExternalLinkGuard';
import { listProviderPresets, refreshModelProviderBalance } from '../../state/ProvidersProtocol';
import type { ProviderRow } from './ProviderBoard';
import { common } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { initialAccountState } from '@yuyu/kit';
import type { AccountViewState } from '@yuyu/kit';
import { showAppToast } from '../../components/ToastOverlay';
import { UsageLimitsResetSheet } from '../../components/UsageLimitsResetSheet';
import type { UsageFile } from '../../components/UsageExport';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import type { HostWireEvent } from '../../state/LiveSessions';
import { UsageCalendar } from '../../state/UsageCalendar';
import { UsageFeed } from '../../state/UsageFeed';
import { reportedPlans, UsageLimitsFeed } from '../../state/UsageLimitsFeed';
import type { UsageLimitsFeedState } from '../../state/UsageLimitsFeed';
import { refreshUsageLimits, usageLimitsTitle } from '../../state/UsageLimitsModel';
import type { SubscriptionChange } from '../../state/UsageSubscriptions';
import type { PlanLimitDisplayMode, UsageLimitsCard, UsageLimitsPlace } from '../../state/UsageLimitsModel';
import type { UsageHost, UsageRange, UsageScope, UsageState } from '../../state/UsageTypes';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { isUnknownMethodError } from '../YuyuServerCopy';
import { checkUsageRecord, exportUsageFile, recordAvailable, recordFailure, recordHost, resetCard,
  spendConfirmedReset, usageDidNotRun, UsageRecordsSheet, usageRequest } from './YuyuUsageActions';
import type { UsageLogChoice, UsageTarget } from './YuyuUsageActions';
import { usageWords } from './YuyuUsageText';
import { focusFor, planSummary, usageAgentLinks, usageCalendar } from './YuyuUsageModel';
import type { UsageAgentLink, UsageFocus, UsageInput, UsageRecordActions } from './YuyuUsageModel';
import { YuyuUsagePage } from './YuyuUsagePage';

interface ActiveRead { hostId: string; cancel: () => void; }
interface ReimportAttempt { started: boolean; cancel?: () => void; }

// AppStore.openUsage() follows the global host selection. These two feeds belong to this route only.
@Component
export struct YuyuUsageRoute {
  @ObjectLink @Watch('syncHosts') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('syncHosts') account: AccountViewState = initialAccountState();
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('targetChanged') quotaVisit: number = 0;
  @Prop openQuota: boolean = false;
  @Prop usageAgentId: string = '';
  @Prop providerCardId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onLeave: () => void = () => {};
  onOpenCard: (card: UsageLimitsCard) => void = () => {};
  onProviders: (host: string) => void = () => {};
  @State private balanceBusy: boolean = false;
  @State private failedBalances: string[] = [];
  onOpenAgent: (hostId: string, agentId?: string) => void = () => {};

  @State private target: UsageTarget | null = null;
  @State private sheetOpen: boolean = false;
  @State private busy: boolean = false;
  @State private exporting: boolean = false;
  private sequence: number = 0;
  private permitWrite?: () => boolean;
  @State private logRevision: number = 0;
  private reimport?: ReimportAttempt;
  @State private selected: string = '';
  @State private focus: UsageFocus | null = null;
  @State private revision: number = 0;
  @State @Watch('publish') private input: UsageInput | null = null;
  private paint: number = -1;
  private lastPaint: number = 0;

  private publish(): void {
    const wait = this.lastPaint + 240 - Date.now();
    if (!this.input || this.input.limits.cards.length < 17 || wait <= 0) {
      clearTimeout(this.paint);
      this.paint = -1;
      this.lastPaint = Date.now();
      this.revision++;
    } else if (this.paint === -1) {
      this.paint = setTimeout((): void => {
        this.paint = -1;
        this.lastPaint = Date.now();
        this.revision++;
      }, wait);
    }
  }

  private feed?: UsageFeed;
  private limits?: UsageLimitsFeed;
  private owner: string = '';
  private epoch: number = 0;
  private query: number = 0;
  private hosts: UsageHost[] = [];
  private connections: Map<string, number> = new Map();
  private pending: Set<ActiveRead> = new Set();
  private unsupported: Set<string> = new Set();
  private missing: Set<string> = new Set();
  private failed: Set<string> = new Set();
  private stopEvents?: () => void;
  private stopConnections?: () => void;

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange((): void => this.syncHosts());
    this.stopEvents = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
      if (!this.current(id, this.epoch) || (this.selected && id !== this.selected)) return;
      const raw = event.raw as Record<string, Object>;
      if (!this.feed?.receive(id, raw)) this.limits?.receive(id, raw);
    });
    this.selected = this.hostId;
    if (this.usageAgentId) {
      // The account key can contain an email. Keep it off the navigation stack and
      // use an empty selection until a fresh list confirms the account and its places.
      const card = this.store.usageLimits.cards.find(item => this.matchesAccountLink(item));
      this.focus = { account: card?.key ?? '', places: [], window: null };
    }
    this.start();
  }

  private matchesAccountLink(card: UsageLimitsCard): boolean {
    if (card.provider !== (this.providerCardId.length > 0) || (card.provider && card.id !== this.providerCardId)) {
      return false;
    }
    return card.places.some(place => place.hostId === this.hostId && place.agentId === this.usageAgentId);
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopEvents?.();
    this.stopConnections = undefined;
    this.stopEvents = undefined;
    this.stop();
  }

  private stop(): void {
    clearTimeout(this.paint);
    this.paint = -1;
    this.epoch++;
    this.balanceBusy = false;
    this.failedBalances = [];
    this.dismiss();
    this.exporting = false;
    this.feed?.close();
    this.limits?.close();
    this.pending.forEach((read: ActiveRead): void => read.cancel());
    this.pending.clear();
    this.connections.clear();
    this.clearIssues();
  }

  private clearIssues(): void {
    this.failed.clear();
    this.missing.clear();
    this.unsupported.clear();
  }

  private targetChanged(): void {
    if (this.stopConnections && this.hostId !== this.selected) this.select(this.hostId);
  }

  private select(id: string): void {
    if (!this.stopConnections) return;
    if (id !== this.selected) this.dismiss();
    this.selected = id;
    if (this.owner !== this.ownerKey() || this.focus) {
      this.focus = null;
      this.start();
    } else {
      this.syncHosts();
    }
  }

  private ownerKey(): string {
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner()]);
  }

  private current(id: string, epoch: number): boolean {
    return epoch === this.epoch && this.owner === this.ownerKey() &&
      this.connections.get(id) === this.store.hostConnectionGeneration(id) && this.store.hostOnline(id);
  }

  private async read(id: string, method: string, params: Object | null, epoch: number): Promise<Object | null> {
    const generation = this.connections.get(id);
    const valid = (): boolean => this.current(id, epoch) && generation === this.connections.get(id) &&
      (method === 'usage.total' || method === 'usage.status' || !this.selected || this.selected === id);
    // The connection can wait for a transport slot after the confirmation has been checked.
    const write = method === 'usage.clearRecord' || method === 'usage.reimport' || method === 'agents.spendReset';
    const permit = this.permitWrite;
    const target = write ? this.target : null;
    const selected = this.selected;
    const reimport = method === 'usage.reimport' ? this.reimport : undefined;
    const canSend = (_resending?: boolean, writing?: boolean): boolean => {
      if (!valid() || (write && (!permit || this.permitWrite !== permit || !permit()))) return false;
      if (reimport && writing) reimport.started = true;
      return true;
    };
    if (!canSend()) throw new Error('offline');
    let request: ActiveRead | undefined;
    try {
      const reply = await usageRequest(this.store, id, method, params, canSend, (cancel: () => void): void => {
        if (reimport) reimport.cancel = cancel;
        request = { hostId: id, cancel };
        this.pending.add(request);
      }, write ? 'noReplay' : undefined);
      if (!valid()) throw new Error('Cancelled');
      if (write && method !== 'agents.spendReset' && reply !== null && reply !== undefined) {
        throw new Error('Unexpected usage receipt');
      }
      if (method === 'agents.list') {
        reportedPlans(id, reply);
        this.failed.delete(id);
        this.missing.delete(id);
      }
      if (method === 'usage.summary') {
        this.unsupported.delete(id);
        return planSummary(reply, id, this.focus);
      }
      return reply;
    } catch (error) {
      const old = isUnknownMethodError(error);
      // A broken connection closes the sheet before the canceled call reports its outcome.
      if (target && !valid() && epoch === this.epoch && this.active() && this.sequence === target.id &&
        this.selected === selected && !old && !usageDidNotRun(error as Error)) {
        const words = usageWords(this.language);
        showAppToast(target.kind === 'reset' ? words.resetLost :
          target.kind === 'clear' ? words.clearUnknown : words.importUnknown);
      }
      if (valid() && method === 'agents.list') (old ? this.missing : this.failed).add(id);
      if (valid() && old && method === 'usage.summary') this.unsupported.add(id);
      throw error as Error;
    } finally {
      if (request) this.pending.delete(request);
    }
  }

  private syncHosts(): void {
    if (!this.stopConnections) return;
    if (this.owner !== this.ownerKey()) {
      this.select(this.hostId);
      return;
    }
    this.feed?.setForeground(this.store.inForeground !== false);
    if (this.target && !this.sameTarget(this.target)) this.dismiss();
    const hosts = this.store.hosts.map((h): UsageHost =>
      ({ id: h.id, name: h.name, online: this.store.hostOnline(h.id) }));
    const selected = hosts.filter(h => !this.selected || this.selected === h.id);
    for (const old of this.hosts) {
      if (!hosts.some(h => h.id === old.id)) {
        this.feed?.forget(old.id);
        this.limits?.forget(old.id);
      }
    }
    const replaced = new Set<string>();
    let changed = false;
    this.connections.forEach((generation: number, id: string): void => {
      if (hosts.some(h => h.id === id && h.online) && generation === this.store.hostConnectionGeneration(id)) return;
      this.connections.delete(id);
      this.pending.forEach((read: ActiveRead): void => { if (read.hostId === id) read.cancel(); });
      if (selected.some(h => h.id === id && h.online)) replaced.add(id);
      this.unsupported.delete(id);
      this.failed.delete(id);
      this.missing.delete(id);
      changed = true;
    });
    if (!changed && this.input && this.input.usage?.hosts.length === selected.length &&
      selected.every(h => this.input?.usage?.hosts.some(old => old.id === h.id)) &&
      hosts.length === this.hosts.length && hosts.every((h, i) =>
      h.id === this.hosts[i].id && h.name === this.hosts[i].name && h.online === this.hosts[i].online)) return;
    this.hosts = hosts;
    for (const h of hosts) if (h.online) this.connections.set(h.id, this.store.hostConnectionGeneration(h.id));
    if (!this.input) {
      this.input = { hosts, usage: null, limits: { cards: [], unreported: [] }, phase: 'reading',
        busy: true, failedHosts: [], limitHosts: [], actions: [] };
      this.feed?.open(selected, hosts);
      this.limits?.open(selected);
    } else {
      // A new connection can replace the old one without an intervening offline event.
      if (replaced.size) {
        const offline = selected.map((h): UsageHost =>
          ({ id: h.id, name: h.name, online: h.online && !replaced.has(h.id) }));
        this.feed?.updateHosts(offline, hosts);
        this.limits?.updateHosts(offline);
      }
      this.feed?.updateHosts(selected, hosts);
      this.limits?.updateHosts(selected);
    }
  }

  private start(): void {
    this.stop();
    this.owner = this.ownerKey();
    const epoch = this.epoch;
    const call = (id: string, method: string, params: Object | null): Promise<Object | null> =>
      this.read(id, method, params, epoch);
    this.limits = new UsageLimitsFeed(call, (state: UsageLimitsFeedState): void => {
      if (!this.input || epoch !== this.epoch || this.owner !== this.ownerKey()) return;
      const failures = this.hosts.filter(h => this.failed.has(h.id)).map(h => h.name);
      this.input = { hosts: this.hosts, usage: this.input.usage, unsupported: this.input.unsupported,
        actions: this.input.actions, limits: state.limits, limitHosts: state.hosts, busy: state.busy,
        failedHosts: Array.from(new Set(state.failedHosts.concat(failures))),
        missingLimits: this.hosts.filter(h => this.missing.has(h.id)).map(h => h.name),
        phase: failures.length && state.phase === 'empty' ? 'failed' : state.phase };
      if (this.focus && !this.focus.places.length && this.usageAgentId) {
        const card = state.limits.cards.find(item => item.key === this.focus?.account && this.matchesAccountLink(item));
        if (card) this.showFocus(focusFor(card, null));
      }
    }, Date.now, undefined, true); // Offer per-agent actions independently of subscription dates.
    this.startStats();
    this.input = null;
    this.syncHosts();
  }

  private startStats(): void {
    this.feed?.close();
    const epoch = this.epoch;
    const query = ++this.query;
    const call = (id: string, method: string, params: Object | null): Promise<Object | null> => {
      if (query !== this.query) return Promise.reject(new Error('Cancelled'));
      return this.read(id, method, params, epoch);
    };
    this.feed = new UsageFeed(call, (state: UsageState): void => {
      if (query !== this.query) return;
      if (!this.input || epoch !== this.epoch || this.owner !== this.ownerKey()) return;
      const actions: UsageRecordActions[] = [];
      for (const host of state.hosts) {
        if (this.sheetOpen && this.target?.kind === 'logs' && this.target.hostId === host.id) {
          if (host.status?.fromComputer === false) {
            this.dismiss(this.target.id);
            showAppToast(usageWords(this.language).changed);
          } else if (host.error !== null && !this.reimport?.started &&
            this.input.usage?.hosts.find(previous => previous.id === host.id)?.error === null) {
            // Keep the selection, but recovery cannot revive a tap or a queued write.
            this.logRevision++;
            this.permitWrite = undefined;
            this.reimport?.cancel?.();
            this.reimport = undefined;
            this.busy = false;
          }
        }
        if (!host.online || !host.status || host.status.unavailable || host.error) continue;
        actions.push({ hostId: host.id, logs: host.status.fromComputer && host.status.logs.length > 0,
          clear: host.status.recordSince !== null });
      }
      this.input = { hosts: this.hosts, usage: state, actions, unsupported: Array.from(this.unsupported),
        limits: this.input.limits, limitHosts: this.input.limitHosts, busy: this.input.busy,
        failedHosts: this.input.failedHosts, missingLimits: this.input.missingLimits, phase: this.input.phase };
      this.limits?.setUsed(state.used);
    }, (): UsageCalendar => {
      const calendar = new UsageCalendar(i18n.getCalendar(this.language).getFirstDayOfWeek() - 1, i18n.getTimeZone().getID());
      return usageCalendar(calendar, this.focus);
    }, Date.now, this.store.deviceCache ?? undefined, this.focus !== null);
    this.feed.setForeground(this.store.inForeground !== false);
    const previous = this.input?.usage;
    if (previous) {
      this.feed.setScope(previous.scope);
      this.feed.setRange(previous.range);
    }
  }

  private showFocus(focus: UsageFocus | null): void {
    if (!this.stopConnections) return;
    this.focus = focus;
    this.startStats();
    this.feed?.open(this.hosts.filter(h => !this.selected || h.id === this.selected), this.hosts);
  }

  private retryMissingProviders(): void {
    const epoch = this.epoch;
    const selected = this.selected;
    for (const host of this.hosts) {
      const id = host.id;
      if (!host.online || (selected && selected !== id) || this.store.hostProvidersByHost[id] !== undefined) continue;
      const generation = this.store.hostConnectionGeneration(id);
      const current = (): boolean => this.active() && this.selected === selected && this.current(id, epoch) &&
        this.store.hostConnectionGeneration(id) === generation && this.store.hostProvidersByHost[id] === undefined;
      void this.store.refreshHostProviders(id, current);
    }
  }

  private availableProvider(item: ProviderRow): boolean {
    return this.active() && this.current(item.host, this.epoch) && (!this.selected || this.selected === item.host) &&
      this.store.providersForHost(item.host).some(p => p.id === item.key && p.enabled &&
        (p.presetId ?? '') === item.preset && (p.balanceReader ?? '') === item.reader);
  }

  private async website(item: ProviderRow): Promise<void> {
    if (!this.availableProvider(item)) return;
    const epoch = this.epoch;
    if (item.preset) {
      try {
        const presets = await listProviderPresets((method: string, params: Object | null) =>
          this.read(item.host, method, params, epoch));
        if (!this.current(item.host, epoch) || !this.availableProvider(item)) return;
        const address = presets.find(p => p.id === item.preset)?.website;
        if (address?.startsWith('https://')) {
          openGuardedExternalLink(this.getUIContext().getHostContext() as common.UIAbilityContext,
            address, this.language, { appLinkingOnly: false });
          return;
        }
      } catch {
        // Older computers may only have provider settings.
      }
    }
    if (this.current(item.host, epoch) && this.availableProvider(item)) this.onProviders(item.host);
  }

  private async readBalances(rows: ProviderRow[]): Promise<void> {
    if (this.balanceBusy || !rows.length || !this.active()) return;
    const epoch = this.epoch;
    const selected = this.selected;
    const active = (): boolean => this.epoch === epoch && this.selected === selected && this.active();
    const queue = rows.filter(item => item.reader && item.online && this.availableProvider(item));
    const remaining = new Map<string, number>();
    const received = new Set<string>();
    const generations = new Map<string, number>();
    for (const row of queue) {
      remaining.set(row.host, (remaining.get(row.host) ?? 0) + 1);
      generations.set(row.host, this.store.hostConnectionGeneration(row.host));
    }
    let next = 0;
    const failed = new Set<ProviderRow>();
    const worker = async (): Promise<void> => {
      while (active() && next < queue.length) {
        const item = queue[next++];
        const id = item.host;
        const current = (): boolean => active() && this.current(id, epoch) &&
          this.store.hostConnectionGeneration(id) === generations.get(id);
        try {
          if (current() && this.availableProvider(item)) {
            const result = await refreshModelProviderBalance((method: string, params: Object | null) =>
              this.read(id, method, params, epoch), item.key);
            received.add(id);
            if (!result || result.error) failed.add(item);
          }
        } catch {
          failed.add(item);
        }
        // Publish each computer once, as soon as its last balance settles.
        const left = remaining.get(id)! - 1;
        remaining.set(id, left);
        if (!left && received.has(id) && current() && await this.store.refreshHostProviders(id, current) === false) {
          for (const row of queue) if (row.host === id) failed.add(row);
        }
      }
    };
    this.balanceBusy = true;
    try {
      const workers: Promise<void>[] = [];
      for (let i = 0; i < Math.min(4, queue.length); i++) workers.push(worker());
      await Promise.all(workers);
      if (!active()) return;
      const names = new Set<string>();
      const stale = new Set<string>(this.failedBalances);
      for (const item of queue) {
        if (!this.availableProvider(item) || generations.get(item.host) !== this.store.hostConnectionGeneration(item.host)) continue;
        const provider = this.store.providersForHost(item.host).find(p => p.id === item.key);
        const key = JSON.stringify([item.host, item.key, provider?.balance?.fetchedAt]);
        if (failed.has(item)) {
          stale.add(key);
          names.add(item.name + (item.hostName ? ' (' + item.hostName + ')' : ''));
        } else stale.delete(key);
      }
      this.failedBalances = Array.from(stale);
      if (names.size) {
        const zh = this.language === 'zh-CN';
        const list = Array.from(names).join(zh ? '、' : ', ');
        showAppToast(zh ? list + ' 的余额没刷到' : 'Could not refresh balances for ' + list);
      }
    } finally {
      if (this.epoch === epoch && this.active()) this.balanceBusy = false;
    }
  }

  private active(): boolean {
    return this.stopConnections !== undefined && this.owner === this.ownerKey();
  }

  private async savePlan(key: string, change: SubscriptionChange, retry?: UsageLimitsPlace[]): Promise<UsageLimitsPlace[]> {
    if (!this.active() || !this.limits || !this.input?.limits.cards.some(card => card.key === key)) {
      throw new Error('Subscription unavailable');
    }
    return this.store.saveUsageSubscription(key, change, retry, this.limits);
  }

  private async readPlan(key: string): Promise<boolean> {
    const limits = this.limits;
    const card = this.input?.limits.cards.find(item => item.key === key);
    if (!this.active() || !limits || !card) return false;
    const epoch = this.epoch;
    return refreshUsageLimits(card, (host: string, agent: string): Promise<void> => {
      if (!this.current(host, epoch) || this.limits !== limits ||
        !this.input?.limits.cards.some(item => item.key === key &&
          item.places.some(place => place.hostId === host && place.agentId === agent))) {
        return Promise.reject(new Error('Account unavailable'));
      }
      return limits.refreshAgent(host, agent);
    });
  }

  private openPlace(key: string, host: string, agent: string): void {
    if (this.active() && this.current(host, this.epoch) && this.input?.limits.cards.some(card => card.key === key &&
      !card.provider && card.places.some(place => place.hostId === host && place.agentId === agent && place.connected))) {
      this.onOpenAgent(host, agent);
    }
  }

  private openAgent(link: UsageAgentLink): void {
    if (!this.active() || !this.current(link.hostId, this.epoch) ||
      !usageAgentLinks(this.input, this.selected, link.key).some(item => item.hostId === link.hostId &&
        item.agentId === link.agentId && item.kind === link.kind)) return;
    this.onOpenAgent(link.hostId, link.agentId);
  }

  private display(mode: PlanLimitDisplayMode): void {
    if (!this.active() || this.store.planLimitDisplayMode === mode) return;
    try { this.store.setPlanLimitDisplayMode(mode); }
    catch { showAppToast(usageWords(this.language).saveFailed); }
  }

  private async share(file: UsageFile): Promise<void> {
    if (this.exporting || !this.active() || !this.input?.usage?.page) return;
    this.exporting = true;
    const epoch = this.epoch;
    const current = (): boolean => epoch === this.epoch && this.active();
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await exportUsageFile(context, file, usageWords(this.language), current);
    } catch {
      if (current()) showAppToast(usageWords(this.language).exportFailed);
    } finally {
      if (epoch === this.epoch) this.exporting = false;
    }
  }

  private present(hostId: string, kind: 'logs' | 'clear' | 'reset', card?: UsageLimitsCard): void {
    if (this.sheetOpen || this.busy || !this.active()) return;
    const host = this.input?.usage?.hosts.find(h => h.id === hostId);
    if (!host || !this.current(hostId, this.epoch)) {
      showAppToast(usageWords(this.language).changed);
      return;
    }
    let canWrite: () => boolean;
    try {
      canWrite = this.store.hostWriteGuard(hostId);
    } catch {
      showAppToast(usageWords(this.language).changed);
      return;
    }
    const target: UsageTarget = { id: ++this.sequence, hostId, hostName: host.name, canWrite, kind,
      account: card?.key ?? '', agentId: card?.resets?.agentId ?? '', since: host.status?.recordSince ?? null };
    if (!canWrite() || !this.available(target)) {
      showAppToast(usageWords(this.language).changed);
      return;
    }
    this.target = target;
    this.sheetOpen = true;
  }

  private sameTarget(target: UsageTarget): boolean {
    return this.sheetOpen && this.target?.id === target.id && this.active() && this.current(target.hostId, this.epoch) &&
      target.canWrite() &&
      this.store.hosts.some(h => h.id === target.hostId && h.name === target.hostName) &&
      (!this.selected || this.selected === target.hostId);
  }

  private available(target: UsageTarget, choice?: string): boolean {
    if (!this.input) return false;
    if (target.kind === 'reset') {
      const card = resetCard(target, this.input.limits, choice);
      return card !== undefined && (choice === undefined || !card.resets?.error);
    }
    const host = recordHost(target, this.input);
    return !!host && recordAvailable(target, host.status, choice);
  }

  private dismiss(id?: number): void {
    if (id !== undefined && this.target?.id !== id) return;
    // Keep the content mounted until its own closing animation finishes.
    this.sheetOpen = false;
    this.busy = false;
    this.permitWrite = undefined;
    this.reimport = undefined;
  }

  private willDismiss(id?: number): (action: DismissSheetAction) => void {
    return (action: DismissSheetAction): void => {
      if (id === undefined || this.target?.id !== id || this.busy) return;
      this.dismiss(id);
      action.dismiss();
    };
  }

  private sheetClosed(id?: number): () => void {
    return (): void => {
      if (id === undefined || this.target?.id !== id) return;
      this.dismiss(id);
      this.target = null;
    };
  }

  private async spend(target: UsageTarget, host: string, agent: string, credit: string, request: string): Promise<string> {
    if (!this.limits || this.permitWrite || host !== target.hostId || agent !== target.agentId) return 'no_credit';
    const valid = (): boolean => this.sameTarget(target) && this.available(target, credit);
    this.permitWrite = valid;
    try {
      return await spendConfirmedReset(this.store, this.limits, target, credit, request, valid);
    } catch (error) {
      if (isUnknownMethodError(error)) return 'unsupported';
      if (usageDidNotRun(error as Error)) return 'not_sent';
      throw error as Error;
    } finally {
      if (this.permitWrite === valid) this.permitWrite = undefined;
    }
  }

  private async importOrClear(target: UsageTarget, choice: UsageLogChoice | null, revision: number): Promise<void> {
    const current = (): boolean => revision === this.logRevision && this.sameTarget(target);
    if (this.busy || !this.feed || !current()) return;
    const feed = this.feed;
    const clear = target.kind === 'clear';
    const identity = choice?.identity ?? '';
    const agent = choice?.agentId ?? '';
    if (!clear && (!choice || !this.available(target, identity))) return;
    const valid = (): boolean => current() && this.feed === feed && this.available(target, identity);
    const words = usageWords(this.language);
    const reimport: ReimportAttempt | undefined = clear ? undefined : { started: false };
    this.reimport = reimport;
    const onStart = (cancel: () => void): void => { if (reimport) reimport.cancel = cancel; };
    let submitted = false;
    this.busy = true;
    try {
      if (!await checkUsageRecord(this.store, feed, target, identity, valid, onStart) || !valid()) {
        if (current()) showAppToast(words.changed);
        return;
      }
      this.permitWrite = valid;
      submitted = true;
      if (clear) await feed.clearRecord(target.hostId);
      else await feed.reimportAgent(target.hostId, agent);
      if (current()) {
        const status = this.input?.usage?.hosts.find(host => host.id === target.hostId)?.status;
        if (!clear && status?.logs.some(log => log.agentId === agent && log.error !== null)) {
          showAppToast(words.importIncomplete);
        } else {
          showAppToast(clear ? words.cleared : words.importing, '', undefined, clear ? 'check' : 'refresh');
        }
      }
    } catch (error) {
      if (current()) showAppToast(recordFailure(words, clear, submitted, error as Error));
    } finally {
      if (revision === this.logRevision) this.dismiss(target.id);
    }
  }

  @Builder
  private Confirm(target: UsageTarget) {
    if (target.kind === 'reset' && this.input && resetCard(target, this.input.limits)) {
      UsageLimitsResetSheet({
        card: resetCard(target, this.input!.limits)!,
        title: usageLimitsTitle(resetCard(target, this.input!.limits)!, this.input!.limits.cards),
        connected: this.sameTarget(target), palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
        spendReset: (host: string, agent: string, credit: string, request: string) =>
          this.spend(target, host, agent, credit, request),
        refreshAfterReset: async (card: UsageLimitsCard): Promise<void> => {
          const limits = this.limits;
          if (limits && this.sameTarget(target)) {
            await refreshUsageLimits(card, (host: string, agent: string) => limits.refreshAgent(host, agent));
          }
        },
        onBusyChange: (busy: boolean): void => { if (this.sheetOpen && this.target?.id === target.id) this.busy = busy; },
        onCancel: (): void => this.dismiss(target.id),
        onSpent: (): void => {
          if (this.sameTarget(target)) {
            this.dismiss();
            showAppToast(usageWords(this.language).resetDone);
          }
        },
      });
    } else if (target.kind === 'logs' || (target.kind === 'clear' && recordHost(target, this.input))) {
      UsageRecordsSheet({ host: recordHost(target, this.input) ?? null, hostName: target.hostName,
        limitHosts: this.input?.limitHosts ?? [],
        clear: target.kind === 'clear', language: this.language, palette: this.palette, textSizeIndex: this.textSizeIndex,
        busy: this.busy, logRevision: this.logRevision,
        onConfirm: (choice: UsageLogChoice | null, revision: number): void => {
          void this.importOrClear(target, choice, revision);
        },
        onClose: (): void => this.dismiss(target.id) });
    } else {
      Text(usageWords(this.language).changed).fontColor(this.palette.ink2).padding(18);
    }
  }

  @Builder
  private Sheet() {
    if (this.target) {
      ForEach([this.target!], (target: UsageTarget) => {
        this.Confirm(target);
      }, (target: UsageTarget): string => String(target.id));
    }
  }

  build() {
    Stack() {
      YuyuUsagePage({
        store: this.store, palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
        topInset: this.topInset, bottomInset: this.bottomInset, isDark: this.isDark, reduceMotion: this.reduceMotion,
        onVisibleCard: (key: string, visible: boolean): void => this.limits?.setVisible(key, visible),
        readInput: (): UsageInput | null => this.input, revision: this.revision, quotaVisit: this.quotaVisit,
        openQuota: this.openQuota, initialHostId: this.selected, focus: this.focus, onLeave: this.onLeave,
        balanceBusy: this.balanceBusy, failedBalances: this.failedBalances,
        onBalances: (rows: ProviderRow[]): void => { void this.readBalances(rows); },
        onProviderSite: (item: ProviderRow): void => { void this.website(item); },
        onProviderSettings: (item: ProviderRow): void => { if (this.availableProvider(item)) this.onProviders(item.host); },
        onOpenFilters: (): void => this.feed?.readTodayForFilters(),
        onRefresh: (id: string): void => {
          if (id !== this.selected || !this.stopConnections) return;
          if (!this.active()) {
            this.select(this.hostId);
          } else {
            this.clearIssues();
            this.retryMissingProviders();
            void this.feed?.refresh();
            void this.limits?.refresh();
          }
        },
        onSelectHost: (id: string): void => this.select(id),
        onScopeChange: (scope: UsageScope): void => this.feed?.setScope(scope),
        onRangeChange: (range: UsageRange): void => this.feed?.setRange(range),
        onFocusChange: (focus: UsageFocus | null): void => this.showFocus(focus),
        onDisplayModeChange: (mode: PlanLimitDisplayMode): void => this.display(mode),
        onOpenCard: this.onOpenCard,
        onOpenPlace: (key: string, host: string, agent: string): void => this.openPlace(key, host, agent),
        onSavePlan: (key: string, change: SubscriptionChange, retry?: UsageLimitsPlace[]) => this.savePlan(key, change, retry),
        onReadPlan: (key: string) => this.readPlan(key),
        onOpenAgent: (link: UsageAgentLink): void => this.openAgent(link),
        onSpendReset: (card: UsageLimitsCard): void => this.present(card.resets?.hostId ?? '', 'reset', card),
        onOpenRecords: (id: string, kind: 'logs' | 'clear'): void => this.present(id, kind),
        exporting: this.exporting, onExport: (file: UsageFile): void => { void this.share(file); },
      });
    }.width('100%').height('100%')
    .bindSheet(this.sheetOpen, this.Sheet, { height: SheetSize.LARGE, dragBar: false, showClose: false,
      onWillDismiss: this.willDismiss(this.target?.id), onDisappear: this.sheetClosed(this.target?.id),
      backgroundColor: this.palette.card });
  }
}
