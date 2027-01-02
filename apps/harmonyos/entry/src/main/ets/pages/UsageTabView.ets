import { common } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { usageExport } from '../components/UsageExport';
import type { UsageFileFormat } from '../components/UsageExport';
import { shareUsage } from '../components/UsageShare';
import type { HostSummary } from '@yuyu/kit';
import { HostCallError, isUnsentHostRequest } from '../state/HostSessions';
import type { AppStore } from '../state/AppStore';
import type { UsageHostState, UsagePage, UsageState } from '../state/UsageTypes';
import type {
  PlanLimitDisplayMode, UsageLimitsCard, UsageLimitsFullest, UsageLimitsPool,
} from '../state/UsageLimitsModel';
import {
  formattedPlanPercent, refreshUsageLimits, usageLimitsFullest, usageLimitsLength, usageLimitsSummary, usageLimitsTitle,
} from '../state/UsageLimitsModel';
import { usageLimitsFullestLine, usageLimitsFullestShare } from '../state/UsageLimitsFormat';
import { formatBytes } from '../state/DeviceCache';
import type { UsageCacheHost } from '../state/UsageFeed';
import { usageFilterStrings } from '../theme/UsageFilterStrings';
import { usageLastRead } from '../yuyu/parity/YuyuUsageText';
import { effectiveUsageRange, showUsageReading, usageLogMarks, usageLogStart, usageNeverCounted } from '../state/UsageFeed';
import { DARK_PALETTE } from '../theme/Palette';
import type { UsageLogStatus } from '../state/UsageTypes';
import { showAppToast } from '../components/ToastOverlay';
import { UsageLimitsRings } from '../components/UsageLimitsRings';
import { AgentBubble } from '../components/AgentMark';
import { UsageLimitsAccountPage } from '../components/UsageLimitsAccountPage';
import { UsageLimitsResetSheet } from '../components/UsageLimitsResetSheet';
import type { UsageScope, UsageMetric, UsageRange } from '../state/UsageTypes';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { UsageFormat, usageText } from '../components/UsageFormat';
import { UsageDashboard } from '../components/UsageDashboard';
import { UsageFilters } from '../components/UsageFilters';
import { UsageLimitsSection } from '../components/UsageLimitsSection';
import { subscriptionSummary } from '../state/UsageSubscriptionText';
import type { SubscriptionSummary } from '../state/UsageSubscriptionText';
import { SUBSCRIPTION_DATES } from '../state/UsageSubscriptions';
import type { SubscriptionChange } from '../state/UsageSubscriptions';
import type { UsageLimitsPlace } from '../state/UsageLimitsModel';
import { keepUsageFilterSelection, loadUsageFilterSelection, sameUsageRange } from '../components/UsageFilterState';
import type { UsageFilterSelection, UsageFilterOption } from '../components/UsageFilterState';
import { usageKind, usageValue } from '../components/UsageStats';
import { minTouchRegion } from '../theme/TouchRegion';

