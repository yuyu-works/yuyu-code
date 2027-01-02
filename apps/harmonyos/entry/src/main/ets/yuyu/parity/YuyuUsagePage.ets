import { ProviderBoard } from './ProviderBoard';
import type { ProviderRow } from './ProviderBoard';
import { ProviderCards } from './ProviderCards';
import { secondTab } from './UsageBalances';
import { UsagePicker } from './UsagePicker';
import { usageStyle } from './UsageStyle';
import { accountFamily, publishUsageNames, UsageNumbers, usageHarness } from './UsageNames';
import type { UsageAlias } from './UsageNames';
import { LengthMetrics } from '@kit.ArkUI';
import { i18n } from '@kit.LocalizationKit';
import { currentCryptoPrimitives, encodeHex, utf8Encode } from '@yuyu/kit';
import { GlassButton } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { UsageDashboard } from '../../components/UsageDashboard';
import { usageExport } from '../../components/UsageExport';
import type { UsageFile, UsageFileFormat } from '../../components/UsageExport';
import { UsageFilters } from '../../components/UsageFilters';
import { UsageFormat } from '../../components/UsageFormat';
import { UsageLimitsSection } from '../../components/UsageLimitsSection';
import { AgentMark } from '../../components/AgentMark';
import { common } from '@kit.AbilityKit';
import { subscriptionWebsite, openSubscriptionWebsite } from '../../components/UsageSubscriptionRow';
import type { SaveSubscription } from '../../state/UsageSubscriptions';
import { QuotaDrawer } from './QuotaDrawer';
import { QuotaCard } from './QuotaCard';
import { QuotaMap } from './QuotaMap';
import { QuotaBoard } from './QuotaBoard';
import type { QuotaItem, Rollup } from './QuotaBoard';
import { USAGE_TILE_MIN_HEIGHT, USAGE_TILE_PAD_H, usageTileInnerWidth } from './UsageTileModel';
import { UsageTileRings, UsageTileSpark } from './UsageTileParts';
import { UsageRows } from './UsageRows';
import { usageText } from '../../components/UsageFormat';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { effectiveUsageRange } from '../../state/UsageFeed';
import { usageLimitsFullestLine, usageLimitsWindowName } from '../../state/UsageLimitsFormat';
import { formattedPlanPercent, usageLimitsHeading } from '../../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsCard, UsageLimitsCards, UsageLimitsWindow } from '../../state/UsageLimitsModel';
import type { UsageHost, UsageMetric, UsageRange, UsageScope, UsageState } from '../../state/UsageTypes';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { scaledFont } from '../../theme/Typography';
import { usageFilterStrings } from '../../theme/UsageFilterStrings';
import { partsWords } from '../YuyuParityText';
import { emptyUsageBoard, focusFor, moveQuota, planWindows, usageAgentLinks, usageBoard } from './YuyuUsageModel';
import type { UsageAgentLink } from './YuyuUsageModel';
import type { QuotaSort, UsageBoard, UsageFocus, UsageInput, UsageIssue, UsageRecordActions, UsageRecordRow } from './YuyuUsageModel';
import { usageLastRead, usageWords } from './YuyuUsageText';
import type { UsageWords } from './YuyuUsageText';

const SORT_KEY = 'usage.quota.sort';
const ORDER_KEY = 'usage.quota.order';
PersistentStorage.persistProp(SORT_KEY, 'risk');
PersistentStorage.persistProp(ORDER_KEY, '');

const HIDE_KEY = 'usageHideAccountNames';
const NUMBER_KEY = 'usageAccountNumbers';
const BALANCE_KEY = 'usage.lastBalance';
PersistentStorage.persistProp(HIDE_KEY, false);
PersistentStorage.persistProp(NUMBER_KEY, '');
PersistentStorage.persistProp(BALANCE_KEY, false);

