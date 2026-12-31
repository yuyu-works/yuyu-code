import { ProviderBoard } from './ProviderBoard';
import type { ProviderRow } from './ProviderBoard';
import { ProviderCards } from './ProviderCards';
import { secondTab } from './UsageBalances';
import { UsageAccountPicker } from './UsageAccountPicker';
import type { AccountOption } from './UsageAccountPicker';
import { UsagePicker } from './UsagePicker';
import { UsageRangePicker } from './UsageRangePicker';
import { usageStyle } from './UsageStyle';
import { accountFamily, publishUsageNames, UsageNumbers, usageHarness } from './UsageNames';
import type { UsageAlias } from './UsageNames';
import { i18n } from '@kit.LocalizationKit';
import { currentCryptoPrimitives, encodeHex, utf8Encode } from '@yuyu/kit';
import { GlassButton, GlassGroup } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { UsageStatistics } from './UsageStatistics';
import { chartMetric, seriesPage } from './UsageCharts';
import type { UsageDimension } from './UsageCharts';
import type { UsagePage } from '../../state/UsageTypes';
import { usageExport } from '../../components/UsageExport';
import type { UsageFile, UsageFileFormat } from '../../components/UsageExport';
import { UsageRangeSheet, UsageFilterSheet } from '../../components/UsageFilters';
import { UsageFormat } from '../../components/UsageFormat';
import { UsageLimitsSection } from '../../components/UsageLimitsSection';
import { AgentMark } from '../../components/AgentMark';
import { QuotaCard } from './QuotaCard';
import { QuotaMap } from './QuotaMap';
import { QuotaBoard } from './QuotaBoard';
import type { Rollup } from './QuotaBoard';
import { UsageRows } from './UsageRows';
import { usageText } from '../../components/UsageFormat';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { effectiveUsageRange } from '../../state/UsageFeed';
import { usageLimitsFullestLine, usageLimitsWindowName } from '../../state/UsageLimitsFormat';
import { usageLimitsHeading } from '../../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsCard, UsageLimitsWindow } from '../../state/UsageLimitsModel';
import type { UsageHost, UsageMetric, UsageRange, UsageScope, UsageState } from '../../state/UsageTypes';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { usageFilterStrings } from '../../theme/UsageFilterStrings';
import { partsWords } from '../YuyuParityText';
import { emptyUsageBoard, focusFor, moveQuota, orderedQuota, planWindows, usageAgentLinks, usageBoard } from './YuyuUsageModel';
import type { UsageAgentLink } from './YuyuUsageModel';
import type { QuotaSort, UsageBoard, UsageFocus, UsageInput, UsageIssue, UsageRecordActions } from './YuyuUsageModel';
import { usageLastRead, usageWords } from './YuyuUsageText';
import type { UsageWords } from './YuyuUsageText';

const SORT_KEY = 'usage.quota.sort';
const ORDER_KEY = 'usage.quota.order';
PersistentStorage.persistProp(SORT_KEY, 'risk');
PersistentStorage.persistProp(ORDER_KEY, '');

const PAGE_KEY = 'usage.statistics';
const HIDE_KEY = 'usageHideAccountNames';
const NUMBER_KEY = 'usageAccountNumbers';
const BALANCE_KEY = 'usage.lastBalance';
PersistentStorage.persistProp(PAGE_KEY, true);
PersistentStorage.persistProp(HIDE_KEY, false);
PersistentStorage.persistProp(NUMBER_KEY, '');
PersistentStorage.persistProp(BALANCE_KEY, false);

type UsageMenu = 'filters' | 'hosts' | 'sort' | 'windows' | 'export';

@Component
export struct YuyuUsagePage {
  @ObjectLink @Watch('storeChanged') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('hostChanged') initialHostId: string = '';
  @Prop @Watch('revisitQuota') quotaVisit: number = 0;
  @Prop openQuota: boolean = false;
  @Prop @Watch('update') revision: number = 0;
  input: UsageInput | null = null;
  readInput?: () => UsageInput | null;
  @StorageLink(PAGE_KEY) lastStats: boolean = true;
  @StorageLink(HIDE_KEY) @Watch('update') hidden: boolean = false;
  @StorageLink(NUMBER_KEY) numbers: string = '';
  @StorageLink(BALANCE_KEY) lastBalance: boolean = false;
  @State private scrolled: boolean = false;
  @State private widthVp: number = 390;
  @State private choosingRange: boolean = false;
  @State private filtering: boolean = false;
  @State private choosingAccount: boolean = false;
  @State private quota: QuotaBoard = new QuotaBoard();
  @State private quotaRevision: number = 0;
  @State private filter: string = '';
  @State private family: string = '';
  @State private slot: number = -1;
  @State private searching: boolean = false;
  @State private query: string = '';
  @State private matches: number = 0;
  private rowVersion: number = 0;
  private visibleRows: Rollup[] = [];
  private rows: UsageRows<Rollup> = new UsageRows();
  @State private attention: number = 0;
  @State private aliases: Map<string, string> = new Map();
  @Prop @Watch('update') recordActions: UsageRecordActions[] = [];
  // The owner publishes the focus with its matching statistics, never ahead of them.
  @Prop dimension: UsageDimension | null = null;
  onDimension: (next: UsageDimension | null) => void = () => {};
  @State private index: number = 0;
  @State private chartRevision: number = 0;
  private lastChart: UsagePage | null = null;
  private chartLabels: boolean = false;
  private catalog: Set<string> = new Set();
  @Prop focus: UsageFocus | null = null;
  onLeave: () => void = () => {};
  onOpenFilters: () => void = () => {};
  onRefresh: (hostId: string) => void = () => {};
  onSelectHost: (hostId: string) => void = () => {};
  onRangeChange: (range: UsageRange) => void = () => {};
  onScopeChange: (scope: UsageScope) => void = () => {};
  onFocusChange: (focus: UsageFocus | null) => void = () => {};
  onDisplayModeChange: (mode: PlanLimitDisplayMode) => void = () => {};
  onVisibleCard: (key: string, visible: boolean) => void = () => {};
  onOpenCard: (card: UsageLimitsCard) => void = () => {};
  onOpenAgent: (link: UsageAgentLink) => void = () => {};
  onSpendReset: (card: UsageLimitsCard) => void = () => {};
  onOpenRecords: (hostId: string, action: 'logs' | 'clear') => void = () => {};
  @State private providers: ProviderBoard = new ProviderBoard();
  @Prop balanceBusy: boolean = false;
  onBalances: (rows: ProviderRow[]) => void = () => {};
  onProviderSettings: (row: ProviderRow) => void = () => {};
  onProviderSite: (row: ProviderRow) => void = () => {};
  @Prop exporting: boolean = false;
  onExport: (file: UsageFile) => void = () => {};
  @StorageLink(SORT_KEY) sort: QuotaSort = 'risk';
  @StorageLink(ORDER_KEY) saved: string = '';
  @State private board: UsageBoard = emptyUsageBoard();
  @State private hostId: string = '';
  @State private agent: string = '';
  @State private seriesKey: string = '';
  @State private seriesName: string = '';
  @State private otherAgents: string[] = [];
  @State private metric: UsageMetric = 'tokens';
  @State private stats: boolean = false;
  @State private now: number = Date.now();
  @State private ids: Map<string, string> = new Map<string, string>();
  @State private orderError: boolean = false;
  @State private exportError: boolean = false;
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menu: UsageMenu = 'hosts';
  private list: Scroller = new Scroller();
  private clock: number = -1;
  private generation: number = 0;
  private pendingKeys: string[] = [];

