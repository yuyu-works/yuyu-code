import { currentCryptoPrimitives, encodeHex, utf8Encode } from '@yuyu/kit';
import { GlassButton } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { UsageDashboard } from '../../components/UsageDashboard';
import { usageExport } from '../../components/UsageExport';
import type { UsageFile, UsageFileFormat } from '../../components/UsageExport';
import { UsageFilters } from '../../components/UsageFilters';
import type { UsageFilterOption } from '../../components/UsageFilterState';
import { UsageFormat } from '../../components/UsageFormat';
import { UsageLimitsSection } from '../../components/UsageLimitsSection';
import { UsageSubscriptionRow } from '../../components/UsageSubscriptionRow';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { effectiveUsageRange } from '../../state/UsageFeed';
import { usageLimitsFullestLine, usageLimitsReadAt, usageLimitsWindowName } from '../../state/UsageLimitsFormat';
import { usageLimitsHeading, usageLimitsSpendable } from '../../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsCard, UsageLimitsWindow } from '../../state/UsageLimitsModel';
import type { UsageHost, UsageMetric, UsageRange, UsageScope, UsageState } from '../../state/UsageTypes';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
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
import type { QuotaSort, UsageBoard, UsageFocus, UsageInput, UsageIssue, UsageRecordActions, UsageRecordRow } from './YuyuUsageModel';
import { usageWords } from './YuyuUsageText';
import type { UsageWords } from './YuyuUsageText';

const SORT_KEY = 'usage.quota.sort';
const ORDER_KEY = 'usage.quota.order';
PersistentStorage.persistProp(SORT_KEY, 'risk');
PersistentStorage.persistProp(ORDER_KEY, '');

type UsageMenu = 'hosts' | 'sort' | 'windows' | 'export';

@Component
export struct YuyuUsagePage {
  @ObjectLink @Watch('update') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('hostChanged') initialHostId: string = '';
  @Prop statsAgentId: string = '';
  @Prop @Watch('update') input: UsageInput | null = null;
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
  onOpenCard: (card: UsageLimitsCard) => void = () => {};
  onOpenAgent: (link: UsageAgentLink) => void = () => {};
  onSpendReset: (card: UsageLimitsCard) => void = () => {};
  onOpenRecords: (hostId: string, action: 'logs' | 'clear') => void = () => {};
  @Prop exporting: boolean = false;
  onExport: (file: UsageFile) => void = () => {};
  @StorageLink(SORT_KEY) sort: QuotaSort = 'risk';
  @StorageLink(ORDER_KEY) saved: string = '';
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
  @State private tileStatsHeight: number = 0;
  @State private tileQuotaHeight: number = 0;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menu: UsageMenu = 'hosts';
  private list: Scroller = new Scroller();
  private clock: number = -1;
  private generation: number = 0;
  private pendingKeys: string[] = [];

  aboutToAppear(): void {
    this.hostId = this.initialHostId;
    this.agent = this.statsAgentId;
    this.stats = this.agent.length > 0;
    this.update();
    this.clock = setInterval((): void => { this.update(); }, 30000);
  }

  aboutToDisappear(): void {
    clearInterval(this.clock);
    this.generation++;
    this.pendingKeys = [];
  }

  private hostChanged(): void {
    if (this.hostId === this.initialHostId) return;
    this.hostId = this.initialHostId;
    this.agent = '';
    this.menuOpen = false;
    this.update();
  }

  private usage(): UsageState | null { return this.input ? this.input.usage : this.store.usage; }

  private failedHosts(): string[] { return this.input?.failedHosts ?? this.store.usageLimitsFailedHosts; }