@Component
export struct UsageTabView {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop originHost: string = '';
  @Prop originAgent: string = '';
  @Prop openedFromUsage: boolean = false;
  @Prop originProviderCardId: string = '';
  onBack: () => void = () => {};
  onShowUsage: (hostId: string) => void = () => {};
  @State private finding: boolean = false;
  @State private lookupFailed: boolean = false;
  @Prop bottomSpace: number = 96;
  @Prop @Watch('refresh') refreshRequest: number = 0;
  @State selection: UsageFilterSelection = loadUsageFilterSelection();
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};
  onBusy: (busy: boolean) => void = () => {};
  onOpenAgent: (hostId: string, agentId: string) => void = () => {};
  private scroller: Scroller = new Scroller();
  @State private accountKey: string = '';
  @State private resetKey: string = '';
  @State private accountOpen: boolean = false;
  @State private resetOpen: boolean = false;
  @State private resetBusy: boolean = false;
  @State private accountRefreshFailed: boolean = false;
  @State private accountBusy: boolean = false;
  @State private exporting: boolean = false;
  @State private recordsOpen: boolean = false;
  @State private recordsBusy: boolean = false;
  @State private confirmClearHostId: string = '';
  @State private confirmReimportHostId: string = '';
  @State private confirmReimportAgentId: string = '';
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    if (this.fromAgent()) {
      this.store.openUsage(this.originHost);
      void this.findAccount();
    } else {
      this.store.openUsage();
    }
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.store.closeUsage();
    this.onBusy(false);
  }

  private fromAgent(): boolean {
    return SUBSCRIPTION_DATES && this.originHost.length > 0 && this.originAgent.length > 0;
  }

  private fromOriginalPlace(card: UsageLimitsCard): boolean {
    if (card.provider !== (this.originProviderCardId.length > 0)) return false;
    if (card.provider && card.id !== this.originProviderCardId) return false;
    return card.places.some(place =>
      place.hostId === this.originHost && place.agentId === this.originAgent);
  }

  private async findAccount(): Promise<void> {
    if (this.finding) return;
    this.finding = true;
    this.lookupFailed = false;
    try {
      await this.store.waitForUsageAgents(this.originHost);
      if (!this.mounted) return;
      const found = this.store.usageLimits.cards.find(card => this.fromOriginalPlace(card));
      this.accountKey = found?.key ?? '';
      this.accountOpen = true;
    } catch {
      if (this.mounted) this.lookupFailed = true;
    } finally {
      if (this.mounted) this.finding = false;
    }
  }

  private closeAccount(): void {
    this.accountOpen = false;
    if (this.fromAgent()) this.onBack();
  }

  private async refresh(): Promise<void> {
    if (!(this.store.usage?.hosts.some((h: UsageHostState): boolean => h.online) ?? false)) return;
    this.onBusy(true);
    try {
      await Promise.all([this.store.refreshUsage(), this.store.refreshUsageLimits()]);
    } finally {
      if (this.mounted) this.onBusy(false);
    }
  }

  private select(next: UsageFilterSelection): void {
    const previous = this.selection;
    this.selection = next;
    keepUsageFilterSelection(next);
    if (!sameUsageRange(previous.range, next.range)) this.store.setUsageRange(next.range);
    if (previous.scope !== next.scope) this.store.setUsageScope(next.scope);
  }

  private selectHost(id: string): void {
    this.store.selectedHostId = id || null;
    this.store.updateUsageHosts();
  }

  private change(range: UsageRange, scope: UsageScope, metric: UsageMetric, agentId: string): void {
    this.select({ range, scope, metric, agentId });
  }

  private card(key: string): UsageLimitsCard | null {
    return this.store.usageLimits.cards.find((card: UsageLimitsCard): boolean =>
      card.key === key && (!this.fromAgent() || this.fromOriginalPlace(card))) ?? null;
  }

  private loginPlace(): UsageLimitsPlace | null {
    const card = this.card(this.accountKey);
    if (!card?.loginRequired || card.subscription?.stoppedAt !== undefined) return null;
    return card.places.find(place => {
      if (!place.connected || place.agentId.split('~')[0] !== 'codex') return false;
      const agent = this.store.hostRichAgentsByHost[place.hostId]?.find(item => item.id === place.agentId);
      return this.store.offersCodexDeviceSignInFor(place.hostId, agent);
    }) ?? null;
  }

  private cardTitle(key: string): string {
    const card = this.card(key);
    return card ? usageLimitsTitle(card, this.store.usageLimits.cards) : this.t('Plan limits', '套餐限额');
  }

  private cardToday(): number | null {
    const card = this.card(this.accountKey);
    let total: number | null = null;
    for (const place of card?.places ?? []) {
      const host = this.store.usage?.today[place.hostId];
      if (place.connected && host) total = (total ?? 0) + (host.byAgent[place.agentId] ?? 0);
    }
    return total;
  }

  private async refreshAccount(): Promise<void> {
    const card = this.card(this.accountKey);
    if (!card || this.accountBusy) return;
    this.accountBusy = true;
    const ok = await refreshUsageLimits(card, (hostId: string, id: string) => this.store.refreshUsageLimit(hostId, id));
    if (this.accountKey === card.key) this.accountRefreshFailed = !ok;
    this.accountBusy = false;
  }

  private showReset(card: UsageLimitsCard): void {
    this.resetKey = card.key;
    this.resetOpen = true;
  }

  private t(en: string, zh: string): string { return usageText(this.strings.language, en, zh); }
  private font(base: number): number { return scaledFont(base, this.store.textSizeIndex); }

  private title(state: UsageState): string {
    if (!state.hosts.some((host: UsageHostState): boolean => host.online)) {
      return this.t('No computer is online', '没有电脑在线');
    }
    let tokens = 0;
    let hasTotal = false;
    for (const host of state.hosts) {
      if (!host.online) continue;
      const read = state.today[host.id];
      if (read !== undefined) { tokens += read.total; hasTotal = true; }
    }
    if (!hasTotal) {
      if (state.loading) return this.t("Reading today's usage…", '正在读取今天的用量…');
      return this.t("Today's usage is unavailable", '暂时无法读取今天的用量');
    }
    if (tokens === 0) return this.t('Nothing used today', '今天尚无用量');
    const value = UsageFormat.count(tokens, this.strings.language);
    return this.t(value + ' tokens today', '今天 ' + value + ' token');
  }

  private name(id: string): string {
    for (const host of this.store.usageLimitHosts) {
      const match = host.agents.find(agent => agent.id === id);
      if (match) return match.name;
    }
    return id;
  }

  private hostOptions(state: UsageState): UsageFilterOption[] {
    return this.store.hosts.map((host: HostSummary): UsageFilterOption => {
      const online = host.signal ? host.signal === 'connected' : host.connection !== 'offline';
      const value = state.today[host.id];
      return { id: host.id, name: host.name, online, value: online && value !== undefined ?
        UsageFormat.count(value.total, this.strings.language) : '—' };
    });
  }

  private agentOptions(page: UsagePage | null): UsageFilterOption[] {
    if (!page) return [];
    const totals = new Map<string, number>();
    for (const row of page.summary.days) {
      const at = page.starts[row.day];
      if (at >= page.range.from && at < page.range.to) {
        totals.set(row.agentId, (totals.get(row.agentId) ?? 0) +
          (usageValue(row.parts, this.selection.metric, this.selection.scope) ?? 0));
      }
    }
    return page.summary.agents.map((id: string): UsageFilterOption => {
      const value = totals.get(id) ?? 0;
      return { id, name: this.name(id), value: value > 0 ?
        UsageFormat.value(value, usageKind(this.selection.metric, this.selection.scope), this.strings.language) : '—' };
    });
  }

  private readTime(at: number): string {
    const date = new Date(at);
    const clock = date.getHours().toString().padStart(2, '0') + ':' + date.getMinutes().toString().padStart(2, '0');
    return date.toDateString() === new Date().toDateString() ? clock : UsageFormat.day(at, this.strings.language) + ' ' + clock;
  }

  private hostNotice(host: UsageCacheHost): string {
    if (host.online && (host.error || host.cached)) return host.name + (host.readAt === null ?
      this.t(' · usage unavailable', ' · 暂时无法读取用量') :
      ' · ' + usageLastRead(host.readAt, Date.now(), this.strings.language, i18n.System.is24HourClock(), false));
    if (host.online) return host.name + this.t(' has not answered yet', ' 尚未回应');
    if (host.cacheMiss) {
      const words = usageFilterStrings(this.strings.language);
      const label = typeof host.cacheMiss === 'string' ?
        (host.cacheMiss === 'kettu' ? words.onlyKettu : words.thisComputer) :
        UsageFormat.range(host.cacheMiss, this.strings.language);
      return host.name + ' · ' + words.offline + ' · ' + label + ' · ' + this.t('Not read yet', '尚未读取');
    }
    if (host.readAt === null) return host.name + this.t(' is offline · its usage shows once it is back', ' 已离线，重新连接后可查看用量');
    const coverage = host.cachedRange ? ' · ' + UsageFormat.range(host.cachedRange, this.strings.language) : '';
    return host.name + ' · ' +
      usageLastRead(host.readAt, Date.now(), this.strings.language, i18n.System.is24HourClock(), true) + coverage;
  }

  private allHostsValue(state: UsageState): string {
    let sum = 0;
    let count = 0;
    for (const host of this.store.hosts) {
      const online = host.signal ? host.signal === 'connected' : host.connection !== 'offline';
      const read = state.today[host.id];
      if (online && read !== undefined) {
        sum += read.total;
        count += 1;
      }
    }
    return count > 0 ? UsageFormat.count(sum, this.strings.language) : '—';
  }

  private allAgentsValue(page: UsagePage | null): string {
    if (!page) return '—';
    let value = 0;
    for (const row of page.summary.days) {
      const at = page.starts[row.day];
      if (at >= page.range.from && at < page.range.to) value += usageValue(row.parts, this.selection.metric, page.scope) ?? 0;
    }
    return value > 0 ? UsageFormat.value(value, usageKind(this.selection.metric, page.scope), this.strings.language) : '—';
  }

  private usedDays(page: UsagePage | null): number[] {
    if (!page) return [];
    return Array.from(new Set(page.summary.days.filter(row => row.parts.input + row.parts.output + row.parts.reasoning +
      row.parts.cacheRead + row.parts.cacheWrite > 0).map(row => page.starts[row.day])));
  }

  private syncLabel(state: UsageState): string {
    if (state.syncing) return this.t('Syncing…', '正在同步…');
    if (state.syncError) return this.t("Couldn't sync", '同步失败');
    const latest = (state.status?.logs ?? []).reduce((at: number, log) => Math.max(at, log.syncedAt ?? 0), 0);
    return latest ? '⟳ ' + this.t('Synced ', '同步于 ') + this.readTime(latest) : '';
  }

  private rangeLabel(page: UsagePage): string {
    const range = effectiveUsageRange(this.selection.range, page);
    if (range.kind === 'custom') {
      const yesterday = page.calendar.add(-1, page.calendar.day(Date.now()));
      if (page.calendar.isOneDay(page.range) && page.range.from === yesterday) {
        return this.t('Yesterday', '昨天');
      }
      return UsageFormat.range(page.range, this.strings.language);
    }
    if (range.kind === 'all') return this.t('All time', '所有时间');
    if (range.days === 1) return this.t('Today', '今天');
    if (range.days === 365) return this.t('A year', '一年');
    return this.t('Last ' + range.days + ' days', '最近 ' + range.days + ' 天');
  }

  private agentNames(): Record<string, string> {
    const names: Record<string, string> = {};
    for (const host of this.store.usageLimitHosts) {
      for (const agent of host.agents) {
        if (!names[agent.id]) names[agent.id] = agent.name;
      }
    }
    return names;
  }

  @Builder
  private Filters() {
    UsageFilters({
      palette: this.palette, language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
      isDark: this.palette.app === '#141416', range: effectiveUsageRange(this.selection.range, this.store.usage!.page),
      scope: this.selection.scope,
      metric: this.selection.metric, agentId: this.selection.agentId, hostId: this.store.selectedHostId ?? '',
      hosts: this.hostOptions(this.store.usage!), agents: this.agentOptions(this.store.usage!.page),
      allHostsValue: this.allHostsValue(this.store.usage!), allAgentsValue: this.allAgentsValue(this.store.usage!.page),
      fromComputer: this.store.usage!.status?.fromComputer === true ||
        this.store.usage!.hosts.some((host: UsageCacheHost): boolean => typeof host.cacheMiss === 'string'),
      firstUsage: this.store.usage!.page?.summary.first ?? null,
      usedDays: this.usedDays(this.store.usage!.page), firstWeekday: this.store.usage!.page?.calendar.firstWeekday ?? 0,
      syncLabel: this.syncLabel(this.store.usage!), syncFailed: !!this.store.usage!.syncError,
      onRangeChange: (range: UsageRange) => this.change(range, this.selection.scope, this.selection.metric, this.selection.agentId),
      onMetricChange: (metric: UsageMetric) => this.change(this.selection.range, this.selection.scope, metric, this.selection.agentId),
      onScopeChange: (scope: UsageScope) => this.change(this.selection.range, scope, this.selection.metric, this.selection.agentId),
      onAgentChange: (id: string) => this.change(this.selection.range, this.selection.scope, this.selection.metric, id),
      onHostChange: (id: string) => this.selectHost(id),
      onReset: () => { this.selectHost(''); this.change(this.selection.range, 'computer', 'tokens', ''); },
      onOpenFilters: () => this.store.readUsageTodayForFilters(),
    }).margin({ top: 22, bottom: 12 });
  }

  private async exportUsage(format: UsageFileFormat): Promise<void> {
    const page = this.store.usage?.page;
    if (!page || page.provisional || page.scope !== this.selection.scope || this.exporting) return;
    this.exporting = true;
    try {
      const names = new Map<string, string>();
      for (const host of this.store.usageLimitHosts) {
        if (!page.hostIds?.includes(host.id)) continue;
        for (const agent of host.agents) if (!names.has(agent.id)) names.set(agent.id, agent.name);
      }
      const file = usageExport(page, this.selection.metric, this.selection.agentId || null, names, format);
      if (!file) {
        showAppToast(this.t('No usage to export for these filters.', '当前筛选范围内没有可导出的用量。'));
        return;
      }
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      if (!await shareUsage(context, file) && this.mounted) {
        showAppToast(this.t('File not shared. Try again.', '文件未分享，可重试。'));
      }
    } catch {
      if (this.mounted) showAppToast(this.t('Could not export usage. Try again.', '无法导出用量，请重试。'));
    } finally {
      this.exporting = false;
    }
  }

  @Builder
  private Exports() {
    Column({ space: 8 }) {
      if (this.store.usage?.page?.cached) {
        Text(this.t('Cached usage · ', '缓存用量 · ') +
          UsageFormat.range(this.store.usage.page.range, this.strings.language) +
          (this.store.usage.page.dailyOnly ? this.t(' · daily and agent totals only', ' · 仅含逐日和智能体汇总') : ''))
          .fontSize(this.font(12.5)).fontColor(this.palette.ink3).width('100%')
      }
      Row({ space: 8 }) {
        Text(this.t('Export details CSV', '导出明细 CSV'))
          .fontSize(this.font(13)).fontColor(this.palette.ink).textAlign(TextAlign.Center)
          .layoutWeight(1).padding(12).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick(() => { void this.exportUsage('csv'); })
        Text(this.t('Export full JSON', '导出完整 JSON'))
          .fontSize(this.font(13)).fontColor(this.palette.ink).textAlign(TextAlign.Center)
          .layoutWeight(1).padding(12).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick(() => { void this.exportUsage('json'); })
      }.width('100%').enabled(!this.exporting).opacity(this.exporting ? 0.5 : 1)
    }.width('100%').margin({ top: 14 })
  }

  @Builder
  private Dashboard() {
    UsageDashboard({ loading: this.store.usage!.loading, page: this.store.usage!.page!, metric: this.selection.metric, agentId: this.selection.agentId || null,
      agentNames: this.agentNames(), agentOrder: Object.keys(this.agentNames()), palette: this.palette,
      language: this.strings.language, textSizeIndex: this.store.textSizeIndex, rangeLabel: this.rangeLabel(this.store.usage!.page!) });
  }

  @Builder
  private Limits() {
    UsageLimitsSection({ external: this.store.usageLimits.external ?? [],
      cards: this.store.usageLimits.cards, unreported: this.store.usageLimits.unreported,
      subscriptionDates: SUBSCRIPTION_DATES, phase: this.store.usageLimitsPhase, busy: this.store.usageLimitsBusy,
      failedHosts: this.store.usageLimitsFailedHosts, onRetry: () => { void this.store.refreshUsageLimits(); },
      palette: this.palette, language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
      isDark: this.palette.app === '#141416', now: Date.now(),
      displayMode: this.store.planLimitDisplayMode,
      onDisplayModeChange: (mode: PlanLimitDisplayMode): void => this.store.setPlanLimitDisplayMode(mode),
      onOpenCard: (card: UsageLimitsCard) => {
        this.accountKey = card.key; this.accountRefreshFailed = false; this.accountOpen = true;
      },
      onSpendReset: (card: UsageLimitsCard) => this.showReset(card),
    }).margin({ top: 22 })
      .bindSheet($$this.accountOpen, this.Account, { height: SheetSize.LARGE, dragBar: false,
        showClose: false, backgroundColor: this.palette.desk });
  }

  @Builder
  private Account() {
    UsageLimitsAccountPage({ card: this.card(this.accountKey), title: this.cardTitle(this.accountKey), palette: this.palette,
      language: this.strings.language, textSizeIndex: this.store.textSizeIndex, isDark: this.palette.app === '#141416',
      displayMode: this.store.planLimitDisplayMode,
      hostsCount: this.store.hosts.length, subscriptionDates: SUBSCRIPTION_DATES,
      loginPlace: SUBSCRIPTION_DATES ? this.loginPlace() : null,
      onSaveSubscription: (key: string, change: SubscriptionChange, retry?: UsageLimitsPlace[]) =>
        this.store.saveUsageSubscription(key, change, retry),
      onDisplayModeChange: (mode: PlanLimitDisplayMode): void => this.store.setPlanLimitDisplayMode(mode),
      now: Date.now(), today: this.cardToday(), refreshing: this.accountBusy, refreshFailed: this.accountRefreshFailed,
      onBack: () => this.closeAccount(), onRefresh: () => { void this.refreshAccount(); },
      onOpenUsage: (host: string, agent: string) => {
        if (this.openedFromUsage) {
          this.onShowUsage(this.originHost);
          return;
        }
        if (!this.fromAgent()) this.selectHost(host);
        this.change(this.selection.range, this.selection.scope, this.selection.metric, this.fromAgent() ? this.originAgent : agent);
        this.accountOpen = false;
        if (this.fromAgent()) this.onShowUsage(this.originHost);
      },
      onOpenAgent: (host: string, agent: string) => {
        if (!this.openedFromUsage && this.fromAgent() && host === this.originHost && agent === this.originAgent) {
          this.closeAccount();
          return;
        }
        this.accountOpen = false;
        this.onOpenAgent(host, agent);
      },
      onSpendReset: (card: UsageLimitsCard) => this.showReset(card)
    }).bindSheet(this.resetOpen && this.accountOpen, this.Reset, { height: SheetSize.MEDIUM, dragBar: false, showClose: false,
      onWillDismiss: (action: DismissSheetAction) => { if (!this.resetBusy) action.dismiss(); },
        onDisappear: () => { this.resetOpen = false; }, backgroundColor: this.palette.card });
  }

  private async runReimport(hostId: string, agentId: string): Promise<void> {
    if (this.recordsBusy) return;
    this.recordsBusy = true;
    try {
      await this.store.reimportUsage(hostId, agentId);
      showAppToast(this.t('Re-importing agent logs…', '正在重新导入智能体日志…'), '', undefined, 'refresh');
    } catch {
      showAppToast(this.t("Couldn't re-import logs.", '无法重新导入日志。'));
    } finally {
      this.recordsBusy = false;
      this.confirmReimportHostId = '';
      this.confirmReimportAgentId = '';
    }
  }

  private async runClearRecord(hostId: string): Promise<void> {
    if (this.recordsBusy) return;
    this.recordsBusy = true;
    try {
      await this.store.clearUsageRecord(hostId);
      showAppToast(this.t("Cleared Yuyu Code's usage record.", '已清除鱼鱼 Code 的用量记录。'), '', undefined, 'check');
    } catch (error) {
      showAppToast(error instanceof HostCallError || isUnsentHostRequest(error as Error)
        ? this.t("Couldn't clear usage record.", '无法清除用量记录。')
        : this.t("Couldn't confirm whether the usage record was cleared.", '无法确认用量记录是否已清除。'));
    } finally {
      this.recordsBusy = false;
      this.confirmClearHostId = '';
    }
  }

  @Builder
  private UsageRecordsSheet() {
    Column({ space: 0 }) {
      Row() {
        Text(this.t('Usage records & logs', '用量记录与日志'))
          .fontSize(this.font(18))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Normal }) {
          YuyuIcon({ icon: 'close', iconSize: 18, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(40)
        .height(40)
        .borderRadius(12)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.nsClose)
        .onClick((): void => { this.recordsOpen = false; });
      }
      .width('100%')
      .padding({ left: 20, right: 14, top: 14, bottom: 10 });

      Scroll() {
        Column({ space: 16 }) {
          ForEach(this.store.usage?.hosts.filter((h: UsageHostState): boolean => h.online) ?? [], (host: UsageHostState) => {
            Column({ space: 8 }) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'computer', iconSize: 15, tint: this.palette.ink2 });
                Text(host.name)
                  .fontSize(this.font(14))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 4, right: 4 });

              if ((host.status?.logs ?? []).length > 0) {
                Column({ space: 0 }) {
                  ForEach(host.status?.logs ?? [], (log: UsageLogStatus, index: number) => {
                    if (index > 0) {
                      Divider().strokeWidth(0.5).color(this.palette.line).margin({ left: 14 });
                    }
                    Row({ space: 10 }) {
                      Column({ space: 2 }) {
                        Text(this.name(log.agentId))
                          .fontSize(this.font(15))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        Text(log.error !== null ? log.error :
                          log.found === false ? this.t('No logs found', '未找到日志') :
                          log.found === null ? this.t('Not read yet', '尚未读取') :
                          this.t(`${log.rows} requests`, `${log.rows} 次请求`))
                          .fontSize(this.font(12.5))
                          .fontColor(log.error !== null ? this.palette.danger : this.palette.ink3);
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);

                      if (log.found === true) {
                        Button(this.t('Re-import…', '重新导入…'), { type: ButtonType.Normal })
                          .fontSize(this.font(13))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.control)
                          .backgroundColor(this.palette.subtle)
                          .borderRadius(10)
                          .constraintSize({ minHeight: 36 })
                          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                          .responseRegion(minTouchRegion(36))
                          .enabled(!this.recordsBusy && host.status?.scanning === null)
                          .onClick((): void => {
                            this.confirmReimportHostId = host.id;
                            this.confirmReimportAgentId = log.agentId;
                          });
                      }
                    }
                    .width('100%')
                    .padding({ left: 14, right: 14, top: 11, bottom: 11 })
                    .alignItems(VerticalAlign.Center);
                  }, (log: UsageLogStatus): string => `${host.id}:${log.agentId}:${log.rows}:${log.syncedAt ?? 0}`);
                }
                .width('100%')
                .backgroundColor(this.palette.card)
                .borderRadius(16)
                .border({ width: 0.5, color: this.palette.lineSubtle });
              }

              if (this.confirmReimportHostId === host.id && this.confirmReimportAgentId.length > 0) {
                Column({ space: 8 }) {
                  Text(this.t(
                    `Re-import ${this.name(this.confirmReimportAgentId)}'s logs? Yuyu Code forgets what it imported and reads its logs again.`,
                    `重新导入 ${this.name(this.confirmReimportAgentId)} 的日志？鱼鱼 Code 将清除已导入数据并重新读取日志。`,
                  ))
                    .fontSize(this.font(13))
                    .fontColor(this.palette.ink2);
                  Row({ space: 8 }) {
                    Button(this.t('Cancel', '取消'), { type: ButtonType.Normal })
                      .fontSize(this.font(13.5)).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                      .borderRadius(10).constraintSize({ minHeight: 40 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(40)).layoutWeight(1)
                      .onClick((): void => { this.confirmReimportHostId = ''; this.confirmReimportAgentId = ''; });
                    Button(this.t('Re-import', '重新导入'), { type: ButtonType.Normal })
                      .fontSize(this.font(13.5)).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                      .borderRadius(10).constraintSize({ minHeight: 40 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(40)).layoutWeight(1)
                      .enabled(!this.recordsBusy)
                      .onClick((): void => { void this.runReimport(host.id, this.confirmReimportAgentId); });
                  }.width('100%');
                }
                .width('100%').padding(12).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line });
              }

              if (this.confirmClearHostId === host.id) {
                Column({ space: 8 }) {
                  Text(this.t(
                    `Clear Yuyu Code's usage record on ${host.name}? Agents' own logs stay.`,
                    `清除 ${host.name} 上鱼鱼 Code 的用量记录？智能体自身日志不受影响。`,
                  ))
                    .fontSize(this.font(13))
                    .fontColor(this.palette.danger);
                  Row({ space: 8 }) {
                    Button(this.t('Cancel', '取消'), { type: ButtonType.Normal })
                      .fontSize(this.font(13.5)).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                      .borderRadius(10).constraintSize({ minHeight: 40 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(40)).layoutWeight(1)
                      .onClick((): void => { this.confirmClearHostId = ''; });
                    Button(this.t('Clear record', '清除记录'), { type: ButtonType.Normal })
                      .fontSize(this.font(13.5)).fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                      .borderRadius(10).constraintSize({ minHeight: 40 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(40)).layoutWeight(1)
                      .enabled(!this.recordsBusy)
                      .onClick((): void => { void this.runClearRecord(host.id); });
                  }.width('100%');
                }
                .width('100%').padding(12).borderRadius(14).backgroundColor(this.palette.dangerTint)
                .border({ width: 0.5, color: this.palette.danger });
              } else {
                Button(this.t("Clear Yuyu Code's record…", '清除鱼鱼 Code 用量记录…'), { type: ButtonType.Normal })
                  .fontSize(this.font(14))
                  .fontColor(this.palette.dangerStrong)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.lineSubtle })
                  .borderRadius(14)
                  .width('100%')
                  .height(44)
                  .enabled(!this.recordsBusy && host.status?.recordSince !== null)
                  .onClick((): void => { this.confirmClearHostId = host.id; });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }, (host: UsageHostState): string => `${host.id}:${host.status?.recordSince ?? 0}`);
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 28 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private Reset() {
    if (this.card(this.resetKey)) {
      UsageLimitsResetSheet({ card: this.card(this.resetKey)!, title: this.cardTitle(this.resetKey),
        connected: this.card(this.resetKey)?.resets?.connected === true,
        palette: this.palette, language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
        spendReset: (host: string, agent: string, credit: string, request: string) =>
          this.store.spendUsageReset(host, agent, credit, request),
        refreshAfterReset: async (card: UsageLimitsCard): Promise<void> => {
          await refreshUsageLimits(card, (host: string, agent: string) => this.store.refreshUsageLimit(host, agent));
        },
        onBusyChange: (busy: boolean) => { this.resetBusy = busy; },
        onCancel: () => { this.resetOpen = false; },
        onSpent: () => {
          this.resetOpen = false;
          this.getUIContext().getPromptAction().showToast({ message: this.t('Reset applied.', '已应用额度重置。') });
        },
      });
    } else {
      Column({ space: 12 }) {
        this.Empty(this.t('Reset unavailable', '重置已不可用'), this.t('This account no longer reports a reset credit.', '此账号目前没有可用的重置次数。'));
        Button(this.t('Close', '关闭'))
          .height(40)
          .padding({ left: 24, right: 24 })
          .borderRadius(12)
          .fontSize(this.font(14))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .onClick(() => { this.resetOpen = false; });
      }.width('100%').padding({ bottom: 20 });
    }
  }

  @Builder
  private Empty(title: string, detail: string) {
    Column({ space: 8 }) {
      YuyuIcon({ icon: 'usage', iconSize: 30, tint: this.palette.ink3 });
      Text(title).fontSize(this.font(18)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
      Text(detail).fontSize(this.font(14)).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
    }.width('100%').padding({ left: 24, right: 24, top: 36, bottom: 24 })
  }

  @Builder
  private Notices() {
    ForEach(this.store.usage!.hosts.filter((host: UsageHostState) => !host.online || host.cached === true || (host.readAt === null && host.error === null) ||
      this.store.usage!.late.includes(host.id) || (host.error !== null && this.store.usage!.error === null)), (host: UsageHostState) => {
      Row({ space: 6 }) {
        YuyuIcon({ icon: 'computer', iconSize: 14, tint: this.palette.ink3 }).margin({ top: 3 });
        Text(this.hostNotice(host)).fontSize(this.font(13)).fontColor(this.palette.ink3).layoutWeight(1);
      }.width('100%').alignItems(VerticalAlign.Top).padding({ left: 4, right: 4, top: 8 })
    }, (host: UsageHostState) => host.id + '/' + this.hostNotice(host))
    if (this.store.usage!.status?.unavailable || this.store.usage!.error !== null) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.dangerStrong });
        Text(this.store.usage!.status?.unavailable ? this.t('Restart Yuyu Code on the computer to reopen its usage database.',
          '无法读取用量数据库。请在电脑上重启鱼鱼 Code。') : this.store.usage!.page ?
          this.t('Showing the last usage figures read.', '读取用量失败，当前显示上次读取的数据。') :
          this.t('Usage could not be read.', '无法读取用量。')).fontSize(this.font(13)).fontColor(this.palette.ink2).layoutWeight(1);
        Button(this.t('Try again', '重试')).fontSize(this.font(13)).fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle).onClick(() => { void this.refresh(); });
      }.padding(12).width('100%').backgroundColor(this.palette.card).borderRadius(16).margin({ top: 10 })
    }
    if (showUsageReading(this.store.usage!, this.selection.agentId)) {
      this.Reading();
    }
  }

  private readSince(): string {
    const first = usageLogStart(this.store.usage?.status ?? null);
    if (first === null) return '';
    const day = UsageFormat.day(first, this.strings.language);
    return this.t(`Since ${day}. Usage appears when the logs are read.`, `从 ${day} 起，读完自动补上`);
  }

  @Builder
  private Reading() {
    Column({ space: 10 }) {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center }) {
        Row({ space: 9 }) {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: this.font(14), reduceMotion: this.store.reduceMotion });
          Text(this.t('Reading the agents’ logs', '正在读取智能体的日志'))
            .fontSize(this.font(15)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).flexShrink(1);
        }.padding({ right: 6 })
        Text(formatBytes(this.store.usage?.status?.scanning?.doneBytes ?? 0) + ' / ' +
          formatBytes(this.store.usage?.status?.scanning?.bytes ?? 0))
          .fontSize(this.font(13.5)).fontColor(this.palette.ink3);
      }.width('100%')
      if (usageNeverCounted(this.store.usage!.page, this.selection.agentId) && this.readSince().length > 0) {
        Row({ space: 5 }) {
          ForEach(usageLogMarks(this.store.usage?.status ?? null), (id: string) => {
            AgentBubble({ agentId: id, agentName: id, isDark: this.palette.app === DARK_PALETTE.app,
              bubbleColor: '#00000000', bubbleSize: 20 }).accessibilityLevel('no');
          }, (id: string): string => id)
          Text(this.readSince()).fontSize(this.font(12.5)).fontColor(this.palette.ink3).flexShrink(1);
        }
      }
    }.alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 13, bottom: 13 })
      .width('100%').backgroundColor(this.palette.subtle).borderRadius(20).margin({ top: 12 }).accessibilityGroup(true)
  }

  private attention(): SubscriptionSummary {
    return subscriptionSummary(this.store.usageLimits.cards, Date.now(), this.strings.language);
  }

  @Builder
  private Headline() {
    if (SUBSCRIPTION_DATES && this.store.usageLimits.cards.length > 0 && this.attention().title) {
      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
        Text(this.attention().title).fontSize(this.font(14.5)).fontWeight(FontWeight.Bold)
          .fontColor(this.attention().stopped ? this.palette.danger : this.palette.att).margin({ right: 6 });
        Text(this.attention().detail).fontSize(this.font(14.5)).fontColor(this.palette.ink3);
      }.width('100%').padding({ left: 4, right: 4, top: 5 }).accessibilityGroup(true);
    } else if (usageLimitsFullest(this.store.usageLimits.cards, Date.now())) {
      UsagePlanHeadline({
        fullest: usageLimitsFullest(this.store.usageLimits.cards, Date.now())!,
        palette: this.palette,
        language: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        displayMode: this.store.planLimitDisplayMode,
      });
    }
  }

  @Builder
  private Content() {
    if (this.store.usage!.hosts.length === 0) {
      this.Empty(this.t('No computer yet', '尚未添加电脑'), this.t('Usage shows here once a computer is added.', '添加电脑后，即可在这里查看用量。'));
    } else {
      Text(this.title(this.store.usage!)).fontSize(this.font(26)).fontWeight(FontWeight.Bold).fontColor(this.palette.ink)
        .width('100%').padding({ left: 4, right: 4, top: 8 });
      this.Headline();
      this.Notices();
      this.Limits();
      this.Filters();
      if (this.store.usage!.page || this.store.usage!.hosts.some((host: UsageCacheHost) => host.online || host.cacheMiss !== undefined)) {
        if (this.store.usage!.page?.provisional && this.selection.agentId) {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20, reduceMotion: this.store.reduceMotion });
        } else if (this.store.usage!.page) {
          if (usageNeverCounted(this.store.usage!.page, this.selection.agentId) &&
            showUsageReading(this.store.usage!, this.selection.agentId)) {
            Row({ space: 8 }) {
              ForEach([0, 1], () => {
                Column({ space: 10 }) {
                  Row().width(58).height(12).borderRadius(6).backgroundColor(this.palette.subtle);
                  Row().width('70%').height(24).borderRadius(6).backgroundColor(this.palette.subtle);
                  Row().width('100%').height(32).borderRadius(6).backgroundColor(this.palette.subtle);
                }.alignItems(HorizontalAlign.Start).padding(14).layoutWeight(1).backgroundColor(this.palette.card).borderRadius(18).border({ width: 1, color: this.palette.lineSubtle })
              })
            }.width('100%').margin({ top: 12 }).accessibilityLevel('no')
          } else if (this.store.usage!.page!.summary.days.length === 0 && this.store.usage!.page!.summary.first === null) {
            this.Empty(this.t('No usage yet', '暂无用量'), this.store.usage!.status?.fromComputer ?
              this.t('Usage appears here as the agents run.', '智能体运行后，用量将显示在这里。') :
              this.t('To include terminal sessions, turn on Usage on this computer in Yuyu Code settings.',
                '要纳入终端会话的用量，请在电脑的鱼鱼 Code 设置中打开本机用量。'));
          } else {
            this.Dashboard();
            if (!this.store.usage!.page!.provisional) {
              this.Exports();
            }
          }
          if (this.selection.metric === 'cost' && this.store.usage!.page!.summary.pricesAsOf) {
            Text(this.t('Costs are estimates at API prices of ', '费用按以下日期的 API 价格估算：') + (this.store.usage!.page?.summary.pricesAsOf ?? '') +
              this.t('. Subscription charges may differ.', '。订阅的实际费用可能不同。'))
              .fontSize(this.font(12.5)).fontColor(this.palette.ink3).padding({ top: 12, left: 4, right: 4 });
          }
          if (this.store.usage!.hosts.some((h: UsageHostState): boolean => h.online)) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'refresh', iconSize: 14, tint: this.palette.ink3 });
              Text(this.t('Manage imported logs & usage records…', '管理已导入日志与用量记录…'))
                .fontSize(this.font(13))
                .fontColor(this.palette.ink3);
            }
            .padding({ top: 14, bottom: 4, left: 4, right: 4 })
            .onClick((): void => { this.recordsOpen = true; })
            .bindSheet($$this.recordsOpen, this.UsageRecordsSheet, {
              height: SheetSize.LARGE, dragBar: false, showClose: false, backgroundColor: this.palette.desk,
            });
          }
        } else if (this.store.usage!.loading) {
          Column() {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20, reduceMotion: this.store.reduceMotion });
          }.margin({ top: 40 }).alignSelf(ItemAlign.Center);
        }
      }
    }
  }

  @Builder
  private LinkedAccount() {
    if (this.finding || this.lookupFailed) {
      Column({ space: 16 }) {
        Button(this.t('Back', '返回')).fontColor(this.palette.control).backgroundColor(this.palette.card)
          .constraintSize({ minHeight: 44 }).onClick((): void => this.onBack());
        if (this.lookupFailed) {
          Text(this.t('Couldn’t read plan limits from this computer.', '无法从这台电脑读取套餐限额。'))
            .fontColor(this.palette.ink).fontSize(this.font(15));
          Button(this.t('Try again', '重试')).fontColor(this.palette.control).backgroundColor(this.palette.card)
            .constraintSize({ minHeight: 44 }).onClick((): void => { void this.findAccount(); });
        } else {
          Text(this.t('Reading…', '正在读取…')).fontColor(this.palette.ink).fontSize(this.font(15));
        }
      }.width('100%').height('100%').padding(16).backgroundColor(this.palette.app);
    } else {
      this.Account();
    }
  }

  build() {
    if (this.fromAgent()) {
      this.LinkedAccount();
    } else {
      this.DashboardScroll();
    }
  }

  @Builder
  private DashboardScroll() {
    Scroll(this.scroller) {
      Column() {
        if (this.store.usage) {
          this.Content();
        }
      }.alignItems(HorizontalAlign.Start).width('100%')
        .padding({ top: 8, left: 16, right: 16, bottom: this.bottomSpace })
    }.align(Alignment.Top).width('100%').height('100%').backgroundColor(this.palette.app)
      .bindSheet(this.resetOpen && !this.accountOpen, this.Reset, { height: SheetSize.MEDIUM, dragBar: false, showClose: false,
        onWillDismiss: (action: DismissSheetAction) => { if (!this.resetBusy) action.dismiss(); },
        onDisappear: () => { this.resetOpen = false; }, backgroundColor: this.palette.card })
      .onDidScroll((_x: number, y: number) => { this.onDockScroll(y, this.scroller.currentOffset().yOffset <= 1); })
  }
}