  aboutToAppear(): void {
    this.hostId = this.initialHostId;
    this.stats = this.focus !== null || (!this.openQuota && this.lastStats);
    this.update();
    this.clock = setInterval((): void => { this.update(); }, 30000);
  }

  aboutToDisappear(): void {
    clearInterval(this.clock);
    this.generation++;
    this.pendingKeys = [];
  }

  private revisitQuota(): void {
    if (!this.quotaVisit) return;
    this.endSearch();
    this.stats = false;
    this.scrolled = false;
    this.menuOpen = false;
    this.list.scrollEdge(Edge.Top);
  }

  private hostChanged(): void {
    if (this.hostId === this.initialHostId) return;
    this.hostId = this.initialHostId;
    this.endSearch();
    this.agent = '';
    this.seriesKey = '';
    this.menuOpen = false;
    this.update();
  }

  private usage(): UsageState | null { return this.input ? this.input.usage : this.store.usage; }

  private failedHosts(): string[] { return this.input?.failedHosts ?? this.store.usageLimitsFailedHosts; }

  private providerVersion: number = -1;
  private displayMode: string = '';

  private storeChanged(): void {
    // Route snapshots already coalesce readings. Ignore unrelated global state notifications.
    if (!this.readInput || this.providerVersion !== this.store.providersRevision ||
      this.displayMode !== this.store.planLimitDisplayMode) this.update();
  }

  private update(): void {
    this.providerVersion = this.store.providersRevision;
    this.displayMode = this.store.planLimitDisplayMode;
    if (this.readInput) this.input = this.readInput();
    this.now = Date.now();
    this.board = usageBoard(this.input ?? {
      hosts: this.store.hosts.map((host): UsageHost =>
        ({ id: host.id, name: host.name, online: this.store.hostOnline(host.id) })),
      usage: this.store.usage, limits: this.store.usageLimits, limitHosts: this.store.usageLimitHosts,
      phase: this.store.usageLimitsPhase, busy: this.store.usageLimitsBusy,
      failedHosts: this.store.usageLimitsFailedHosts, actions: this.recordActions,
    }, this.hostId, this.agent, this.now, this.metric, this.language);
    this.buildQuota();
    const hosts = (this.input?.hosts ?? this.store.hosts.map((host): UsageHost =>
      ({ id: host.id, name: host.name, online: this.store.hostOnline(host.id) }))).filter(h => !this.hostId || h.id === this.hostId);
    this.providers = new ProviderBoard(hosts, this.store.hostProvidersByHost, this.store.agentProvidersByHost,
      this.focus || this.dimension ? null : this.board.page, this.language);
    const count = this.providers.cards.length + this.providers.none.length;
    const known = this.board.accounts.length > 0 || ((this.board.quota === 'ready' || this.board.quota === 'empty') &&
      !this.input?.busy && !this.failedHosts().length && (count > 0 || this.providers.loaded));
    this.lastBalance = secondTab(known ? this.board.accounts.length : null, count, this.lastBalance ? 'balance' : 'quota') === 'balance';
    if (this.lastBalance) this.attention = this.providers.page.needs;
    const keys = this.board.accounts.map(card => card.key);
    const agents = new Set<string>();
    for (const card of this.board.accounts) for (const place of card.places) agents.add(place.agentId);
    for (const row of this.board.agents) {
      if (!this.board.names.has(row.id)) this.board.names.set(row.id, row.name);
    }
    this.board.names.forEach((_name: string, id: string) => {
      if (!agents.has(id)) keys.push('history/' + id);
    });
    this.maskNames();
    for (const host of this.input?.limitHosts ?? this.store.usageLimitHosts) {
      for (const agent of host.agents) this.catalog.add(agent.id);
    }
    if (this.lastChart !== this.board.page || this.chartLabels !== this.hidden) {
      this.lastChart = this.board.page;
      this.chartLabels = this.hidden;
      this.chartRevision++;
    }
    if (keys.length !== this.pendingKeys.length || keys.some((key, i) => key !== this.pendingKeys[i])) {
      this.pendingKeys = keys;
      void this.prepareOrder(keys, ++this.generation);
    }
  }

  private heading(card: UsageLimitsCard): string {
    if (this.quota.items.has(card.key)) return this.quota.items.get(card.key)!.name;
    if (this.hidden) return this.aliases.get(card.key) ?? accountFamily(card);
    return usageLimitsHeading(card, this.board.accounts);
  }

  private maskNames(): void {
    if (!this.hidden) return;
    const visible = new Map<string, string>();
    for (const card of this.board.accounts) {
      for (const place of card.places) visible.set(place.agentId, this.heading(card));
    }
    this.board.names.forEach((_name: string, id: string) => {
      this.board.names.set(id, visible.get(id) ?? this.aliases.get('history/' + id) ?? usageHarness(id));
    });
    for (const row of this.board.agents) row.name = this.board.names.get(row.id) ?? usageHarness(row.id);
  }

  // A card key can contain the account email. Only opaque order identifiers go to disk.
  private async prepareOrder(keys: string[], generation: number): Promise<void> {
    this.orderError = false;
    const ids = new Map<string, string>();
    try {
      for (const key of keys) {
        const id = this.ids.get(key) ?? encodeHex(await currentCryptoPrimitives().sha256(utf8Encode(key)));
        if (generation !== this.generation) return;
        ids.set(key, id);
      }
      const entries: UsageAlias[] = [];
      const cards = new Map<string, UsageLimitsCard>();
      for (const card of this.board.accounts) cards.set(card.key, card);
      for (const key of keys) {
        const card = cards.get(key);
        const group = card ? accountFamily(card) : usageHarness(key.slice(8));
        const parts = key.split('\n');
        const previous = key.startsWith('account:') && parts.length === 5 ?
          encodeHex(await currentCryptoPrimitives().sha256(utf8Encode(parts.slice(0, 4).join('\n')))) : undefined;
        if (generation !== this.generation) return;
        entries.push({ group, digest: ids.get(key)!, previous });
      }
      const book = new UsageNumbers(this.numbers);
      const labels = book.labels(entries);
      const aliases = new Map<string, string>();
      ids.forEach((digest, key) => aliases.set(key, labels.get(digest)!));
      const serialized = book.save();
      if (this.numbers !== serialized) this.numbers = serialized;
      this.aliases = aliases;
      publishUsageNames(aliases, this.board.accounts);
      this.ids = ids;
      if (this.hidden) this.buildQuota();
      this.maskNames();
      if (this.hidden) this.chartRevision++;
      else if (this.many() && this.sort === 'custom') this.applyFilter();
    } catch {
      if (generation === this.generation) this.orderError = true;
    }
  }