type UsageMenu = 'hosts' | 'sort' | 'windows' | 'export';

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
  @StorageLink(HIDE_KEY) @Watch('update') hidden: boolean = false;
  @StorageLink(NUMBER_KEY) numbers: string = '';
  @StorageLink(BALANCE_KEY) lastBalance: boolean = false;
  @State private scrolled: boolean = false;
  @State private widthVp: number = 390;
  @State private drawerKey: string = '';
  @State private readingKey: string = '';
  @State private planFailed: string = '';
  @State private heights: number[] = [];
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
  onOpenPlace: (key: string, host: string, agent: string) => void = () => {};
  onReadPlan: (key: string) => Promise<boolean> = async () => false;
  onSavePlan: SaveSubscription = async () => { throw new Error('Subscription unavailable'); };
  onOpenAgent: (link: UsageAgentLink) => void = () => {};
  onSpendReset: (card: UsageLimitsCard) => void = () => {};
  onOpenRecords: (hostId: string, action: 'logs' | 'clear') => void = () => {};
  @State private providers: ProviderBoard = new ProviderBoard();
  @Prop balanceBusy: boolean = false;
  @Prop @Watch('update') failedBalances: string[] = [];
  onBalances: (rows: ProviderRow[]) => void = () => {};
  onProviderSettings: (row: ProviderRow) => void = () => {};
  onProviderSite: (row: ProviderRow) => void = () => {};
  @Prop exporting: boolean = false;
  onExport: (file: UsageFile) => void = () => {};
  @StorageLink(SORT_KEY) @Watch('refreshTilePreview') sort: QuotaSort = 'risk';
  @StorageLink(ORDER_KEY) @Watch('refreshTilePreview') saved: string = '';
  @State private tileRings: QuotaItem[] = [];
  private previewQuota: QuotaBoard | undefined = undefined;
  private previewSort: QuotaSort = 'risk';
  private previewIds: Map<string, string> | undefined = undefined;
  private previewSaved: string = '';
  @State private board: UsageBoard = emptyUsageBoard();
  @State private hostId: string = '';
  @State private agent: string = '';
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
    this.stats = this.focus !== null && !this.openQuota;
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
    this.drawerKey = '';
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
    this.menuOpen = false;
    this.update();
  }

  private usage(): UsageState | null { return this.input ? this.input.usage : this.store.usage; }

  private failedHosts(): string[] { return this.input?.failedHosts ?? this.store.usageLimitsFailedHosts; }

  private lastLimits?: UsageLimitsCards;
  private quotaStamp: string = '';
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
    const input: UsageInput = this.input ?? {
      hosts: this.store.hosts.map((host): UsageHost =>
        ({ id: host.id, name: host.name, online: this.store.hostOnline(host.id) })),
      usage: this.store.usage, limits: this.store.usageLimits, limitHosts: this.store.usageLimitHosts,
      phase: this.store.usageLimitsPhase, busy: this.store.usageLimitsBusy,
      failedHosts: this.store.usageLimitsFailedHosts, actions: this.recordActions,
    };
    // Statistics requests carry forward the same immutable limits snapshot.
    const stamp = JSON.stringify([this.hostId, this.language, this.hidden, this.displayMode, Math.floor(this.now / 30000)]);
    const reuse = !!this.readInput && input.limits === this.lastLimits && stamp === this.quotaStamp;
    const previous = this.board;
    this.board = usageBoard(input, this.hostId, this.agent, this.now, this.metric, this.language, reuse ? previous : undefined);
    if (!reuse || previous.accounts !== this.board.accounts) this.buildQuota();
    this.lastLimits = this.board.accounts.length + this.board.balances.length === input.limits.cards.length ?
      input.limits : undefined;
    this.quotaStamp = stamp;
    const hosts = input.hosts.filter(h => !this.hostId || h.id === this.hostId);
    this.providers = new ProviderBoard(hosts, this.store.hostProvidersByHost, this.store.agentProvidersByHost,
      this.focus ? null : this.board.page, this.language, this.failedBalances, i18n.System.is24HourClock());
    const count = this.providers.cards.length + this.providers.none.length;
    const known = this.board.accounts.length > 0 || ((this.board.quota === 'ready' || this.board.quota === 'empty') &&
      !this.input?.busy && !this.failedHosts().length && (count > 0 || this.providers.loaded));
    this.lastBalance = secondTab(known ? this.board.accounts.length : null, count, this.lastBalance ? 'balance' : 'quota') === 'balance';
    this.attention = this.lastBalance ? this.providers.page.needs : this.quota.counts[1];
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
      this.refreshTilePreview();
      this.maskNames();
      if (!this.hidden && this.many() && this.sort === 'custom') this.applyFilter();
    } catch {
      if (generation === this.generation) this.orderError = true;
    }
  }

  private words(): UsageWords { return usageWords(this.language); }

  private cards(): UsageLimitsCard[] {
    return this.quota.list(this.sort, this.ids, this.saved).map(a => this.quota.items.get(a.id)!.card);
  }

  private canMove(): boolean {
    return this.sort === 'custom' && this.board.accounts.length > 1 &&
      this.board.accounts.every(card => this.ids.has(card.key));
  }

  private refreshTilePreview(): void {
    const sameCustom = this.sort !== 'custom' || (this.previewIds === this.ids && this.previewSaved === this.saved);
    if (this.previewQuota === this.quota && this.previewSort === this.sort && sameCustom) return;
    this.previewQuota = this.quota;
    this.previewSort = this.sort;
    this.previewIds = this.ids;
    this.previewSaved = this.saved;
    this.tileRings = this.quota.list(this.sort, this.ids, this.saved)
      .slice(0, 8)
      .map((account): QuotaItem => this.quota.items.get(account.id)!);
  }

  private move(from: number, to: number): void {
    if (!this.canMove()) return;
    this.saved = moveQuota(this.cards(), this.ids, this.saved, from, to);
    this.refreshTilePreview();
    if (this.many()) this.applyFilter();
  }

  private selectSort(sort: QuotaSort): void {
    if (sort === 'custom' && !this.saved && this.board.accounts.every(card => this.ids.has(card.key))) {
      this.saved = this.cards().map(card => this.ids.get(card.key) ?? '').join('\n');
    }
    this.sort = sort;
    this.refreshTilePreview();
    if (this.many()) this.applyFilter();
  }

  private selectHost(id: string): void {
    if (this.hostId === id) return;
    this.hostId = id;
    this.endSearch();
    this.selectAgent('');
    this.onSelectHost(id);
  }

  private selectAgent(id: string): void {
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
    if (this.searching) this.endSearch();
    this.stats = stats;
    this.scrolled = false;
    this.list.scrollEdge(Edge.Top);
  }

  private showStats(card: UsageLimitsCard): void {
    this.drawerKey = '';
    this.agent = '';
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
      const file = usageExport(page, this.metric, this.agent || null, this.board.names, format, Date.now(), this.hidden);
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
    return this.reading() ? name + ' · ' + projectStrings(this.language).readingDots : name;
  }

  private second(): string {
    if (this.lastBalance && this.providers.page.title.kind === 'keys') return this.t('Key quota', '密钥可用额度');
    return this.lastBalance ? this.words().balance() : this.words().quota;
  }

  private toggleNames(): void {
    this.hidden = !this.hidden;
    this.query = '';
    this.update();
  }

  private entries(): PopEntry[] {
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
    const button = utils.getRectangleById('usage-' + menu);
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
    Row({ space: BarSize.gap }) {
      GlassButton({ icon: 'back', label: stringsFor(this.language).back, palette: this.palette,
        isDark: this.isDark, onTap: this.onLeave });
      Column({ space: 2 }) {
        Text(stringsFor(this.language).tabUsage).fontWeight(FontWeight.Medium)
          .fontSize(scaledFont(TypeSize.navTitle, this.textSizeIndex)).fontColor(this.palette.ink);
        if (this.board.hosts.length > 0) {
          Row({ space: 4 }) {
            Text(this.hostTitle()).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex))
              .fontColor(this.palette.ink2).textAlign(TextAlign.Center).flexShrink(1);
            if (this.board.hosts.length > 1) {
              YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.ink2 });
            }
          }
        }
      }.layoutWeight(1).id('usage-hosts').constraintSize({ minHeight: BarSize.button })
      .justifyContent(FlexAlign.Center).accessibilityText(this.hostTitle())
      .onClick((): void => { if (this.board.hosts.length > 1) this.showMenu('hosts'); });
      GlassButton({ icon: this.hidden ? 'eye-off' : 'eye', label: this.words().hide(this.hidden),
        palette: this.palette, isDark: this.isDark, onTap: (): void => this.toggleNames() });
      GlassButton({ icon: 'refresh', label: this.words().again, palette: this.palette, isDark: this.isDark,
        usable: this.board.online && !this.reading(), onTap: (): void => this.refresh() });
    }.constraintSize({ minHeight: BarSize.top }).width('100%');
  }

  // Only the reading is a figure. An account name or a window label can contain digits too.
  private tileParts(stats: boolean): string[] {
    if (stats) {
      if (this.board.windowTotal !== null || this.board.month > 0) {
        const labels = usageFilterStrings(this.language);
        return [labels.today + ' · ', UsageFormat.figure(this.board.today, this.language), ' ' + labels.tokens];
      }
      return [this.words().status(this.board.stats, projectStrings(this.language).readingDots, this.words().empty)];
    }
    const line = this.quotaLine();
    if (this.attention) return ['', String(this.attention), line.slice(String(this.attention).length)];
    const window = this.board.fullest?.window;
    if (!window) return [line];
    const figure = formattedPlanPercent(window.percent, this.store.planLimitDisplayMode, window.reached);
    const at = line.lastIndexOf(figure);
    return at < 0 ? [line] : [line.slice(0, at), figure, line.slice(at + figure.length)];
  }

  private quotaLine(): string {
    if (!this.lastBalance && this.attention) return this.words().needsAttention(this.attention);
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

  private tileHasVisual(stats: boolean): boolean {
    return stats ? this.board.spark.length > 0 : !this.lastBalance && this.tileRings.length > 0;
  }

  @Builder
  private Tile(stats: boolean) {
    Column() {
      Column({ space: 8 }) {
        Row({ space: 6 }) {
          YuyuIcon({ icon: stats ? 'chart-line' : 'speed', iconSize: 18, tint: this.palette.ink2 });
          Text(stats ? this.words().stats : this.second()).fontColor(this.palette.ink2)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).layoutWeight(1);
        }.width('100%');
        if (!stats && this.lastBalance) {
          Text(this.providers.total || this.providers.heading).fontColor(this.palette.ink)
            .fontSize(scaledFont(TypeSize.title, this.textSizeIndex)).fontWeight(this.providers.total ? 600 : FontWeight.Medium)
            .fontFamily(this.providers.total ? usageNumberFont() : 'sans-serif')
            .letterSpacing(this.providers.total ? usageTracking(scaledFont(TypeSize.title, this.textSizeIndex)) : 0)
            .minFontSize(scaledFont(12, this.textSizeIndex)).maxFontSize(scaledFont(TypeSize.title, this.textSizeIndex))
            .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2);
        } else {
          Text() {
            ForEach(this.tileParts(stats), (part: string, index: number) => {
              if (index === 1) {
                Span(part).fontFamily(usageNumberFont()).fontWeight(600)
                  .letterSpacing(usageTracking(scaledFont(TypeSize.title, this.textSizeIndex)));
              } else {
                Span(part);
              }
            }, (part: string, index: number): string => index + ':' + part);
          }.fontColor(this.palette.ink)
            .fontSize(scaledFont(TypeSize.title, this.textSizeIndex)).fontWeight(FontWeight.Medium);
        }
        if (stats && (this.board.windowTotal !== null || this.board.month > 0)) {
          Text() {
            Span((this.board.windowTotal !== null ? this.words().thisWindow : this.words().month) + ' · ');
            Span(UsageFormat.figure(this.board.windowTotal ?? this.board.month, this.language))
              .fontFamily(usageNumberFont()).fontWeight(600).letterSpacing(usageTracking(scaledFont(TypeSize.facts, this.textSizeIndex)));
          }.fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
        } else if (!stats && this.lastBalance) {
          Text(this.providers.summary).fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
        } else if (!stats && this.quota.reasons.length) {
          Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
            ForEach(this.quota.reasons, (reason: string, index: number) => {
              Text(reason + (index + 1 < this.quota.reasons.length ? '\u00a0·' : ''))
                .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.small, this.textSizeIndex))
                .maxLines(1).flexShrink(0).margin({ right: index + 1 < this.quota.reasons.length ? 3 : 0 });
            }, (reason: string, index: number): string => this.quota.reasons.length + ':' + index + ':' + reason);
          }.width('100%');
        } else if (!stats && this.board.fullest?.card.readAt) {
          Text(this.quotaRead(this.board.fullest!.card))
            .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
        }
      }.alignItems(HorizontalAlign.Start).width('100%')
        .padding({ bottom: this.tileHasVisual(stats) ? 8 : 0 });
      if (stats && this.board.spark.length > 0) {
        UsageTileSpark({ values: this.board.spark, palette: this.palette });
      } else if (!stats && !this.lastBalance && this.tileRings.length > 0) {
        UsageTileRings({
          items: this.tileRings,
          total: this.quota.items.size,
          contentWidth: usageTileInnerWidth(this.widthVp, this.textSizeIndex),
          palette: this.palette,
          dark: this.isDark,
          step: this.textSizeIndex,
          language: this.language,
        });
      }
    }.alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.SpaceBetween)
    .padding({ top: 14, bottom: 12, left: USAGE_TILE_PAD_H, right: USAGE_TILE_PAD_H })
    .width(this.textSizeIndex > 3 ? '100%' : 'calc(50% - 4vp)')
    .flexGrow(this.textSizeIndex > 3 ? 0 : 1)
    .constraintSize({ minHeight: USAGE_TILE_MIN_HEIGHT })
    .backgroundColor(stats === this.stats ? this.palette.card : this.palette.subtle)
    .border({ color: stats === this.stats ? this.palette.control : this.palette.lineSubtle, width: 1 })
    .borderRadius(DrawerSize.groupRadius).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilitySelected(stats === this.stats).onClick((): void => this.changePart(stats));
  }

  @Builder
  private Tiles() {
    if (this.textSizeIndex > 3) {
      Column({ space: BarSize.gap }) {
        this.Tile(true);
        this.Tile(false);
      }.width('100%');
    } else {
      Flex({ alignItems: ItemAlign.Stretch, space: { main: LengthMetrics.vp(BarSize.gap) } }) {
        this.Tile(true);
        this.Tile(false);
      }.width('100%');
    }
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

  private showQuotaTools(): boolean {
    return (!this.many() && !this.lastBalance) || !this.board.online || !!this.failedHosts().length ||
      !!this.input?.missingLimits?.length;
  }

  @Builder
  private QuotaTools() {
    Column({ space: 8 }) {
      if (this.board.accounts.length && !this.many()) {
        Row({ space: 6 }) {
          Text(this.words().accounts(this.board.accounts.length)).fontColor(this.palette.ink2)
            .fontSize(scaledFont(13.5, this.textSizeIndex)).layoutWeight(1);
          this.SortMenu();
        }.width('100%').padding({ left: 4, right: 4 });
        if (this.sort === 'custom') {
          Text(this.orderError ? this.words().unavailable : this.words().drag)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(this.palette.ink2);
        }
      }
      if ((!this.lastBalance && !this.board.accounts.length && this.board.quota !== 'ready') || this.failedHosts().length || !this.board.online) {
        Text(this.failedHosts().length ?
          this.failedHosts().join(' · ') + ' · ' + this.words().failed : !this.board.online ? this.words().offline : this.quotaLine())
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
    if (this.drawerKey && !next.items.has(this.drawerKey)) this.drawerKey = '';
    if (next.changed || !this.quota.counts.length) this.quota = next;
    else return;
    this.refreshTilePreview();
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
    this.quota.layout(this.widthVp - 69, Math.round(scaledFont(32, this.textSizeIndex)));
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
      case 'ok': return this.t('Enough', '够用');
      case 'blank': return this.t('Pending', '没读到');
      case 'date': return this.t('Subscription dates', '订阅日期');
      default: return this.t('All', '全部');
    }
  }

  private applyFilter(): void {
    const rows = this.quota.rows(this.filter, this.query, this.family, this.slot,
      this.quota.list(this.sort, this.ids, this.saved), this.sort);
    const header = (r?: Rollup): boolean => !r || r.kind === 'heading' || r.kind === 'recovery' || r.id === 'date' && r.kind === 'bars';
    rows.forEach((row, i) => {
      row.first = header(rows[i - 1]) || header(row);
      row.last = header(rows[i + 1]) || header(row);
    });
    const keys = rows.map(row => JSON.stringify(row));
    rows.forEach((row, i) => {
      const prior = this.visibleRows[i];
      row.version = prior && prior.id === row.id && prior.kind === row.kind && prior.count === row.count &&
        prior.first === row.first && prior.last === row.last && prior.slot === row.slot &&
        prior.average === row.average && prior.agentId === row.agentId && prior.stamp === row.stamp &&
        prior.bars.join() === row.bars.join() ? prior.version : ++this.rowVersion;
    });
    this.visibleRows = rows;
    this.matches = rows.filter(row => row.kind === 'account' || row.kind === 'family').length;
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
    if (this.many() && !this.searching && this.scrolled) this.list.scrollToIndex(this.showQuotaTools() ? 4 : 3, !this.reduceMotion, ScrollAlign.START);
  }

  private endSearch(): void {
    this.searching = false;
    this.query = '';
    this.filter = '';
    this.family = '';
    this.slot = -1;
    if (this.many()) this.applyFilter();
  }

  private openDrawer(key: string): void {
    if (!this.quota.items.has(key)) return;
    this.drawerKey = key;
  }

  private async retryPlan(key: string): Promise<void> {
    if (!this.quota.items.has(key) || this.readingKey) return;
    this.readingKey = key;
    this.planFailed = '';
    try {
      if (!await this.onReadPlan(key)) this.planFailed = key;
    } catch {
      this.planFailed = key;
    } finally {
      this.readingKey = '';
    }
  }

  private accountAction(key: string): void {
    const item = this.quota.items.get(key);
    if (!item) return;
    const card = item.card;
    if (item.facts.attention === 'stopped' || (item.facts.attention === 'soon' && !card.limitsError && card.state !== 'failed')) {
      if (subscriptionWebsite(card.agentId)) {
        openSubscriptionWebsite(this.getUIContext().getHostContext() as common.UIAbilityContext, card.agentId, this.language);
      } else this.openDrawer(key);
      return;
    }
    const link = usageAgentLinks(this.input, this.hostId, key)[0];
    if (link) {
      this.drawerKey = '';
      this.onOpenAgent(link);
    } else if (card.loginRequired) {
      const place = card.places.find(p => p.connected && card.loginHosts?.includes(p.hostName)) ??
        card.places.find(p => p.connected);
      if (place) {
        this.drawerKey = '';
        this.onOpenPlace(key, place.hostId, place.agentId);
      } else this.openDrawer(key);
    } else void this.retryPlan(key);
  }

  @Builder
  private Drawer() {
    if (this.quota.items.has(this.drawerKey)) {
      QuotaDrawer({ item: this.quota.items.get(this.drawerKey)!, palette: this.palette, dark: this.isDark,
        language: this.language, step: this.textSizeIndex, left: this.store.planLimitDisplayMode === 'left',
        reduceMotion: this.reduceMotion,
        now: this.now, busy: !!this.readingKey || this.reading(), readFailed: this.planFailed === this.drawerKey,
        links: usageAgentLinks(this.input, this.hostId, this.drawerKey), onSave: this.onSavePlan,
        onClose: (): void => { this.drawerKey = ''; },
        onRefresh: (): void => { void this.retryPlan(this.drawerKey); },
        onStats: (): void => { if (this.quota.items.has(this.drawerKey)) this.showStats(this.card(this.drawerKey)); },
        onSettings: (host: string, agent: string): void => {
          this.onOpenPlace(this.drawerKey, host, agent);
          this.drawerKey = '';
        },
        onAction: (): void => this.accountAction(this.drawerKey),
        onLink: (link: UsageAgentLink): void => { this.drawerKey = ''; this.onOpenAgent(link); },
        onSpend: (card: UsageLimitsCard): void => {
          if (this.drawerKey !== card.key) return;
          this.drawerKey = '';
          this.onSpendReset(card);
        } });
    }
  }

  private drawerHeight(): number {
    const item = this.quota.items.get(this.drawerKey);
    const rows = item && !item.blocked && item.arcs.length ? Math.min(3, item.metric.windows.length) : 0;
    const plan = item && !item.blocked && item.card.subscription ? 1 : 0;
    const site = item && item.facts.attention !== 'stopped' && subscriptionWebsite(item.card.agentId) ? 1 : 0;
    return 266 + (rows ? 12 : 0) + (1 + rows + plan + site) * Math.max(50, scaledFont(44, this.textSizeIndex));
  }

  private matchHeight(key: string, height: number): void {
    const cols = this.columns();
    if (cols < 2) return;
    const row = Math.floor(this.cards().findIndex(c => c.key === key) / cols);
    if (row >= 0 && height > (this.heights[row] ?? 0) + 0.5) this.heights[row] = height;
  }

  private rowHeight(key: string): number {
    if (this.columns() < 2) return 0;
    return this.heights[Math.floor(this.cards().findIndex(c => c.key === key) / this.columns())] ?? 0;
  }

  @Builder
  private CurrentAccount(key: string) {
    if (this.quota.items.has(key)) {
      Column() {
        QuotaCard({ item: this.quota.items.get(key)!, palette: this.palette, language: this.language,
          dark: this.isDark, step: this.textSizeIndex, wide: this.widthVp >= 436,
          large: this.board.accounts.length <= 3, compact: this.many(), narrow: this.widthVp < 392,
          online: this.board.online && !this.reading() && !this.readingKey, onOpen: (): void => this.openDrawer(key),
          minHeight: this.rowHeight(key), onAction: (): void => this.accountAction(key) })
          .onSizeChange((_old, area): void => this.matchHeight(key, Number(area.height)));
        if (this.planFailed === key) {
          Text(this.words().failed).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(usageStyle(this.isDark).danger);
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
      }.width('100%').backgroundColor(this.isDark ? this.palette.card : this.palette.desk).borderRadius(this.many() ? 0 : 20)
        .onVisibleAreaChange([0], (visible: boolean): void => this.onVisibleCard(key, visible))
        .onDisAppear((): void => this.onVisibleCard(key, false));
    }
  }

  @Builder
  private SortMenu() {
    Row({ space: 5 }) {
      if (this.many()) {
        YuyuIcon({ icon: 'sort', iconSize: 15, tint: this.palette.ink2 });
      }
      Text(this.words().order(this.sort)).fontColor(this.palette.ink2).fontSize(scaledFont(14, this.textSizeIndex))
        .flexShrink(1);
      YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink2 });
    }.id('usage-sort').constraintSize({ minHeight: 19, maxWidth: '46%' })
      .responseRegion({ x: 0, y: -10, width: '100%', height: 42 })
      .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.words().order(this.sort))
      .onClick((): void => this.showMenu('sort'));
  }

  @Builder
  private StatusBar() {
    Column({ space: 4 }) {
      if (!this.searching) {
        UsagePicker({ labels: this.filters().map((kind: string): string => this.stateName(kind)), counts: this.quota.counts,
          index: this.filters().indexOf(this.filter), palette: this.palette, step: this.textSizeIndex, points: 14,
          dark: this.isDark, reduceMotion: this.reduceMotion, onPick: (i: number): void => this.choose(this.filters()[i]) });
      }
      if (this.slot >= 0 || this.family || this.filter === 'blank') {
        Text((this.family || this.stateName(this.filter)) + (this.slot < 0 ? '' : ' · ' + this.slotNames(this.filter)[this.slot]) + ' ×')
          .fontSize(14).fontColor(this.palette.ink).padding(8).onClick((): void => this.choose(''));
      }
      if (this.searching || this.filter && this.visibleRows[0]?.kind !== 'recovery' || !this.matches) {
        this.GroupTitle(this.searching ? this.t('Found', '找到') : this.stateName(this.filter), this.matches, true);
      }
    }.padding({ top: 1, bottom: 6 }).width('100%').backgroundColor(this.palette.app);
  }

  private slotNames(kind: string): string[] {
    if (kind === 'date') return this.language.startsWith('zh') ? ['已停', '3天内', '7天内', '30天内', '更晚', '没填'] :
      ['Past', '≤3 days', '≤7 days', '≤30 days', 'Later', 'Unknown'];
    return this.language.startsWith('zh') ? ['1小时内', '3小时内', '今天', '明天', '后天', '更晚'] :
      ['≤1h', '≤3h', 'Today', 'Tomorrow', 'In 2 days', 'Later'];
  }

  private recovery(slot: number): string {
    return this.language.startsWith('zh') ?
      ['1 小时内恢复', '1–3 小时恢复', '今天恢复', '明天恢复', '后天恢复', '更晚恢复'][slot] :
      ['Back within 1 hour', 'Back in 1–3 hours', 'Back today', 'Back tomorrow', 'Back in 2 days', 'Back later'][slot];
  }

  @Builder
  private GroupTitle(name: string, count: number, first: boolean) {
    Row({ space: 6 }) {
      Text(name).fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink).fontWeight(600).flexShrink(1);
      Text(String(count)).fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink3)
        .fontFamily(usageNumberFont()).fontWeight(600).letterSpacing(usageTracking(scaledFont(16, this.textSizeIndex)));
      Blank();
      if (first && !this.searching) {
        this.SortMenu();
      }
    }.width('100%').padding({ top: first ? 12 : 22, left: 4, right: 4, bottom: 8 });
  }

  @Builder
  private Histogram(row: Rollup) {
    Column({ space: 10 }) {
      Row() {
        Text(row.id === 'date' ? this.stateName('date') : this.t('When quota returns', '什么时候恢复'))
          .fontSize(scaledFont(row.id === 'date' ? 16 : 13, this.textSizeIndex))
          .fontColor(row.id === 'date' ? this.palette.ink : this.palette.ink3).fontWeight(row.id === 'date' ? 600 : 500);
        if (row.id === 'date') {
          Blank();
          Text(this.t('Renewals and expiries', '续费和到期')).fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3).flexShrink(1);
        }
      }.width('100%');
      Row() {
        ForEach(row.bars, (n: number, index: number) => {
          Column({ space: 4 }) {
            Text(String(n)).fontSize(scaledFont(15, this.textSizeIndex))
              .fontFamily(usageNumberFont()).fontWeight(600).letterSpacing(usageTracking(scaledFont(15, this.textSizeIndex)))
              .fontColor(row.id === 'date' && !index && n ?
                usageStyle(this.isDark).danger : this.palette.ink);
            Column() {
              Row().height(n ? Math.max(3, 42 * n / Math.max(1, ...row.bars)) : 0).width(24).borderRadius(4)
                .backgroundColor(row.id === 'date' && index === 5 ? usageStyle(this.isDark).gray :
                  row.id === 'date' && index === 0 ? usageStyle(this.isDark).rings[2] : usageStyle(this.isDark).rings[0])
                .opacity(row.id === 'date' && index === 0 ? 1 : 0.62);
            }.height(42).justifyContent(FlexAlign.End);
            Text(this.slotNames(row.id)[index]).fontSize(scaledFont(12, this.textSizeIndex))
              .textAlign(TextAlign.Center).fontColor(this.palette.ink3);
          }.layoutWeight(1).enabled(n > 0).accessibilityGroup(true)
            .onClick((): void => this.choose(row.id, '', index));
        }, (n: number, i: number): string => i + '/' + n);
      }.width('100%').alignItems(VerticalAlign.Top);
    }.padding(16).width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private GroupRow(row: Rollup) {
    if (row.kind === 'heading' || row.kind === 'recovery') {
      this.GroupTitle(row.slot === undefined ? this.stateName(row.id) : this.recovery(row.slot), row.count,
        row.version === this.visibleRows[0]?.version);
    } else {
      Column() {
        if (!row.first) {
          Divider().width('calc(100% - 32vp)').strokeWidth(0.5).color(usageStyle(this.isDark).line);
        }
        if (row.kind === 'account') {
          this.CurrentAccount(row.id);
        } else if (row.kind === 'bars') {
          this.Histogram(row);
        } else if (row.kind === 'more') {
          Row({ space: 5 }) {
            Text(this.t('See all ' + row.count, '看全部 ' + row.count + ' 个'))
              .fontSize(scaledFont(13.5, this.textSizeIndex)).fontColor(this.palette.ink3);
            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.ink3 });
          }.width('100%').constraintSize({ minHeight: 44 }).justifyContent(FlexAlign.Center)
            .accessibilityGroup(true).onClick((): void => this.choose(row.id));
        } else {
          Row({ space: 10 }) {
            AgentMark({ agentId: row.agentId ?? '', agentName: row.id, markSize: 22, isDark: this.isDark, ink: this.palette.ink });
            Column({ space: 1 }) {
              Text(row.id).fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink).fontWeight(600);
              Text() {
                Span(String(row.count)).fontFamily(usageNumberFont()).fontWeight(600)
                  .letterSpacing(usageTracking(scaledFont(13, this.textSizeIndex)));
                Span(this.t(row.count === 1 ? ' account' : ' accounts', ' 个'));
                if (row.average != null) {
                  Span(this.t(' · Average ', ' · 平均用了 '));
                  Span(row.average + '%').fontFamily(usageNumberFont()).fontWeight(600)
                    .letterSpacing(usageTracking(scaledFont(13, this.textSizeIndex)));
                }
              }.fontColor(this.palette.ink3).fontSize(scaledFont(13, this.textSizeIndex));
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink3 });
          }.width('100%').padding({ left: 16, right: 16, top: 9, bottom: 9 }).constraintSize({ minHeight: 66 })
            .accessibilityGroup(true).onClick((): void => this.choose('ok', row.id));
        }
      }.width('100%').backgroundColor(this.isDark ? this.palette.card : this.palette.desk)
        .borderRadius({ topLeft: row.first ? 20 : 0, topRight: row.first ? 20 : 0,
          bottomLeft: row.last ? 20 : 0, bottomRight: row.last ? 20 : 0 }).clip(true)
        .margin({ top: row.kind === 'bars' && row.id === 'date' ? 18 : 0 });
    }
  }

  @Builder
  private Providers() {
    Column({ space: 8 }) {
      if (!this.lastBalance && (this.providers.cards.length || this.providers.none.length ||
        this.board.external.length || this.board.balances.length)) {
        Row({ space: 8 }) {
          Text(this.words().providers).fontColor(this.palette.ink).fontWeight(600).fontSize(scaledFont(16, this.textSizeIndex));
          Blank();
          Text(this.t('Pay as you go', '按用量付费')).fontColor(this.palette.ink3).fontSize(scaledFont(12.5, this.textSizeIndex));
        }.width('100%').padding({ left: 4, right: 4, top: 12 });
      }
      if (this.providers.cards.length || this.providers.none.length) {
        ProviderCards({ board: this.providers, palette: this.palette, language: this.language, dark: this.isDark,
          step: this.textSizeIndex, widthVp: this.widthVp, now: this.now, mixed: !this.lastBalance, reading: this.balanceBusy,
          onRead: (item: ProviderRow): void => this.onBalances([item]), onEdit: this.onProviderSettings,
          onWebsite: this.onProviderSite, onStats: (): void => {
            this.metric = 'cost';
            this.selectAgent('');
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

  @Builder
  private Records(row: UsageRecordRow) {
    Column() {
      if (row.logs) {
        Text(this.words().logs + ' · ' + row.name).fontColor(this.palette.control)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).padding(10)
          .constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onOpenRecords(row.hostId, 'logs'));
      }
      if (row.clear) {
        Text(this.words().clear + ' · ' + row.name).fontColor(this.palette.dangerStrong)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).padding(10)
          .constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onOpenRecords(row.hostId, 'clear'));
      }
    }.alignItems(HorizontalAlign.Start).width('100%').backgroundColor(this.palette.card)
    .borderRadius(DrawerSize.groupRadius);
  }

  @Builder
  private StatsTools() {
    UsageFilters({ palette: this.palette, language: this.language, isDark: this.isDark,
      textSizeIndex: this.textSizeIndex, range: effectiveUsageRange(this.usage()!.range, this.board.page), scope: this.usage()!.scope,
      metric: this.metric, agentId: this.agent, hostId: this.hostId, hosts: this.board.hosts,
      agents: this.board.agents, allHostsValue: this.board.allHostsValue, allAgentsValue: this.board.allAgentsValue,
      onOpenFilters: this.onOpenFilters, firstUsage: this.board.page?.summary.first ?? null,
      firstWeekday: this.board.page?.calendar.firstWeekday ?? 0, usedDays: this.board.usedDays,
      fromComputer: this.usage()?.status?.fromComputer === true,
      onHostChange: (id: string): void => this.selectHost(id),
      onAgentChange: (id: string): void => this.selectAgent(id),
      onRangeChange: (range: UsageRange): void => this.selectRange(range),
      onMetricChange: (metric: UsageMetric): void => { this.metric = metric; this.update(); },
      onScopeChange: this.onScopeChange, onReset: (): void => {
        this.selectHost('');
        this.selectAgent('');
        this.metric = 'tokens';
        this.update();
        this.onScopeChange('computer');
      } });
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
      if (this.focus) {
        Text((this.hidden && this.focused() ? this.heading(this.focused()!) : this.focused()?.name ?? this.words().quota) + ' ×')
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink)
          .padding(10).constraintSize({ minHeight: BarSize.button }).backgroundColor(this.palette.subtle)
          .borderRadius(16).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(usageFilterStrings(this.language).reset + ' · ' + this.words().quota)
          .onClick((): void => this.selectAgent(''));
      }
      if (this.windows().length || this.focus?.window) {
        Text(this.focus?.window ? usageLimitsWindowName(this.focus!.window!, this.language) : this.words().window)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.control)
          .padding(10).constraintSize({ minHeight: BarSize.button }).id('usage-windows')
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.showMenu('windows'));
      }
      if (this.board.stats === 'ready' && !this.board.page?.provisional) {
        Text(this.words().export).fontColor(this.palette.control)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).id('usage-export')
          .enabled(!this.exporting).opacity(this.exporting ? 0.5 : 1)
          .padding(10).constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.showMenu('export'));
      }
    }.width('100%');
  }

  private dashboardNames(): Record<string, string> {
    const names: Record<string, string> = {};
    if (this.hidden) {
      for (const agent of this.board.agents) names[agent.id] = agent.name;
    }
    return names;
  }

  @Builder
  private Statistics() {
    Column({ space: 10 }) {
      if (this.usage()) {
        this.StatsTools();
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
        UsageDashboard({ loading: this.usage()?.loading === true, page: this.board.page!, metric: this.metric, agentId: this.agent || null,
          agentNames: this.dashboardNames(), agentOrder: Array.from(this.board.names.keys()), palette: this.palette,
          language: this.language, textSizeIndex: this.textSizeIndex });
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
      ForEach(this.board.records, (row: UsageRecordRow) => {
        this.Records(row);
      });
    }.alignItems(HorizontalAlign.Start).width('100%');
  }

  @Builder
  private Content() {
    Column({ space: BarSize.gap }) {
      if (this.searching) {
        Row({ space: 10 }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'search', iconSize: 18, tint: this.palette.ink3 });
            TextInput({ text: this.query, placeholder: this.words().search(this.board.accounts.length) })
              .layoutWeight(1).placeholderColor(this.palette.ink3).defaultFocus(true).backgroundColor(Color.Transparent)
              .padding(0).fontSize(scaledFont(15.5, this.textSizeIndex)).cancelButton({ style: CancelButtonStyle.INPUT })
              .fontColor(this.palette.ink).onChange((value: string): void => {
                this.query = value;
                this.applyFilter();
                this.list.scrollEdge(Edge.Top);
              });
          }.layoutWeight(1).height(42).padding({ left: 12, right: 10 }).borderRadius(21)
            .backgroundColor(usageStyle(this.isDark).rail);
          Text(this.words().cancel).fontSize(15).fontColor(usageStyle(this.isDark).blue)
            .onClick((): void => this.endSearch());
        }.width('100%').height(BarSize.top);
      } else {
        this.Header();
      }
      List({ space: this.stats ? 12 : 10, scroller: this.list }) {
        if (!this.board.hosts.length) {
          ListItem() {
            Column({ space: 8 }) {
              Text(this.words().noHost).fontSize(scaledFont(TypeSize.title, this.textSizeIndex)).fontColor(this.palette.ink);
              Text(this.words().add).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink2);
            }.width('100%').padding(16);
          }
        } else {
          if (this.stats || this.many() && !this.searching) {
            ListItem() { this.Tiles(); }.padding({ bottom: this.stats ? 0 : 4 })
          } else if (!this.searching) {
            ListItemGroup({ header: this.Tiles() }) {}.padding({ bottom: 4 })
          }
          if (this.stats) {
            ListItem() { this.Statistics(); }
          } else {
            if (!this.searching && this.showQuotaTools()) {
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
                  }.padding({ left: 12, right: 12 }).height(38).width('100%').borderRadius(13).backgroundColor(usageStyle(this.isDark).rail)
                    .onClick((): void => { this.searching = true; this.choose(''); this.list.scrollEdge(Edge.Top); });
                }
                ListItem() {
                  QuotaMap({ left: this.store.planLimitDisplayMode === 'left', read: (): QuotaBoard => this.quota, revision: this.quotaRevision, filter: this.filter,
                    palette: this.palette, step: this.textSizeIndex, dark: this.isDark, language: this.language,
                    onOpen: (id: string): void => { this.openDrawer(id); } });
                }
              }
              ListItemGroup({ header: this.StatusBar(), space: 0 }) {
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
        .sticky(this.many() && !this.stats ? StickyStyle.Header : StickyStyle.None)
        .onScrollIndex((first: number): void => { this.scrolled = first > 0; });
    }.width('100%').height('100%').constraintSize({ maxWidth: 760 })
    .padding({ left: BarSize.edge, right: BarSize.edge })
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
      .onSizeChange((_old, area): void => { this.widthVp = Math.min(760, Number(area.width)); this.heights = []; this.layoutMap(); this.menuOpen = false; });
    }.width('100%').height('100%').backgroundColor(this.stats ? this.palette.desk : this.palette.app)
    .bindSheet(this.drawerKey.length > 0, this.Drawer, { height: this.drawerHeight(),
      detents: [this.drawerHeight(), SheetSize.LARGE], showClose: false, dragBar: false,
      backgroundColor: Color.Transparent, onDisappear: (): void => { this.drawerKey = ''; } })
    .padding({ top: this.topInset, bottom: this.bottomInset });
  }
}