@Component
struct UsagePlanHeadline {
  @Prop fullest: UsageLimitsFullest;
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop textSizeIndex: number;
  @Prop displayMode: PlanLimitDisplayMode = 'used';

  /** The plan's independent pools, which the line shows one by one; empty when it has one limit. */
  private pools(): UsageLimitsPool[] {
    const summary = usageLimitsSummary(this.fullest.card.limits, Date.now());
    return summary !== null && summary.pools.length > 1 ? summary.pools : [];
  }

  private poolShare(pool: UsageLimitsPool): string {
    return formattedPlanPercent(pool.window.percent, this.displayMode, pool.window.reached);
  }

  private poolText(pool: UsageLimitsPool): string {
    return `${pool.name ?? ''} ${this.poolShare(pool)}`;
  }

  private spoken(): string {
    const pools = this.pools();
    if (pools.length === 0) return usageLimitsFullestLine(this.fullest, this.language, this.displayMode);
    return `${this.leadText()} ${pools.map((pool: UsageLimitsPool): string => this.poolText(pool)).join(', ')}`;
  }

  private leadText(): string {
    if (this.displayMode === 'left') {
      return this.fullest.title + (this.language === 'zh-CN' ? ' 剩余' : ' has');
    }
    return this.fullest.title + (this.language === 'zh-CN' ? ' 已用' : ' is at');
  }