  private words(): UsageWords { return usageWords(this.language); }

  private cards(): UsageLimitsCard[] {
    if (this.many()) return this.quota.list(this.sort, this.ids, this.saved).map(a => this.quota.items.get(a.id)!.card);
    return orderedQuota(this.board.accounts, this.sort, this.ids, this.saved, this.now);
  }

  private canMove(): boolean {
    return this.sort === 'custom' && this.board.accounts.length > 1 &&
      this.board.accounts.every(card => this.ids.has(card.key));
  }

  private move(from: number, to: number): void {
    if (!this.canMove()) return;
    this.saved = moveQuota(this.cards(), this.ids, this.saved, from, to);
    if (this.many()) this.applyFilter();
  }

  private selectSort(sort: QuotaSort): void {
    if (sort === 'custom' && !this.saved && this.board.accounts.every(card => this.ids.has(card.key))) {
      this.saved = this.cards().map(card => this.ids.get(card.key) ?? '').join('\n');
    }
    this.sort = sort;
    if (this.many()) this.applyFilter();
  }

  private selectHost(id: string): void {
    if (this.hostId === id) return;
    this.hostId = id;
    this.endSearch();
    this.selectAgent('');
    this.onSelectHost(id);
  }

  private selectAgent(id: string, seriesKey: string = '', seriesName: string = ''): void {
    this.seriesKey = seriesKey;
    this.seriesName = seriesName;
    if (this.focus) this.onFocusChange(null);
    this.agent = id;
    this.exportError = false;
    this.update();
  }

  private selectRange(range: UsageRange): void {
    if (this.focus?.window) this.onFocusChange({ account: this.focus.account, places: this.focus.places, window: null });
    this.onRangeChange(range);
  }

  private changePart(stats: boolean): void {
    if (stats === this.stats) return;
    this.endSearch();
    this.stats = stats;
    this.lastStats = stats;
    this.scrolled = false;
    this.list.scrollEdge(Edge.Top);
  }

  private showStats(card: UsageLimitsCard): void {
    this.agent = '';
    this.seriesKey = '';
    this.onFocusChange(focusFor(card, null));
    this.update();
    this.changePart(true);
  }

  private focused(): UsageLimitsCard | undefined {
    if (this.focus) return this.board.accounts.find(card => card.key === this.focus?.account);
    if (!this.agent) return undefined;
    const matches = this.board.accounts.filter(card => card.places.some(place => place.agentId === this.agent));
    return matches.length === 1 ? matches[0] : undefined;
  }

  private windows(): UsageLimitsWindow[] {
    const card = this.focused();
    return card ? planWindows(card, this.now) : [];
  }

  private share(format: UsageFileFormat): void {
    const page = this.board.page;
    if (this.exporting || !page || page.provisional || this.board.stats !== 'ready') return;
    this.exportError = false;
    try {
      const selected = this.seriesKey ? seriesPage(page, this.seriesKey) : page;
      const file = usageExport(selected, this.metric, this.agent || null, this.board.names, format, Date.now(), this.hidden,
        this.dimension?.kind === 'model' ? this.dimension.value : null,
        this.dimension?.kind === 'project' ? this.dimension.value : null);
      if (file) this.onExport(file);
      else this.exportError = true;
    } catch {
      this.exportError = true;
    }
  }

  private reading(): boolean {
    return this.balanceBusy || (this.input?.busy ?? this.store.usageLimitsBusy) || this.usage()?.loading === true;
  }

  private refresh(): void {
    if (!this.board.online || this.reading()) return;
    if (!this.stats) this.onBalances(this.providers.cards);
    this.onRefresh(this.hostId);
  }

  private hostTitle(): string {
    const name = this.board.hosts.length === 1 ? this.board.hosts[0].name :
      this.board.hosts.find(host => host.id === this.hostId)?.name ?? stringsFor(this.language).allComputers;
    const page = this.board.page;
    const dates = this.stats && this.usage()?.range.kind === 'custom' && page ?
      ' · ' + UsageFormat.range(page.range, this.language) : '';
    if (this.reading()) return name + dates + ' · ' + projectStrings(this.language).readingDots;
    return name + dates;
  }

  private lastRead(): string {
    const card = this.board.fullest?.card;
    if (!this.stats && card?.readAt != null) return this.quotaRead(card);
    const at = this.usage()?.hosts.reduce((value, host) => Math.max(value, host.readAt ?? 0), 0) ?? 0;
    if (!at || this.reading()) return '';
    return this.now - at < 60000 ? this.words().recent() :
      usageLastRead(at, this.now, this.language, i18n.System.is24HourClock(), false);
  }

  private second(): string {
    return this.lastBalance ? this.words().balance() : this.words().quota;
  }

  private range(): UsageRange {
    const state = this.usage();
    return state ? effectiveUsageRange(state.range, this.board.page) : { kind: 'days', days: 30 };
  }

  private toggleNames(): void {
    this.hidden = !this.hidden;
    this.query = '';
    this.update();
  }