  private update(): void {
    this.now = Date.now();
    this.board = usageBoard(this.input ?? {
      hosts: this.store.hosts.map((host): UsageHost =>
        ({ id: host.id, name: host.name, online: this.store.hostOnline(host.id) })),
      usage: this.store.usage, limits: this.store.usageLimits, limitHosts: this.store.usageLimitHosts,
      phase: this.store.usageLimitsPhase, busy: this.store.usageLimitsBusy,
      failedHosts: this.store.usageLimitsFailedHosts, actions: this.recordActions,
    }, this.hostId, this.agent, this.now, this.metric, this.language);
    const keys = this.board.accounts.map(card => card.key);
    if (keys.length !== this.pendingKeys.length || keys.some((key, i) => key !== this.pendingKeys[i])) {
      this.pendingKeys = keys;
      void this.prepareOrder(keys, ++this.generation);
    }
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
      this.ids = ids;
    } catch {
      if (generation === this.generation) this.orderError = true;
    }
  }

  private words(): UsageWords { return usageWords(this.language); }

  private cards(): UsageLimitsCard[] {
    return orderedQuota(this.board.accounts, this.sort, this.ids, this.saved, this.now);
  }

  private canMove(): boolean {
    return this.sort === 'custom' && this.board.accounts.length > 1 &&
      this.board.accounts.every(card => this.ids.has(card.key));
  }

  private move(from: number, to: number): void {
    if (this.canMove()) this.saved = moveQuota(this.cards(), this.ids, this.saved, from, to);
  }

  private selectSort(sort: QuotaSort): void {
    if (sort === 'custom' && !this.saved && this.board.accounts.every(card => this.ids.has(card.key))) {
      this.saved = this.cards().map(card => this.ids.get(card.key) ?? '').join('\n');
    }
    this.sort = sort;
  }

  private selectHost(id: string): void {
    if (this.hostId === id) return;
    this.hostId = id;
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
    this.stats = stats;
    this.list.scrollEdge(Edge.Top);
  }

  private showStats(card: UsageLimitsCard): void {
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
    if (this.exporting || !page || this.board.stats !== 'ready') return;
    this.exportError = false;
    try {
      const file = usageExport(page, this.metric, this.agent || null, this.board.names, format);
      if (file) this.onExport(file);
      else this.exportError = true;
    } catch {
      this.exportError = true;
    }
  }

  private reading(): boolean {
    return (this.input?.busy ?? this.store.usageLimitsBusy) || this.usage()?.loading === true;
  }

  private refresh(): void {
    if (this.board.online && !this.reading()) this.onRefresh(this.hostId);
  }

  private hostTitle(): string {
    const name = this.board.hosts.length === 1 ? this.board.hosts[0].name :
      this.board.hosts.find(host => host.id === this.hostId)?.name ?? stringsFor(this.language).allComputers;
    return this.reading() ? name + ' · ' + projectStrings(this.language).readingDots : name;
  }

  private entries(): PopEntry[] {
    if (this.menu === 'export') {
      return [PopEntry.row('CSV', 'download', (): void => this.share('csv')),
        PopEntry.row('JSON', 'download', (): void => this.share('json'))];
    }
    if (this.menu === 'sort') {
      const sorts: QuotaSort[] = ['risk', 'reset', 'name', 'custom'];
      return sorts.map((sort: QuotaSort): PopEntry => PopEntry.row(this.words().order(sort),
        sort === 'custom' ? 'drag' : sort === 'name' ? 'user' : sort === 'risk' ? 'alert' : 'clock',
        (): void => this.selectSort(sort)).checked(this.sort === sort));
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
      GlassButton({ icon: 'refresh', label: this.words().again, palette: this.palette, isDark: this.isDark,
        usable: this.board.online && !this.reading(), onTap: (): void => this.refresh() });
    }.constraintSize({ minHeight: BarSize.top }).width('100%').padding({ left: BarSize.edge, right: BarSize.edge });
  }

  private statsLine(): string {
    if (this.board.windowTotal !== null || this.board.month > 0) {
      return usageFilterStrings(this.language).today + ' · ' + UsageFormat.figure(this.board.today, this.language) +
        ' ' + usageFilterStrings(this.language).tokens;
    }
    return this.words().status(this.board.stats, projectStrings(this.language).readingDots, this.words().empty);
  }

  private quotaLine(): string {
    if (this.board.fullest) {
      return usageLimitsFullestLine(this.board.fullest, this.language, this.store.planLimitDisplayMode);
    }
    return this.words().status(this.board.quota, projectStrings(this.language).readingDots,
      this.board.accounts.length ? this.board.accounts[0].name :
      this.board.external[0]?.title ?? this.board.balances[0]?.name ??
      (this.board.unreported.length ? this.words().unreported : this.words().noPlan));
  }

  private tileMinHeight(): number {
    if (this.textSizeIndex > 3) return 0;
    const tallest = Math.max(this.tileStatsHeight, this.tileQuotaHeight);
    return tallest > 0 ? tallest + 28 : 0;
  }

  private recordTileHeight(stats: boolean, height: number): void {
    if (!(height > 0)) return;
    if (stats) {
      if (Math.abs(height - this.tileStatsHeight) > 0.5) this.tileStatsHeight = height;
    } else if (Math.abs(height - this.tileQuotaHeight) > 0.5) {
      this.tileQuotaHeight = height;
    }
  }

  @Builder
  private Tile(stats: boolean) {
    Column() {
      Column({ space: 8 }) {
        Row({ space: 6 }) {
          YuyuIcon({ icon: stats ? 'chart-line' : 'speed', iconSize: 18, tint: this.palette.ink2 });
          Text(stats ? this.words().stats : this.words().quota).fontColor(this.palette.ink2)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).layoutWeight(1);
        }.width('100%');
        Text(stats ? this.statsLine() : this.quotaLine()).fontColor(this.palette.ink)
          .fontSize(scaledFont(TypeSize.title, this.textSizeIndex)).fontWeight(FontWeight.Medium);
        if (stats && (this.board.windowTotal !== null || this.board.month > 0)) {
          Text((this.board.windowTotal !== null ? this.words().thisWindow : this.words().month) + ' · ' +
            UsageFormat.figure(this.board.windowTotal ?? this.board.month, this.language))
            .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
        } else if (!stats && this.board.fullest?.card.readAt) {
          Text(this.words().cached + ' ' + usageLimitsReadAt(this.board.fullest!.card.readAt!, this.now, this.language))
            .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
        }
      }
      .alignItems(HorizontalAlign.Start).width('100%')
      .onAreaChange((_old: Area, area: Area): void => {
        this.recordTileHeight(stats, Number(area.height));
      });
    }
    .alignItems(HorizontalAlign.Start).padding(14).width('100%')
    .constraintSize({ minHeight: this.tileMinHeight() })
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
      Row({ space: BarSize.gap }) {
        Column() { this.Tile(true); }.layoutWeight(1);
        Column() { this.Tile(false); }.layoutWeight(1);
      }.width('100%').alignItems(VerticalAlign.Top);
    }
  }

  @Builder
  private Mode(mode: PlanLimitDisplayMode) {
    Text(mode === 'used' ? stringsFor(this.language).planLimitUsed : stringsFor(this.language).planLimitLeft)
      .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink)
      .padding(10).constraintSize({ minHeight: BarSize.button })
      .backgroundColor(this.store.planLimitDisplayMode === mode ? this.palette.card : this.palette.subtle)
      .borderRadius(14).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilitySelected(this.store.planLimitDisplayMode === mode)
      .onClick((): void => this.onDisplayModeChange(mode));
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
      if (this.board.accounts.length) {
        Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
          Row() {
            this.Mode('used');
            this.Mode('left');
          }
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'sort', iconSize: 18, tint: this.palette.ink2 });
            Text(this.words().order(this.sort)).fontColor(this.palette.ink)
              .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).flexShrink(1);
          }.id('usage-sort').constraintSize({ minHeight: BarSize.button })
          .accessibilityText(this.words().order(this.sort)).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.showMenu('sort'));
        }.width('100%');
        if (this.sort === 'custom') {
          Text(this.orderError ? this.words().unavailable : this.words().drag)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(this.palette.ink2);
        }
      }
      if (this.board.quota !== 'ready' || this.failedHosts().length) {
        Text(this.failedHosts().length ?
          this.failedHosts().join(' · ') + ' · ' + this.words().failed : this.quotaLine())
          .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
      }
      if (this.board.quota === 'empty') {
        this.AgentLinks('');
      }
      ForEach(this.input?.missingLimits ?? [], (name: string) => {
        Text(name + ' · ' + this.words().unsupported)
          .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
      });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  private card(key: string): UsageLimitsCard {
    return this.board.accounts.find(card => card.key === key)!;
  }

  private moveAccount(key: string, by: number): void {
    const index = this.cards().findIndex(card => card.key === key);
    if (index >= 0) this.move(index, index + by);
  }

  @Builder
  private CurrentAccount(key: string) {
    if (this.board.accounts.some(card => card.key === key)) {
      Column() {
        UsageSubscriptionRow({ card: this.card(key), heading: usageLimitsHeading(this.card(key), this.board.accounts),
          palette: this.palette, language: this.language, isDark: this.isDark, textSizeIndex: this.textSizeIndex,
          displayMode: this.store.planLimitDisplayMode, now: this.now, onOpen: (): void => this.onOpenCard(this.card(key)) });
        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
          this.AgentLinks(key);
          Text(this.words().stats).fontColor(this.palette.control)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).padding(10)
            .constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => this.showStats(this.card(key)));
          if (this.card(key).resets?.connected && usageLimitsSpendable(this.card(key).resets!, this.now)) {
            Text(this.words().spend).fontColor(this.palette.control)
              .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).padding(10)
              .constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick((): void => this.onSpendReset(this.card(key)));
          }
          if (this.canMove()) {
            GlassButton({ icon: 'arrow-up', label: projectStrings(this.language).moveUp, usable: this.cards()[0]?.key !== key,
              palette: this.palette, isDark: this.isDark, onTap: (): void => this.moveAccount(key, -1) });
            GlassButton({ icon: 'arrow-down', label: projectStrings(this.language).moveDown,
              usable: this.cards()[this.board.accounts.length - 1]?.key !== key, palette: this.palette, isDark: this.isDark,
              onTap: (): void => this.moveAccount(key, 1) });
          }
        }.width('100%').padding({ left: 4, right: 4, bottom: 6 });
      }.width('100%').backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius);
    }
  }

  @Builder
  private Providers() {
    Column({ space: 8 }) {
      if (this.board.external.length || this.board.balances.length) {
        Text(this.words().providers).fontColor(this.palette.ink).fontWeight(FontWeight.Medium)
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex));
        UsageLimitsSection({ external: this.board.external, cards: this.board.balances,
          unreported: this.board.unreported, palette: this.palette, language: this.language,
          textSizeIndex: this.textSizeIndex, isDark: this.isDark, now: this.now,
          displayMode: this.store.planLimitDisplayMode, onDisplayModeChange: this.onDisplayModeChange,
          onOpenCard: this.onOpenCard, onSpendReset: this.onSpendReset });
      } else if (this.board.unreported.length) {
        Text(this.words().unreported + ' · ' + this.board.unreported.map(agent => agent.name).join(', '))
          .fontColor(this.palette.ink2).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
      }
    }.alignItems(HorizontalAlign.Start).width('100%');
  }

  private issueText(issue: UsageIssue): string {
    const state = issue.phase === 'offline' ? usageFilterStrings(this.language).offline :
      issue.phase === 'unsupported' ? this.words().unsupported :
      issue.phase === 'failed' ? this.words().failed : projectStrings(this.language).readingDots;
    return issue.name + ' · ' + state + (issue.readAt === null ? '' :
      ' · ' + this.words().cached + ' ' + usageLimitsReadAt(issue.readAt, this.now, this.language));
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
        Text((this.focused()?.name ?? this.words().quota) + ' ×')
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
      if (this.board.stats === 'ready') {
        Text(this.words().export).fontColor(this.palette.control)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).id('usage-export')
          .enabled(!this.exporting).opacity(this.exporting ? 0.5 : 1)
          .padding(10).constraintSize({ minHeight: BarSize.button }).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.showMenu('export'));
      }
    }.width('100%');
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
        UsageDashboard({ page: this.board.page!, metric: this.metric, agentId: this.agent || null,
          agentOrder: Array.from(this.board.names.keys()), palette: this.palette,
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
      this.Header();
      List({ space: 12, scroller: this.list }) {
        if (!this.board.hosts.length) {
          ListItem() {
            Column({ space: 8 }) {
              Text(this.words().noHost).fontSize(scaledFont(TypeSize.title, this.textSizeIndex)).fontColor(this.palette.ink);
              Text(this.words().add).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink2);
            }.width('100%').padding(16);
          }
        } else {
          ListItem() { this.Tiles(); }
          if (this.stats) {
            ListItem() { this.Statistics(); }
          } else {
            ListItem() { this.QuotaTools(); }
            if (this.canMove()) {
              ForEach(this.cards(), (card: UsageLimitsCard) => {
                ListItem() { this.CurrentAccount(card.key); }
              }, (card: UsageLimitsCard): string => card.key)
                .onMove((from: number, to: number): void => this.move(from, to));
            } else {
              ForEach(this.cards(), (card: UsageLimitsCard) => {
                ListItem() { this.CurrentAccount(card.key); }
              }, (card: UsageLimitsCard): string => card.key);
            }
            ListItem() { this.Providers(); }
          }
        }
      }.width('100%').layoutWeight(1).scrollBar(BarState.Off)
      .padding({ left: BarSize.edge, right: BarSize.edge })
      .contentEndOffset(this.bottomInset + 24);
    }.width('100%').height('100%').constraintSize({ maxWidth: 760 })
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
      .onSizeChange((): void => { this.menuOpen = false; });
    }.width('100%').height('100%').backgroundColor(this.palette.desk)
    .padding({ top: this.topInset });
  }
}