  private period(): string {
    return usageLimitsFullestShare(this.fullest, this.language, this.displayMode);
  }

  /** Each pool with its share. They wrap, and only a long name is shortened, never the share. */
  @Builder
  private PoolShares() {
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
      ForEach(this.pools(), (pool: UsageLimitsPool) => {
        Row({ space: 5 }) {
          UsageLimitsRings({
            windows: [pool.window],
            palette: this.palette,
            ringSize: 15,
            showRemaining: this.displayMode === 'left',
          });
          Text(pool.name ?? '').fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).fontWeight(500)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 180 });
          Text(this.poolShare(pool)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).fontWeight(500);
        }.margin({ right: 14 });
      }, (pool: UsageLimitsPool): string => `${this.poolText(pool)}:${pool.window.level}`);
    }.width('100%').padding({ left: 25 });
  }

  build() {
    Column({ space: 2 }) {
      Row({ space: 5 }) {
        AgentBubble({ agentId: this.fullest.card.agentId, agentName: this.fullest.title, isDark: this.palette.app === '#141416',
          bubbleColor: '#00000000', bubbleSize: 20 });
        Text(this.leadText()).fontSize(scaledFont(15, this.textSizeIndex))
          .fontColor(this.palette.ink2).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
        if (this.pools().length === 0) {
          UsageLimitsRings({
            windows: [this.fullest.window],
            palette: this.palette,
            ringSize: 15,
            showRemaining: this.displayMode === 'left',
          });
          Text(this.period()).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).fontWeight(500);
        }
      }.width('100%');
      if (this.pools().length > 0) this.PoolShares();
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 4, top: 6 }).accessibilityGroup(true)
      .accessibilityText(this.spoken())
  }
}