  private entries(): PopEntry[] {
    if (this.menu === 'filters') {
      const words = usageFilterStrings(this.language);
      const rows = [PopEntry.row(words.agent, 'sparkles', (): void => {
        this.otherAgents = [];
        this.onOpenFilters();
        this.filtering = true;
      }).says(this.seriesKey ? this.seriesName : this.board.names.get(this.agent) ?? words.allAgents)];
      if (this.board.accounts.length) {
        const card = this.focused();
        rows.push(PopEntry.row(this.words().account(), 'user', (): void => { this.choosingAccount = true; })
          .says(card ? this.heading(card) : ''));
      }
      if (this.usage()?.status?.fromComputer) rows.push(PopEntry.row(this.words().source(), 'list',
        (): void => { this.otherAgents = []; this.filtering = true; }).says(this.usage()?.scope === 'computer' ? words.thisComputer : words.onlyKettu));
      if (this.windows().length) rows.push(PopEntry.row(this.words().window, 'timer',
        (): void => this.showMenu('windows')).says(this.focus?.window ? usageLimitsWindowName(this.focus.window, this.language) : ''));
      rows.push(PopEntry.line(), PopEntry.row(this.words().hide(this.hidden), this.hidden ? 'eye-off' : 'eye',
        (): void => this.toggleNames()));
      if (this.board.stats === 'ready' && !this.board.page?.provisional && !this.exporting) {
        rows.push(PopEntry.row(this.words().export, 'download', (): void => this.showMenu('export')));
      }
      for (const row of this.board.records) {
        if (row.logs) rows.push(PopEntry.row(this.words().logs + ' · ' + row.name, 'list',
          (): void => this.onOpenRecords(row.hostId, 'logs')));
        if (row.clear) rows.push(PopEntry.row(this.words().clear + ' · ' + row.name, 'delete',
          (): void => this.onOpenRecords(row.hostId, 'clear')));
      }
      return rows;
    }
    if (this.menu === 'export') {
      return [PopEntry.row('CSV', 'download', (): void => this.share('csv')),
        PopEntry.row('JSON', 'download', (): void => this.share('json'))];
    }
    if (this.menu === 'sort') {
      const sorts: QuotaSort[] = ['risk', 'reset', 'expiry', 'name', 'custom'];
      const choices = sorts.map((sort: QuotaSort): PopEntry => PopEntry.row(this.words().order(sort),
        sort === 'custom' ? 'drag' : sort === 'name' ? 'user' : sort === 'risk' ? 'alert' : 'clock',
        (): void => this.selectSort(sort)).checked(this.sort === sort));
      choices.push(PopEntry.line(), PopEntry.row(stringsFor(this.language).planLimitUsed, 'chart-line',
        (): void => this.onDisplayModeChange('used')).checked(this.store.planLimitDisplayMode !== 'left'),
        PopEntry.row(stringsFor(this.language).planLimitLeft, 'speed',
          (): void => this.onDisplayModeChange('left')).checked(this.store.planLimitDisplayMode === 'left'));
      return choices;
    }
    if (this.menu === 'windows') {
      const card = this.focused();
      if (!card) return [];
      const choices = this.windows().map((window: UsageLimitsWindow): PopEntry =>
        PopEntry.row(usageLimitsWindowName(window, this.language), 'timer', (): void => {
          this.onFocusChange(focusFor(card, window));
        }).checked(this.focus?.window?.window === window.window));
      if (this.focus?.window) choices.push(PopEntry.row(this.words().back, 'clock',
        (): void => this.selectRange({ kind: 'days', days: 30 })));
      return choices;
    }
    const rows = [PopEntry.row(stringsFor(this.language).allComputers, 'list',
      (): void => this.selectHost('')).checked(!this.hostId), PopEntry.line()];
    for (const host of this.board.hosts) {
      rows.push(PopEntry.row(host.name, 'computer', (): void => this.selectHost(host.id))
        .checked(this.hostId === host.id).says(host.online ? '' : usageFilterStrings(this.language).offline));
    }
    return rows;
  }

