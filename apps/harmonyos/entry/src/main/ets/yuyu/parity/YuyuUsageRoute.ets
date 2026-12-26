import { i18n } from '@kit.LocalizationKit';
import { initialAccountState } from '@yuyu/kit';
import type { AccountViewState } from '@yuyu/kit';
import type { UsageFile } from '../../components/UsageExport';
import { ACCOUNT_STATE_KEY, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import type { HostWireEvent } from '../../state/LiveSessions';
import { UsageCalendar } from '../../state/UsageCalendar';
import { UsageFeed } from '../../state/UsageFeed';
import { reportedPlans, UsageLimitsFeed } from '../../state/UsageLimitsFeed';
import type { UsageLimitsFeedState } from '../../state/UsageLimitsFeed';
import type { PlanLimitDisplayMode, UsageLimitsCard } from '../../state/UsageLimitsModel';
import type { UsageHost, UsageRange, UsageScope, UsageState } from '../../state/UsageTypes';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { planSummary, usageCalendar } from './YuyuUsageModel';
import type { UsageFocus, UsageInput, UsageRecordActions } from './YuyuUsageModel';
import { YuyuUsagePage } from './YuyuUsagePage';

interface ReadError { code?: string; }
interface ActiveRead { hostId: string; cancel: () => void; }

// AppStore.openUsage() follows the global host selection. These two feeds belong to this route only.
@Component
export struct YuyuUsageRoute {
  @ObjectLink @Watch('syncHosts') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('syncHosts') account: AccountViewState = initialAccountState();
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onLeave: () => void = () => {};
  onRefresh: (hostId: string) => void = () => {};
  onSelectHost: (hostId: string) => void = () => {};
  onRangeChange: (range: UsageRange) => void = () => {};
  onScopeChange: (scope: UsageScope) => void = () => {};
  onFocusChange: (focus: UsageFocus | null) => void = () => {};
  onDisplayModeChange: (mode: PlanLimitDisplayMode) => void = () => {};
  onOpenCard: (card: UsageLimitsCard) => void = () => {};
  onSpendReset: (card: UsageLimitsCard) => void = () => {};
  onOpenRecords: (hostId: string, action: 'logs' | 'clear') => void = () => {};
  onExport: (file: UsageFile) => void = () => {};

  @State private selected: string = '';
  @State private focus: UsageFocus | null = null;
  @State private input: UsageInput | null = null;
  private feed?: UsageFeed;
  private limits?: UsageLimitsFeed;
  private owner: number = -1;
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
    this.start();
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopEvents?.();
    this.stopConnections = undefined;
    this.stopEvents = undefined;
    this.stop();
  }

  private stop(): void {
    this.epoch++;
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
    this.selected = id;
    if (this.owner !== accountSession.sessionGeneration || this.focus) {
      this.focus = null;
      this.start();
    } else {
      this.syncHosts();
    }
  }

  private current(id: string, epoch: number): boolean {
    return epoch === this.epoch && this.owner === accountSession.sessionGeneration &&
      this.connections.get(id) === this.store.hostConnectionGeneration(id) && this.store.hostOnline(id);
  }

  private async read(id: string, method: string, params: Object | null, epoch: number): Promise<Object | null> {
    const generation = this.connections.get(id);
    const valid = (): boolean => this.current(id, epoch) && generation === this.connections.get(id) &&
      (method === 'usage.total' || !this.selected || this.selected === id);
    if (!valid()) throw new Error('Cancelled');
    let request: ActiveRead | undefined;
    try {
      const reply = await this.store.requestHost(id, method, params, (cancel: () => void): void => {
        request = { hostId: id, cancel };
        this.pending.add(request);
      }, valid);
      if (!valid()) throw new Error('Cancelled');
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
      const code = (error as ReadError)?.code;
      const old = code === 'unknown_method' || code === 'method_not_found';
      if (valid() && method === 'agents.list') (old ? this.missing : this.failed).add(id);
      if (valid() && old && method === 'usage.summary') this.unsupported.add(id);
      throw error as Error;
    } finally {
      if (request) this.pending.delete(request);
    }
  }

  private syncHosts(): void {
    if (!this.stopConnections) return;
    if (this.owner !== accountSession.sessionGeneration) {
      this.select(this.hostId);
      return;
    }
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
    this.owner = accountSession.sessionGeneration;
    const epoch = this.epoch;
    const call = (id: string, method: string, params: Object | null): Promise<Object | null> =>
      this.read(id, method, params, epoch);
    this.limits = new UsageLimitsFeed(call, (state: UsageLimitsFeedState): void => {
      if (!this.input || epoch !== this.epoch || this.owner !== accountSession.sessionGeneration) return;
      const failures = this.hosts.filter(h => this.failed.has(h.id)).map(h => h.name);
      this.input = { hosts: this.hosts, usage: this.input.usage, unsupported: this.input.unsupported,
        actions: this.input.actions, limits: state.limits, limitHosts: state.hosts, busy: state.busy,
        failedHosts: Array.from(new Set(state.failedHosts.concat(failures))),
        missingLimits: this.hosts.filter(h => this.missing.has(h.id)).map(h => h.name),
        phase: failures.length && state.phase === 'empty' ? 'failed' : state.phase };
    });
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
      if (!this.input || epoch !== this.epoch || this.owner !== accountSession.sessionGeneration) return;
      const actions: UsageRecordActions[] = [];
      for (const host of state.hosts) {
        if (!host.online || !host.status || host.status.unavailable || host.error) continue;
        actions.push({ hostId: host.id, logs: host.status.logs.length > 0, clear: host.status.recordSince !== null });
      }
      this.input = { hosts: this.hosts, usage: state, actions, unsupported: Array.from(this.unsupported),
        limits: this.input.limits, limitHosts: this.input.limitHosts, busy: this.input.busy,
        failedHosts: this.input.failedHosts, missingLimits: this.input.missingLimits, phase: this.input.phase };
      this.limits?.setUsed(state.used);
    }, (): UsageCalendar => {
      const calendar = new UsageCalendar(i18n.getCalendar(this.language).getFirstDayOfWeek() - 1, i18n.getTimeZone().getID());
      return usageCalendar(calendar, this.focus);
    });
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
    this.onFocusChange(focus);
  }

  build() {
    YuyuUsagePage({
      store: this.store, palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
      topInset: this.topInset, bottomInset: this.bottomInset, isDark: this.isDark, reduceMotion: this.reduceMotion,
      input: this.input, initialHostId: this.selected, focus: this.focus, onLeave: this.onLeave,
      onOpenFilters: (): void => this.feed?.readTodayForFilters(),
      onRefresh: (id: string): void => {
        if (id !== this.selected || !this.stopConnections) return;
        if (this.owner !== accountSession.sessionGeneration) {
          this.select(this.hostId);
        } else {
          this.clearIssues();
          void this.feed?.refresh();
          void this.limits?.refresh();
        }
        this.onRefresh(id);
      },
      onSelectHost: (id: string): void => { this.select(id); this.onSelectHost(id); },
      onScopeChange: (scope: UsageScope): void => { this.feed?.setScope(scope); this.onScopeChange(scope); },
      onRangeChange: (range: UsageRange): void => { this.feed?.setRange(range); this.onRangeChange(range); },
      onFocusChange: (focus: UsageFocus | null): void => this.showFocus(focus),
      onDisplayModeChange: this.onDisplayModeChange, onOpenCard: this.onOpenCard, onSpendReset: this.onSpendReset,
      onOpenRecords: this.onOpenRecords, onExport: this.onExport,
    });
  }
}