  private showMenu(menu: UsageMenu): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('usage-page');
    const button = utils.getRectangleById('usage-' + (menu === 'export' || menu === 'windows' ? 'filters' : menu));
    if (!stage.size.width || !button.size.width) return;
    this.menu = menu;
    this.anchor = { id: menu, x: ui.px2vp(button.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - stage.windowOffset.y), width: ui.px2vp(button.size.width),
      height: ui.px2vp(button.size.height), hostWidth: ui.px2vp(stage.size.width),
      hostHeight: ui.px2vp(stage.size.height), end: menu !== 'hosts' };
    this.menuOpen = true;
  }

  @Builder
  private Header() {
    Stack({ alignContent: Alignment.Center }) {
      Row() {
        GlassButton({ icon: 'back', label: stringsFor(this.language).back, palette: this.palette,
          isDark: this.isDark, onTap: this.onLeave });
        Blank();
        GlassGroup({ palette: this.palette, isDark: this.isDark }) {
          if (this.stats || !this.lastBalance) {
            Row() {
              YuyuIcon({ icon: this.stats ? 'filter' : this.hidden ? 'eye-off' : 'eye', iconSize: 19,
                tint: this.stats && (this.agent || this.seriesKey || this.focus || this.dimension || this.usage()?.scope === 'kettu') ?
                  usageStyle(this.isDark).blue : this.palette.ink });
            }.width(BarSize.button).height(BarSize.button).justifyContent(FlexAlign.Center).id('usage-filters')
              .accessibilityText(this.stats ? usageFilterStrings(this.language).filters : this.words().hide(this.hidden))
              .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => {
                if (this.stats) this.showMenu('filters');
                else this.toggleNames();
              });
          }
          Row() {
            YuyuIcon({ icon: 'refresh', iconSize: 19, tint: this.palette.ink });
          }.width(BarSize.button).height(BarSize.button).justifyContent(FlexAlign.Center)
            .accessibilityText(this.words().again).accessibilityRole(AccessibilityRoleType.BUTTON)
            .enabled(this.board.online && !this.reading()).opacity(this.reading() ? 0.45 : 1)
            .onClick((): void => this.refresh());
        }
      }.width('100%');
      Column({ space: 1 }) {
        Text(this.scrolled ? (this.stats ? this.words().stats : this.second()) : stringsFor(this.language).tabUsage)
          .fontSize(scaledFont(TypeSize.navTitle, this.textSizeIndex)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).maxLines(1).onClick((): void => this.list.scrollEdge(Edge.Top));
        if (this.board.hosts.length) {
          Row({ space: 2 }) {
            Text(this.hostTitle()).fontColor(this.palette.ink2).fontSize(scaledFont(12, this.textSizeIndex))
              .flexShrink(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.board.hosts.length > 1) {
              YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink2 });
            }
            if (this.lastRead()) {
              Text('·').fontColor(this.palette.ink3);
              Text(this.lastRead()).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink2)
                .flexShrink(1).maxLines(1);
            }
          }.id('usage-hosts').onClick((): void => { if (this.board.hosts.length > 1) this.showMenu('hosts'); });
        }
      }.width('48%');
    }.constraintSize({ minHeight: BarSize.top }).width('100%');
  }

  private quotaLine(): string {
    if (this.board.quota === 'offline') return this.words().offline;
    if (this.board.fullest && this.hidden) {
      const reading = this.board.fullest;
      return usageLimitsFullestLine({ card: reading.card, window: reading.window, title: this.heading(reading.card) },
        this.language, this.store.planLimitDisplayMode);
    }
    if (this.board.fullest) {
      return usageLimitsFullestLine(this.board.fullest, this.language, this.store.planLimitDisplayMode);
    }
    return this.words().status(this.board.quota, projectStrings(this.language).readingDots,
      this.board.accounts.length ? this.heading(this.board.accounts[0]) :
      this.board.external[0]?.title ?? (this.board.balances.length ? this.heading(this.board.balances[0]) : null) ??
      (this.board.unreported.length ? this.words().unreported : this.words().noPlan));
  }

  private quotaRead(card: UsageLimitsCard): string {
    // A shared account's latest reading may come from outside the selected computer.
    const host = this.board.hosts.find(item => item.id === (card.readOn ?? card.hostId));
    return usageLastRead(card.readAt!, this.now, this.language, i18n.System.is24HourClock(), host?.online === false);
  }

  @Builder
  private Tiles() {
    UsagePicker({ labels: [this.words().stats, this.second()], index: this.stats ? 0 : 1, palette: this.palette,
      heightVp: 42, points: 15.5, dark: this.isDark, step: this.textSizeIndex, reduceMotion: this.reduceMotion,
      stacked: this.textSizeIndex > 4 && this.widthVp < 460, tabs: true, badge: this.attention,
      tabHint: this.words().tabHint(), onPick: (i: number): void => this.changePart(i === 0) });
  }

  @Builder
  private AgentLinks(key: string) {
    ForEach(usageAgentLinks(this.input, this.hostId, key), (link: UsageAgentLink) => {
      Text((link.kind === 'agents' ? this.words().agents : link.kind === 'signIn' ? this.words().signIn : this.words().verify) +
        (key && this.card(key).places.length > 1 ? ' · ' + link.hostName : ''))
        .fontColor(this.palette.control).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).padding(10)
        .constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick((): void => this.onOpenAgent(link));
    }, (link: UsageAgentLink): string => JSON.stringify(link));
  }

  @Builder
  private QuotaTools() {
    Column({ space: 8 }) {
      if (this.board.accounts.length && !this.many()) {
        Row({ space: 6 }) {
          Column({ space: 4 }) {
            Text(this.quota.big).fontColor(this.palette.ink).fontSize(scaledFont(24, this.textSizeIndex))
              .fontFamily(usageNumberFont()).letterSpacing(usageTracking(24)).fontWeight(FontWeight.Medium);
            if (this.quota.small) {
              Text(this.quota.small).fontColor(this.palette.ink2).fontSize(scaledFont(13, this.textSizeIndex));
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Row({ space: 6 }) {
            Text(this.words().order(this.sort)).fontColor(this.palette.ink)
              .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).flexShrink(1);
            YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.ink2 });
          }.constraintSize({ maxWidth: '44%' }).id('usage-sort').constraintSize({ minHeight: BarSize.button })
          .accessibilityText(this.words().order(this.sort)).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.showMenu('sort'));
        }.width('100%');
        if (this.sort === 'custom') {
          Text(this.orderError ? this.words().unavailable : this.words().drag)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(this.palette.ink2);
        }
      }
      if ((!this.lastBalance && !this.board.accounts.length && this.board.quota !== 'ready') || this.failedHosts().length || !this.board.online) {
        Text(this.failedHosts().length ?
          this.failedHosts().join(' · ') + ' · ' + this.words().failed : this.quotaLine())
          .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
      }
      if (!this.lastBalance && this.board.quota === 'empty') {
        this.AgentLinks('');
      }
      ForEach(this.input?.missingLimits ?? [], (name: string) => {
        Text(name + ' · ' + this.words().unsupported)
          .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
      });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  private card(key: string): UsageLimitsCard {
    return this.quota.items.get(key)!.card;
  }

  private moveAccount(key: string, by: number): void {
    const index = this.cards().findIndex(card => card.key === key);
    if (index >= 0) this.move(index, index + by);
  }

  private buildQuota(): void {
    const next = new QuotaBoard(this.board.accounts, this.now, this.language, this.store.planLimitDisplayMode === 'left',
      this.hidden ? this.aliases : undefined, this.quota);
    this.attention = next.counts[1];
    if (next.changed || !this.quota.counts.length) this.quota = next;
    else return;
    if (!this.many()) {
      this.searching = false;
      return;
    }
    this.layoutMap();
    this.applyFilter();
  }

  private t(en: string, zh: string): string { return usageText(this.language, en, zh); }

  private many(): boolean { return this.board.accounts.length >= 17; }

  private layoutMap(): void {
    if (!this.many()) return;
    this.quota.layout(this.widthVp - 65);
    this.quotaRevision++;
  }

  private columns(): number {
    if (this.stats || this.many() || this.board.accounts.length <= 3 || this.textSizeIndex > 4) return 1;
    return Math.max(2, Math.floor((this.widthVp - 22) / 190));
  }

  private filters(): string[] { return ['', 'need', 'used', 'early', 'ok']; }

  private stateName(kind: string): string {
    switch (kind) {
      case 'need': return this.t('Action', '要处理');
      case 'used': return this.t('Used up', '用完了');
      case 'early': return this.t('Low', '快用完');
      case 'ok': return this.t('Ready', '够用');
      case 'blank': return this.t('Unread', '没读到');
      case 'date': return this.t('Subscription dates', '订阅日期');
      default: return this.t('All', '全部');
    }
  }

  private applyFilter(): void {
    const rows = this.quota.rows(this.filter, this.query, this.family, this.slot,
      this.quota.list(this.sort, this.ids, this.saved));
    const keys = rows.map(row => JSON.stringify(row));
    rows.forEach((row, i) => {
      const prior = this.visibleRows[i];
      row.version = prior && prior.id === row.id && prior.kind === row.kind && prior.count === row.count &&
        prior.average === row.average && prior.agentId === row.agentId && prior.stamp === row.stamp &&
        prior.bars.join() === row.bars.join() ? prior.version : ++this.rowVersion;
    });
    this.visibleRows = rows;
    this.matches = rows.length;
    this.rows.set(rows, keys);
  }

  private moveRow(from: number, to: number): void {
    const start = this.visibleRows[from];
    const end = this.visibleRows[to];
    if (start?.kind !== 'account' || end?.kind !== 'account') return;
    const cards = this.cards();
    this.move(cards.findIndex(c => c.key === start.id), cards.findIndex(c => c.key === end.id));
  }

  private choose(kind: string, family: string = '', slot: number = -1): void {
    this.filter = kind;
    this.family = family;
    this.slot = slot;
    this.applyFilter();
    if (this.many() && !this.searching) this.list.scrollToIndex(4, !this.reduceMotion, ScrollAlign.START);
  }

  private endSearch(): void {
    this.searching = false;
    this.query = '';
    this.filter = '';
    this.family = '';
    this.slot = -1;
    if (this.many()) this.applyFilter();
  }

  @Builder
  private CurrentAccount(key: string) {
    if (this.quota.items.has(key)) {
      Column() {
        QuotaCard({ item: this.quota.items.get(key)!, palette: this.palette, language: this.language,
          dark: this.isDark, step: this.textSizeIndex, wide: this.widthVp >= 436,
          large: this.board.accounts.length <= 3, compact: this.many(), narrow: this.widthVp < 392,
          online: this.board.online && !this.reading(), onOpen: (): void => this.onOpenCard(this.card(key)),
          onRetry: (): void => this.refresh() });
        if (this.quota.items.get(key)!.blocked || this.quota.items.get(key)!.card.limitsError ||
          this.quota.items.get(key)!.card.state === 'failed' || !this.many()) {
          this.AgentLinks(key);
        }
        if (this.sort === 'custom' && this.canMove()) {
          Row() {
            GlassButton({ icon: 'arrow-up', label: projectStrings(this.language).moveUp, usable: this.cards()[0]?.key !== key,
              palette: this.palette, isDark: this.isDark, onTap: (): void => this.moveAccount(key, -1) });
            GlassButton({ icon: 'arrow-down', label: projectStrings(this.language).moveDown,
              usable: this.cards()[this.board.accounts.length - 1]?.key !== key, palette: this.palette, isDark: this.isDark,
              onTap: (): void => this.moveAccount(key, 1) });
          }
        }
      }.width('100%').backgroundColor(usageStyle(this.isDark).card).borderRadius(this.board.accounts.length <= 3 ? 22 : 18)
        .border({ width: 0.5, color: usageStyle(this.isDark).border })
        .onVisibleAreaChange([0], (visible: boolean): void => this.onVisibleCard(key, visible))
        .onDisAppear((): void => this.onVisibleCard(key, false))
        .shadow({ radius: 3, color: usageStyle(this.isDark).shadow, offsetY: 1 });
    }
  }

  @Builder
  private StatusBar() {
    Column({ space: 4 }) {
      UsagePicker({ labels: this.filters().map((kind: string, i: number): string =>
        this.stateName(kind) + ' ' + this.quota.counts[i]), index: this.filters().indexOf(this.filter),
        palette: this.palette, step: this.textSizeIndex, points: 12, dark: this.isDark,
        reduceMotion: this.reduceMotion, onPick: (i: number): void => this.choose(this.filters()[i]) });
      Row() {
        Text(this.stateName(this.filter) + '  ' + this.quota.counts[Math.max(0, this.filters().indexOf(this.filter))])
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink);
        Blank();
        Row({ space: 4 }) {
          YuyuIcon({ icon: 'sort', iconSize: 15, tint: this.palette.ink2 });
          Text(this.words().order(this.sort)).fontColor(this.palette.ink2).fontSize(scaledFont(14, this.textSizeIndex));
          YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink2 });
        }.id('usage-sort').constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.words().order(this.sort)).onClick((): void => this.showMenu('sort'));
      }.width('100%');
      if (this.slot >= 0 || this.family || this.filter === 'blank') {
        Text((this.family || this.stateName(this.filter)) + (this.slot < 0 ? '' : ' · ' + this.slotNames(this.filter)[this.slot]) + ' ×')
          .fontSize(14).fontColor(this.palette.ink).padding(8).onClick((): void => this.choose(''));
      }
    }.padding({ top: 5, bottom: 6 }).width('100%').backgroundColor(usageStyle(this.isDark).desk);
  }

  private slotNames(kind: string): string[] {
    if (kind === 'date') return this.language.startsWith('zh') ? ['已停', '3天内', '7天内', '30天内', '更晚', '没填'] :
      ['Past', '≤3 days', '≤7 days', '≤30 days', 'Later', 'Unknown'];
    return this.language.startsWith('zh') ? ['1 小时内', '3 小时内', '今天', '明天', '后天', '更晚'] :
      ['≤1h', '≤3h', 'Today', 'Tomorrow', 'In 2 days', 'Later'];
  }

  @Builder
  private GroupRow(row: Rollup) {
    if (row.kind === 'account') {
      this.CurrentAccount(row.id);
    } else if (row.kind === 'bars') {
      Column({ space: 10 }) {
        Text(row.id === 'date' ? this.stateName('date') : this.t('When quota returns', '什么时候恢复'))
          .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
        Row() {
          ForEach(row.bars, (n: number, index: number) => {
            Column({ space: 4 }) {
              Text(String(n)).fontFamily(usageNumberFont()).fontSize(15).fontColor(this.palette.ink);
              Row().height(2 + 44 * n / Math.max(1, ...row.bars)).width('55%').borderRadius(3)
                .backgroundColor(!n || (row.id === 'date' && index === 5) ? usageStyle(this.isDark).gray :
                  row.id === 'date' && index === 0 ? usageStyle(this.isDark).rings[2] : usageStyle(this.isDark).chart[0]);
              Text(this.slotNames(row.id)[index]).fontSize(11).maxLines(1).minFontSize(8).maxFontSize(11)
                .fontColor(this.palette.ink2);
            }.layoutWeight(1).justifyContent(FlexAlign.End).height(94).enabled(n > 0)
              .onClick((): void => this.choose(row.id, '', index));
          }, (n: number, i: number): string => i + '/' + n);
        }.width('100%');
      }.padding(15).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(usageStyle(this.isDark).card).borderRadius(22);
    } else {
      Row() {
        if (row.kind === 'family') {
          AgentMark({ agentId: row.agentId ?? '', agentName: row.id, markSize: 26, isDark: this.isDark, ink: this.palette.ink })
            .margin({ right: 8 });
        }
        Text(row.kind === 'more' ? this.t('See all ', '看全部 ') + row.count + ' ›' :
          (row.kind === 'family' ? row.id : this.stateName(row.id)) + '  ' + row.count)
          .fontColor(row.kind === 'more' ? usageStyle(this.isDark).blue : this.palette.ink)
          .fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(FontWeight.Medium);
        Blank();
        if (row.kind === 'family') {
          if (row.average != null) {
            Text(this.t('Average ', '平均用了 ') + row.average + '%').fontColor(this.palette.ink2)
              .fontSize(scaledFont(12, this.textSizeIndex)).flexShrink(1);
          }
          YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink2 });
        }
      }.width('100%').padding(12).borderRadius(16)
        .backgroundColor(row.kind === 'heading' ? Color.Transparent : usageStyle(this.isDark).card)
        .onClick((): void => { if (row.kind === 'family') this.choose('ok', row.id); else this.choose(row.id); });
    }
  }

  @Builder
  private Providers() {
    Column({ space: 8 }) {
      if (!this.lastBalance && (this.providers.cards.length || this.providers.none.length ||
        this.board.external.length || this.board.balances.length)) {
        Text(this.words().providers).fontColor(this.palette.ink).fontWeight(FontWeight.Medium)
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex));
      }
      if (this.providers.cards.length || this.providers.none.length) {
        ProviderCards({ board: this.providers, palette: this.palette, language: this.language, dark: this.isDark,
          step: this.textSizeIndex, widthVp: this.widthVp, now: this.now, mixed: !this.lastBalance, reading: this.balanceBusy,
          onRead: (item: ProviderRow): void => this.onBalances([item]), onEdit: this.onProviderSettings,
          onWebsite: this.onProviderSite, onStats: (): void => {
            this.index = 2;
            this.metric = 'cost';
            this.selectAgent('');
            if (this.dimension) this.onDimension(null);
            this.selectRange({ kind: 'days', days: 30 });
            this.changePart(true);
          } });
      }
      if (this.board.external.length || this.board.balances.length) {
        UsageLimitsSection({ external: this.board.external, cards: this.board.balances,
          unreported: [], palette: this.palette, language: this.language,
          textSizeIndex: this.textSizeIndex, isDark: this.isDark, now: this.now,
          displayMode: this.store.planLimitDisplayMode, onDisplayModeChange: this.onDisplayModeChange,
          onOpenCard: this.onOpenCard, onSpendReset: this.onSpendReset });
      }
      if (this.board.unreported.length) {
        Text(this.words().unreported + ' · ' + this.board.unreported.map(agent => this.hidden ? usageHarness(agent.id) : agent.name).join(', '))
          .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
      }
      if (this.board.accounts.length) {
        Text(this.t('Agents using API keys or custom providers have no plan. See Usage statistics for their usage.',
          '用 API 密钥或自定义服务商的智能体没有套餐，只出现在用量统计里。'))
          .fontColor(this.palette.ink3).fontSize(scaledFont(12, this.textSizeIndex));
      }
      if (this.board.accounts.some(c => c.subscription?.date?.source === 'estimated')) {
        Text(this.t('Approximate dates use the start date. Check the provider’s website. Tap an account to edit.',
          '写「约」的日期是按开通日推算的，实际以官网为准。点开账号可以改。'))
          .fontColor(this.palette.ink3).fontSize(scaledFont(12, this.textSizeIndex));
      }
    }.alignItems(HorizontalAlign.Start).width('100%');
  }

  private issueText(issue: UsageIssue): string {
    const state = issue.phase === 'offline' ? usageFilterStrings(this.language).offline :
      issue.phase === 'unsupported' ? this.words().unsupported :
      issue.phase === 'failed' ? this.words().failed : projectStrings(this.language).readingDots;
    const prefix = issue.name + ' · ';
    if (issue.readAt === null) return prefix + state;
    const label = usageLastRead(issue.readAt, this.now, this.language, i18n.System.is24HourClock(), issue.phase === 'offline');
    return prefix + (issue.phase === 'offline' ? '' : state + ' · ') + label;
  }

  private options(): AccountOption[] {
    return this.board.accounts.map((card: UsageLimitsCard): AccountOption => ({
      key: card.key, id: card.agentId, name: this.heading(card), group: accountFamily(card), note: card.tier ?? '',
    }));
  }

  @Builder
  private Accounts() {
    UsageAccountPicker({ read: (): AccountOption[] => this.options(), revision: this.revision + this.chartRevision, palette: this.palette,
      language: this.language, dark: this.isDark, step: this.textSizeIndex,
      onClose: (): void => { this.choosingAccount = false; },
      onPick: (key: string): void => {
        this.choosingAccount = false;
        const card = this.board.accounts.find(item => item.key === key);
        if (card) this.showStats(card);
        else if (!key) this.selectAgent('');
      } });
  }

  @Builder
  private Calendar() {
    UsageRangeSheet({ palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
      range: this.range(), firstUsage: this.board.page?.summary.first ?? null,
      usedDays: this.board.usedDays, firstWeekday: this.board.page?.calendar.firstWeekday ?? 0,
      onChange: (range: UsageRange): void => { this.selectRange(range); this.choosingRange = false; },
      onClose: (): void => { this.choosingRange = false; } });
  }

  @Builder
  private Filters() {
    UsageFilterSheet({ palette: this.palette, language: this.language, isDark: this.isDark,
      textSizeIndex: this.textSizeIndex, scope: this.usage()?.scope ?? 'computer', metric: this.metric,
      agentId: this.agent, hostId: this.hostId, hosts: this.board.hosts,
      agents: this.otherAgents.length ? this.board.agents.filter(a => this.otherAgents.includes(a.id)) : this.board.agents,
      allHostsValue: this.board.allHostsValue, allAgentsValue: this.board.allAgentsValue,
      fromComputer: this.usage()?.status?.fromComputer === true,
      onHostChange: (id: string): void => this.selectHost(id),
      onAgentChange: (id: string): void => this.selectAgent(id),
      onMetricChange: (metric: UsageMetric): void => { this.metric = metric; this.index = metric === 'cost' ? 2 : metric === 'requests' ? 1 : 0; this.update(); },
      onScopeChange: this.onScopeChange, onClose: (): void => { this.filtering = false; this.otherAgents = []; },
      onReset: (): void => {
        this.selectHost('');
        this.selectAgent('');
        this.index = 0;
        this.metric = 'tokens';
        if (this.dimension) this.onDimension(null);
        this.update();
        this.onScopeChange('computer');
      } });
  }

  @Builder
  private DateBar() {
    UsageRangePicker({ range: this.range(), language: this.language, step: this.textSizeIndex,
      palette: this.palette, dark: this.isDark, reduceMotion: this.reduceMotion,
      onChange: (next: UsageRange): void => this.selectRange(next),
      onCalendar: (): void => { this.choosingRange = true; } });
  }

  private chip(): string {
    if (this.seriesKey) return this.seriesName;
    const card = this.focused();
    if (this.focus && card) return this.heading(card);
    return this.board.names.get(this.agent) ?? this.words().account();
  }

  @Builder
  private StatsTools() {
    if (this.focus || this.agent || this.seriesKey || this.dimension || this.usage()?.scope === 'kettu') {
      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
        if (this.dimension) {
          Text(this.dimension.name + ' ×').fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink)
            .padding(8).backgroundColor(this.palette.subtle).borderRadius(16).margin({ right: 6 })
            .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onDimension(null));
        }
        if (this.focus || this.agent || this.seriesKey) {
          Text(this.chip() + ' ×').fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink)
            .padding(8).backgroundColor(this.palette.subtle).borderRadius(16).margin({ right: 6 })
            .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.selectAgent(''));
        }
        if (this.focus?.window) {
          Text(usageLimitsWindowName(this.focus!.window!, this.language) + ' ×')
            .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink)
            .padding(8).backgroundColor(this.palette.subtle).borderRadius(16)
            .onClick((): void => this.selectRange({ kind: 'days', days: 30 }));
        }
        if (this.usage()?.scope === 'kettu') {
          Text(usageFilterStrings(this.language).onlyKettu + ' ×').fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink).padding(8).backgroundColor(this.palette.subtle).borderRadius(16)
            .onClick((): void => this.onScopeChange('computer'));
        }
      }.width('100%');
    }
  }

  @Builder
  private Statistics() {
    Column({ space: 10 }) {
      if (this.usage()) {
        this.StatsTools();
      }
      if (this.usage()?.status?.scanning) {
        Text(this.words().logs + ' · ' + this.usage()!.status!.scanning!.doneFiles + ' / ' +
          this.usage()!.status!.scanning!.files).fontColor(this.palette.ink2).fontSize(scaledFont(13, this.textSizeIndex));
      }
      ForEach(this.board.issues, (issue: UsageIssue) => {
        Text(this.issueText(issue)).fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex))
          .padding(10).backgroundColor(this.palette.subtle).borderRadius(14);
      });
      if (this.exportError || this.usage()?.syncError) {
        Text(this.exportError ? this.words().exportFailed : this.words().syncFailed)
          .fontColor(this.palette.dangerStrong).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
      }
      if (this.board.page && this.board.stats === 'ready') {
        if (this.board.windowTotal !== null) {
          Text(this.words().thisWindow + ' · ' + UsageFormat.count(this.board.windowTotal, this.language))
            .fontColor(this.palette.ink).fontSize(scaledFont(14, this.textSizeIndex));
          Text(usageFilterStrings(this.language).shortToday + ' · ' + UsageFormat.count(this.board.today, this.language))
            .fontColor(this.palette.ink2).fontSize(scaledFont(13, this.textSizeIndex));
        }
        UsageStatistics({ read: (): UsagePage | null => this.board.page, names: (): Map<string, string> => this.board.names,
          catalog: (): string[] => Array.from(this.catalog), revision: this.chartRevision, agent: this.agent,
          index: this.index, dimension: this.dimension, onDimension: this.onDimension,
          palette: this.palette, language: this.language, step: this.textSizeIndex, widthVp: this.widthVp, dark: this.isDark,
          reduceMotion: this.reduceMotion, onAgent: (id: string): void => this.selectAgent(id),
          selection: this.seriesKey,
          onSeries: (key: string, name: string): void => this.selectAgent('', key, name),
          onOther: (ids: string[]): void => { this.otherAgents = ids; this.filtering = true; },
          onIndex: (index: number): void => { this.index = index; this.metric = chartMetric(index); this.update(); } });
      } else {
        Text(this.words().status(this.board.stats, projectStrings(this.language).readingDots,
          this.board.never ? this.words().empty : this.words().emptyRange))
          .fontColor(this.board.stats === 'failed' ? this.palette.dangerStrong : this.palette.ink2)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).padding(12);
      }
      if (this.board.stats === 'failed' && this.board.online && !this.reading()) {
        Text(this.words().again).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink)
          .padding(10).backgroundColor(this.palette.subtle).borderRadius(12)
          .constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.refresh());
      }
      if (this.metric === 'cost' && this.board.page?.summary.pricesAsOf) {
        Text(this.words().prices(this.board.page!.summary.pricesAsOf))
          .fontColor(this.palette.ink3).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
      }
    }.alignItems(HorizontalAlign.Start).width('100%');
  }

  @Builder
  private Content() {
    Column({ space: BarSize.gap }) {
      if (this.searching) {
        Row({ space: 10 }) {
          TextInput({ text: this.query, placeholder: this.words().search(this.board.accounts.length) })
            .layoutWeight(1).placeholderColor(this.palette.ink3).defaultFocus(true).backgroundColor(usageStyle(this.isDark).smallRail)
            .fontColor(this.palette.ink).onChange((value: string): void => { this.query = value; this.applyFilter(); });
          Text(this.words().cancel).fontSize(15).fontColor(usageStyle(this.isDark).blue)
            .onClick((): void => this.endSearch());
        }.width('100%').height(BarSize.top);
      } else {
        this.Header();
      }
      Row().width(0).height(0).bindSheet($$this.choosingAccount, this.Accounts, { height: '65%',
        dragBar: true, showClose: false, backgroundColor: this.palette.card });
      List({ space: 10, scroller: this.list }) {
        if (!this.board.hosts.length) {
          ListItem() {
            Column({ space: 8 }) {
              Text(this.words().noHost).fontSize(scaledFont(TypeSize.title, this.textSizeIndex)).fontColor(this.palette.ink);
              Text(this.words().add).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink2);
            }.width('100%').padding(16);
          }
        } else {
          if (this.stats || this.many() && !this.searching) {
            ListItem() { this.Tiles(); }
          } else if (!this.searching) {
            ListItemGroup({ header: this.Tiles() }) {}
          }
          if (this.stats) {
            ListItemGroup({ header: this.DateBar() }) {
              ListItem() { this.Statistics(); }
            }
          } else {
            if (!this.searching) {
              if (this.many()) {
                ListItem() { this.QuotaTools(); }
              } else {
                ListItemGroup({ header: this.QuotaTools() }) {}
              }
            }
            if (this.many()) {
              if (!this.searching) {
                ListItem() {
                  Row({ space: 8 }) {
                    YuyuIcon({ icon: 'search', iconSize: 17, tint: this.palette.ink2 });
                    Text(this.words().search(this.board.accounts.length)).fontColor(this.palette.ink2).fontSize(15);
                  }.padding(12).width('100%').borderRadius(13).backgroundColor(usageStyle(this.isDark).smallRail)
                    .onClick((): void => { this.searching = true; this.choose(''); this.list.scrollEdge(Edge.Top); });
                }
                ListItem() {
                  QuotaMap({ read: (): QuotaBoard => this.quota, revision: this.quotaRevision, filter: this.filter,
                    palette: this.palette, step: this.textSizeIndex, dark: this.isDark, language: this.language,
                    onOpen: (id: string): void => { if (this.quota.items.has(id)) this.onOpenCard(this.card(id)); } });
                }
              }
              ListItemGroup({ header: this.StatusBar(), space: 6 }) {
                LazyForEach(this.rows, (row: Rollup) => {
                  ListItem() { this.GroupRow(row); }
                }, (row: Rollup): string => String(row.version))
                  .onMove(this.canMove() ? (from: number, to: number): void => this.moveRow(from, to) : undefined);
                if (!this.matches) {
                  ListItem() {
                    Text(this.t('No matching accounts', '没有匹配的账号')).padding(16).fontColor(this.palette.ink2);
                  }
                }
              }
            } else {
              ForEach(this.cards(), (card: UsageLimitsCard) => {
                ListItem() { this.CurrentAccount(card.key); }
              }, (card: UsageLimitsCard): string => card.key)
                .onMove(this.canMove() ? (from: number, to: number): void => this.move(from, to) : undefined);
            }
            if (!this.searching) {
              ListItemGroup({ footer: this.Providers() }) {}
            }
          }
        }
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto).lanes(this.columns(), 10)
        .sticky(this.stats || this.many() ? StickyStyle.Header : StickyStyle.None)
        .onScrollIndex((first: number): void => { this.scrolled = first > 0; });
    }.width('100%').height('100%').constraintSize({ maxWidth: 900 })
    .padding({ left: 16, right: 16 })
    .accessibilityLevel(this.menuOpen ? 'no-hide-descendants' : 'auto');
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.Top }) {
        this.Content();
        PopMenu({ anchor: this.anchor, entries: (): PopEntry[] => this.entries(), palette: this.palette,
          isDark: this.isDark, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
          closeLabel: partsWords(this.language).closeMenu, open: this.menuOpen,
          onClose: (): void => { this.menuOpen = false; } });
      }.id('usage-page').width('100%').layoutWeight(1)
      .onSizeChange((_old, area): void => { this.widthVp = Math.min(900, Number(area.width)); this.layoutMap(); this.menuOpen = false; })
      .bindSheet($$this.choosingRange, this.Calendar, { height: SheetSize.LARGE, dragBar: false,
        showClose: false, backgroundColor: this.palette.desk });
    }.width('100%').height('100%').backgroundColor(usageStyle(this.isDark).desk)
    .bindSheet($$this.filtering, this.Filters, { height: SheetSize.LARGE, dragBar: false,
      showClose: false, backgroundColor: this.palette.desk })
    .padding({ top: this.topInset, bottom: this.bottomInset });
  }
}
