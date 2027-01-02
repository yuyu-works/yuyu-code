import type { ThemePalette } from '../theme/Palette';
import { usageNumberFont, usageTracking } from '../theme/UsageNumbers';
import { scaledFont } from '../theme/Typography';
import { projectStrings } from '../theme/ProjectStrings';
import { emptyParts, partsTotal } from '../state/UsageTypes';
import type { DayRange, UsageCurrency, UsageMetric, UsagePage, UsageScope } from '../state/UsageTypes';
import { UsageBarChart, UsageDonut, UsageHeatmap, usageChartColors } from './UsageCharts';
import { UsageFormat, usageText } from './UsageFormat';
import { YuyuIcon } from './YuyuIcon';
import { usageActivity, usageBreakdown, usageBusiestHours, usageDayTotals, usageFigures,
  usageHourValues, usageKind, usagePageClock, usageSeries, usageTrend } from './UsageStats';
import type { UsageActivity, UsageBreakdownRow, UsageDayTotal, UsageFigures, UsageGrouping,
  UsageKind, UsageTrend, UsageTrendBar } from './UsageStats';

interface UsagePickedAgentShare {
  id: string;
  name: string;
  share: string;
  color: string;
}

interface UsageTokenPart { name: string; value: number; color: string; }

@Component
struct UsageCardHeader {
  @Prop title: string;
  @Prop note: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;

  build() {
    if (this.textSizeIndex > 3) {
      Column({ space: 4 }) {
        Text(this.title).fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink)
          .wordBreak(WordBreak.BREAK_WORD);
        if (this.note !== '') {
          Text(this.note).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
            .wordBreak(WordBreak.BREAK_WORD).width('100%');
        }
      }.width('100%').alignItems(HorizontalAlign.Start);
    } else {
      Row({ space: 8 }) {
        Text(this.title).fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
        Blank().layoutWeight(1);
        Text(this.note).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
      }.width('100%');
    }
  }
}

@Component
struct UsageStat {
  @Prop value: string;
  @Prop label: string;
  @Prop note: string = '';
  @Prop large: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;

  build() {
    Column({ space: 1 }) {
      Text(this.value).fontSize(scaledFont(this.large ? 22 : 15, this.textSizeIndex)).fontWeight(600)
        .fontFamily(usageNumberFont(this.value)).letterSpacing(usageTracking(scaledFont(this.large ? 22 : 15, this.textSizeIndex), this.value))
        .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      Text(this.label).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      if (this.note !== '') {
        Text(this.note).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
          .minFontSize(scaledFont(10.5, this.textSizeIndex)).maxFontSize(scaledFont(12.5, this.textSizeIndex))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }.width('100%').alignItems(HorizontalAlign.Start).accessibilityGroup(true);
  }
}

@Component
struct UsageLegendRow {
  @Prop color: string;
  @Prop name: string;
  @Prop value: string;
  @Prop share: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;

  build() {
    Row({ space: 5 }) {
      Rect().width(8).height(8).radius(2.5).fill(this.color);
      if (this.textSizeIndex > 3) {
        Text(this.name).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2)
          .wordBreak(WordBreak.BREAK_WORD).layoutWeight(1);
      } else {
        Text(this.name).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
      }
      Text(this.value).fontSize(scaledFont(12.5, this.textSizeIndex)).fontWeight(600)
        .fontFamily(usageNumberFont(this.value)).letterSpacing(usageTracking(scaledFont(12.5, this.textSizeIndex), this.value))
        .fontColor(this.palette.ink).maxLines(1).flexShrink(0);
      if (this.share !== '') {
        Text(this.share).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3)
          .fontFamily(usageNumberFont()).fontWeight(600).letterSpacing(usageTracking(scaledFont(12, this.textSizeIndex)))
          .width(this.textSizeIndex > 3 ? 48 : 32).textAlign(TextAlign.End).maxLines(1).flexShrink(0);
      }
    }.width('100%').alignItems(VerticalAlign.Center).accessibilityGroup(true);
  }
}

@Component
export struct UsageDashboard {
  @Prop @Watch('refresh') page: UsagePage;
  @Prop palette: ThemePalette;
  @Prop @Watch('refresh') metric: UsageMetric = 'tokens';
  @Prop @Watch('refresh') agentId: string | null = null;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop agentNames: Record<string, string> = {};
  @Prop agentOrder: string[] = [];
  @Prop rangeLabel: string = '';
  @Prop loading: boolean = false;
  @State private selected: number = -1;
  @State private selectedSlice: string | null = null;
  @State private selectedHour: number = -1;
  @State private hidden: string[] = [];
  @State private grouping: UsageGrouping = 'model';
  @State private days: UsageDayTotal[] = [];
  @State private facts: UsageFigures = usageFigures([], { from: 0, to: 0 });
  @State private averages: UsageFigures = usageFigures([], { from: 0, to: 0 });
  @State private otherFacts: UsageFigures = usageFigures([], { from: 0, to: 0 });
  @State private otherAverages: UsageFigures = usageFigures([], { from: 0, to: 0 });
  @State private trend: UsageTrend = { unit: 'day', bars: [] };
  @State private activity: UsageActivity = { days: [], levels: [], current: 0, weekdayShare: 0 };
  @State private clockValues: number[] = [];
  @State private clockBars: UsageTrendBar[] = [];
  @State private rows: UsageBreakdownRow[] = [];
  @State private currencySymbols: Map<string, string> = new Map();
  private groups: UsageGrouping[] = ['agent', 'model', 'project'];
  private selectionRange: DayRange | null = null;
  private selectionMetric: UsageMetric = 'tokens';
  private selectionScope: UsageScope = 'computer';
  private selectionAgentId: string | null = null;

  aboutToAppear(): void { this.refresh(); }

  refresh(): void {
    const page = this.page;
    const filtersChanged = this.selectionRange === null || this.selectionRange.from !== page.range.from ||
      this.selectionRange.to !== page.range.to || this.selectionMetric !== this.metric ||
      this.selectionScope !== page.scope || this.selectionAgentId !== this.agentId;
    this.selectionRange = { from: page.range.from, to: page.range.to };
    this.selectionMetric = this.metric;
    this.selectionScope = page.scope;
    this.selectionAgentId = this.agentId;
    this.days = usageDayTotals(page.summary.days, page.starts, this.agentId);
    const hours = page.hours;
    const totals = hours ? usageDayTotals(hours.summary.days, hours.starts, this.agentId) : this.days;
    const activeRange = hours ? page.calendar.hoursSoFar(hours.starts, Date.now()) : page.range;
    this.facts = usageFigures(this.days, page.range, this.metric, page.scope);
    this.averages = usageFigures(totals, activeRange, this.metric, page.scope);
    const other: UsageMetric = this.metric === 'tokens' ? 'requests' : 'tokens';
    this.otherFacts = usageFigures(this.days, page.range, other, page.scope);
    this.otherAverages = usageFigures(totals, activeRange, other, page.scope);
    this.trend = usageTrend(totals, page.range, this.metric, page.scope, page.calendar, hours !== null);
    this.activity = usageActivity(this.days, page.today, this.metric, page.scope, page.calendar);
    const clock = usagePageClock(page);
    this.clockValues = clock ? usageHourValues(clock, this.metric, page.scope, this.agentId) : [];
    this.clockBars = this.clockValues.map((value: number, hour: number): UsageTrendBar => {
      const agents = new Map<string, number>();
      agents.set('clock', value);
      return { from: hour, to: hour + 1, total: value, parts: emptyParts(), byAgent: agents };
    });
    const codes: string[] = [];
    if (this.metric === 'cost' && this.facts.priced) codes.push('USD');
    for (const item of this.facts.parts.currencies ?? []) {
      if (item.cost !== null) codes.push(item.currency);
    }
    for (const bar of this.trend.bars) {
      if (bar.parts.currencies === undefined && bar.parts.cost !== null) codes.push('USD');
      for (const item of bar.parts.currencies ?? []) {
        if (item.cost !== null) codes.push(item.currency);
      }
    }
    this.currencySymbols = UsageFormat.qualifiedSymbols(codes);
    if (!page.provisional) this.refreshBreakdown(filtersChanged);
    if (filtersChanged || !this.trend.bars.some((bar: UsageTrendBar): boolean => bar.from === this.selected && bar.total > 0)) {
      this.selected = -1;
    }
    if (filtersChanged || !(this.clockValues[this.selectedHour] > 0)) {
      this.selectedHour = -1;
    }
    const series = this.series();
    const hidden: string[] = filtersChanged ? [] : this.hidden.filter((id: string): boolean => series.includes(id));
    // A disappearing visible agent must leave at least one of the remaining series visible.
    this.hidden = hidden.length === series.length ? hidden.slice(1) : hidden;
  }

  private refreshBreakdown(clearSelection: boolean = false): void {
    if (this.page.dailyOnly) this.grouping = 'agent';
    this.rows = usageBreakdown(this.page, this.grouping, this.metric, this.agentId);
    if (clearSelection || !this.rows.some((row: UsageBreakdownRow): boolean => row.key === this.selectedSlice)) {
      this.selectedSlice = null;
    }
  }

  private text(english: string, chinese: string): string { return usageText(this.language, english, chinese); }
  private kind(): UsageKind { return usageKind(this.metric, this.page.scope); }
  private readingHours(): boolean { return this.loading && !this.page.dailyOnly && this.clockValues.length === 0; }
  private rangeName(): string { return this.rangeLabel || UsageFormat.range(this.page.range, this.language); }
  private dollarSign(): string { return this.currencySymbols.get('USD') ?? '$'; }
  private amount(value: number): string {
    return UsageFormat.value(value, this.kind(), this.language, this.dollarSign());
  }
  private billed(currencies: UsageCurrency[]): string {
    return UsageFormat.costs(currencies, this.currencySymbols, this.language);
  }
  private figure(value: number): string {
    return this.metric === 'cost' ? UsageFormat.usd(value, this.dollarSign()) : UsageFormat.figure(value, this.language);
  }
  private order(): string[] { return this.agentOrder.length > 0 ? this.agentOrder : this.page.summary.agents; }
  private series(): string[] { return usageSeries(this.trend.bars, this.order()); }
  private shownSeries(): string[] { return this.series().filter((id: string): boolean => !this.hidden.includes(id)); }
  private agentColor(id: string): string {
    const order = this.order();
    const index = order.indexOf(id);
    const colors = usageChartColors(this.palette).series;
    return colors[(index >= 0 ? index : order.length) % colors.length];
  }
  private agentName(id: string): string { return this.agentNames[id] ?? id; }
  private seriesTotal(id: string): number {
    return this.trend.bars.reduce((sum: number, bar: UsageTrendBar): number => sum + (bar.byAgent.get(id) ?? 0), 0);
  }
  private toggleSeries(id: string): void {
    if (this.hidden.includes(id)) { this.hidden = this.hidden.filter((value: string): boolean => value !== id); }
    else if (this.shownSeries().length > 1) { this.hidden = this.hidden.concat([id]); }
  }
  private picked(): UsageTrendBar | undefined {
    return this.trend.bars.find((bar: UsageTrendBar): boolean => bar.from === this.selected);
  }
  private pickedLabel(): string {
    const bar = this.picked();
    if (!bar) { return ''; }
    const label = this.trend.unit === 'hour' ? UsageFormat.hourSpan(new Date(bar.from).getHours(), this.language) :
      this.trend.unit === 'day' ? UsageFormat.weekdayDay(bar.from, this.language) :
        UsageFormat.range({ from: bar.from, to: bar.to }, this.language);
    const parts = bar.parts;
    const requests = this.page.scope === 'kettu' ? parts.turns : parts.requests;
    const requestKind: UsageKind = this.page.scope === 'kettu' ? 'turns' : 'requests';
    const billed = this.billed(parts.currencies ?? []);
    const estimate = parts.cost === null ? '' : UsageFormat.usd(parts.cost, this.dollarSign());
    const cost = billed || estimate ? ` · ${billed || estimate}` : '';
    return `${label} · ${UsageFormat.figure(partsTotal(parts),
      this.language)} ${this.text('tokens', 'Token')}${cost} · ${UsageFormat.whole(requests, this.language)} ${UsageFormat.metric(requestKind, this.language)}`;
  }
  private pickedAgentShares(): UsagePickedAgentShare[] {
    const bar = this.picked();
    if (!bar) { return []; }
    const used = this.shownSeries().filter((id: string): boolean => (bar.byAgent.get(id) ?? 0) > 0);
    used.sort((a: string, b: string): number => (bar.byAgent.get(b) ?? 0) - (bar.byAgent.get(a) ?? 0));
    const total = used.reduce((sum: number, id: string): number => sum + (bar.byAgent.get(id) ?? 0), 0);
    if (total <= 0) return [];
    return used.map((id: string): UsagePickedAgentShare => {
      return {
        id,
        name: this.agentName(id),
        share: UsageFormat.share((bar.byAgent.get(id) ?? 0) / total),
        color: this.agentColor(id),
      };
    });
  }
  private tokenParts(): UsageTokenPart[] {
    const parts = this.facts.parts;
    const colors = usageChartColors(this.palette).parts;
    const result: UsageTokenPart[] = [
      { name: this.text('Cache read', '缓存读取'), value: parts.cacheRead, color: colors[0] },
      { name: this.text('Cache write', '缓存写入'), value: parts.cacheWrite, color: colors[1] },
      { name: this.text('Input', '输入'), value: parts.input, color: colors[2] },
      { name: this.text('Output', '输出'), value: parts.output, color: colors[3] }
    ];
    if (parts.reasoning > 0) { result.push({ name: this.text('Reasoning', '推理'), value: parts.reasoning, color: colors[4] }); }
    return result;
  }
  private rowName(row: UsageBreakdownRow): string {
    if (row.count > 1) { return this.text(`${row.count} others`, `其他 ${row.count} 项`); }
    if (this.grouping === 'agent') { return this.agentName(row.key); }
    return row.name || (this.grouping === 'model' ? this.text('Unknown model', '未知模型') : this.text('No project', '无项目'));
  }
  private rowColors(): string[] {
    const colors = usageChartColors(this.palette);
    return this.rows.map((row: UsageBreakdownRow, index: number): string => row.count > 1 ? colors.rest :
      this.grouping === 'agent' ? this.agentColor(row.key) : colors.shares[index % colors.shares.length]);
  }
  private breakdownTotal(): number {
    return this.rows.reduce((sum: number, row: UsageBreakdownRow): number => sum + (row.value ?? 0), 0);
  }
  private selectedRow(): UsageBreakdownRow | undefined {
    return this.rows.find((row: UsageBreakdownRow): boolean => row.key === this.selectedSlice);
  }
  private busyCaption(): string {
    const busy = usageBusiestHours(this.clockValues);
    if (!busy) { return ''; }
    const span = UsageFormat.hourSpan(busy.from, this.language, 9);
    const total = this.clockValues.reduce((sum: number, value: number): number => sum + value, 0);
    return this.text(`The busiest 9 hours run ${span}, ${UsageFormat.share(busy.share)} of ${this.amount(total)}.`,
      `最繁忙的 9 小时为 ${span}，占总计 ${this.amount(total)} 的 ${UsageFormat.share(busy.share)}。`);
  }
  private clockNote(): string {
    const span = UsageFormat.range(this.page.range, this.language);
    const most = Math.max(...this.clockValues);
    if (most <= 0) { return span; }
    const busiest = UsageFormat.hourSpan(this.clockValues.indexOf(most), this.language);
    return `${span} · ${this.text(`busiest ${busiest}`, `最多 ${busiest}`)}`;
  }

  @Builder
  private nothing() {
    Text(this.metric === 'cost' ? this.text('No cost in this range.', '这段时间没有费用。') :
      this.text('No usage in this range.', '这段时间没有用量。'))
      .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3).width('100%')
      .textAlign(TextAlign.Start).padding({ top: 12, bottom: 12 });
  }

  @Builder
  private overview() {
    Column({ space: 0 }) {
      Row({ space: 12 }) {
        UsageStat({ value: this.metric === 'cost' && !this.facts.priced ? this.text('No price', '无价格') : this.figure(this.facts.total),
          label: UsageFormat.metric(this.kind(), this.language), note: this.rangeName(), palette: this.palette,
          textSizeIndex: this.textSizeIndex }).layoutWeight(1);
        UsageStat({ value: this.readingHours() || (this.metric === 'cost' && !this.facts.priced) || this.averages.average === undefined ? '—' : this.figure(this.averages.average),
          label: this.page.hours || this.readingHours() ? this.text('Per active hour', '每个活跃小时') : this.text('Per active day', '每个活跃日'),
          note: this.readingHours() ? '—' : this.page.hours ? this.text(`${this.averages.activeDays} active hours`, `${this.averages.activeDays} 个活跃小时`) :
            this.text(`${this.averages.activeDays} active days`, `${this.averages.activeDays} 天有用量`),
          palette: this.palette, textSizeIndex: this.textSizeIndex }).layoutWeight(1);
      }.width('100%');
      Row({ space: 12 }) {
        UsageStat({ value: this.readingHours() || (this.metric === 'cost' && !this.facts.priced) || !this.averages.peak ? '—' : this.figure(this.averages.peak.total),
          label: this.page.hours || this.readingHours() ? this.text('Busiest hour', '用量最多的一小时') : this.text('Busiest day', '用量最多的一天'),
          note: !this.readingHours() && this.averages.peak ? (this.page.hours ? UsageFormat.hourSpan(new Date(this.averages.peak.day).getHours(), this.language) :
            UsageFormat.weekdayDay(this.averages.peak.day, this.language)) : '—',
          palette: this.palette, textSizeIndex: this.textSizeIndex }).layoutWeight(1);
        UsageStat({ value: this.metric === 'tokens' ? UsageFormat.whole(this.otherFacts.total, this.language) :
          UsageFormat.figure(this.otherFacts.total, this.language),
          label: UsageFormat.metric(this.metric === 'tokens' ? usageKind('requests', this.page.scope) : 'tokens', this.language),
          note: this.readingHours() || this.otherAverages.average === undefined ? '—' : `${UsageFormat.whole(this.otherAverages.average, this.language)} ${this.page.hours ?
            this.text('per active hour', '/ 活跃小时') : this.text('per active day', '/ 活跃日')}`,
          palette: this.palette, textSizeIndex: this.textSizeIndex }).layoutWeight(1);
      }.width('100%').margin({ top: 14 });
      if (this.facts.parts.currencies !== undefined && this.billed(this.facts.parts.currencies).length > 0) {
        Text(this.billed(this.facts.parts.currencies))
          .fontFamily(usageNumberFont()).fontWeight(600).letterSpacing(usageTracking(scaledFont(13, this.textSizeIndex)))
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2)
          .width('100%').margin({ top: 10 });
      }
      Divider().strokeWidth(0.5).color(this.palette.line).margin({ top: 14, bottom: 12 });
      UsageCardHeader({ title: this.text('Token composition', 'Token 构成'), note: this.facts.parts.cacheRead > 0 ?
        this.text(`${UsageFormat.share(this.facts.parts.cacheRead / Math.max(1, this.facts.tokens))} read from prompt cache`,
          `${UsageFormat.share(this.facts.parts.cacheRead / Math.max(1, this.facts.tokens))} 从提示词缓存读取`) : '',
        palette: this.palette, textSizeIndex: this.textSizeIndex });
      Row({ space: 2 }) {
        ForEach(this.tokenParts().map((_part: UsageTokenPart, index: number): number => index), (index: number) => {
          if (this.tokenParts()[index].value > 0) {
            Rect().height(10).fill(this.tokenParts()[index].color).layoutWeight(this.tokenParts()[index].value);
          }
        }, (index: number): string => index.toString());
      }.height(10).width('100%').borderRadius(5).clip(true).backgroundColor(this.palette.subtle).margin({ top: 10, bottom: 10 });
      GridRow({ columns: this.textSizeIndex > 3 ? 1 : 2, gutter: { x: 14, y: 6 } }) {
        ForEach(this.tokenParts().map((_part: UsageTokenPart, index: number): number => index), (index: number) => {
          GridCol() {
            UsageLegendRow({ color: this.tokenParts()[index].color, name: this.tokenParts()[index].name,
              value: UsageFormat.count(this.tokenParts()[index].value, this.language),
              share: UsageFormat.share(this.tokenParts()[index].value / Math.max(1, this.facts.tokens)),
              palette: this.palette, textSizeIndex: this.textSizeIndex });
          }
        }, (index: number): string => index.toString());
      }.width('100%');
    }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(18).border({ width: 1, color: this.palette.lineSubtle });
  }

  @Builder
  private trendCard() {
    Column({ space: 10 }) {
      UsageCardHeader({ title: this.text('Trend', '趋势'), note: `${this.readingHours() || this.trend.unit === 'hour' ? this.text('By hour', '按小时') :
        this.trend.unit === 'day' ? this.text('By day', '按天') : this.trend.unit === 'week' ? this.text('By week', '按周') :
          this.text('By month', '按月')} · ${this.rangeName()}`, palette: this.palette, textSizeIndex: this.textSizeIndex });
      if (!this.readingHours() && this.picked()) {
        Row({ space: 8 }) {
          Column({ space: 5 }) {
            Text(this.pickedLabel()).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink);
            if (this.pickedAgentShares().length > 0) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.pickedAgentShares(), (item: UsagePickedAgentShare) => {
                  Row({ space: 4 }) {
                    Rect().width(7).height(7).radius(2).fill(item.color);
                    Text() {
                      Span(item.name + ' ');
                      Span(item.share).fontFamily(usageNumberFont()).fontWeight(600)
                        .letterSpacing(usageTracking(scaledFont(12, this.textSizeIndex)));
                    }.fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink2);
                  }
                  .margin({ right: 10, bottom: 2 })
                  .alignItems(VerticalAlign.Center);
                }, (item: UsagePickedAgentShare): string => item.id);
              }
              .width('100%');
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 12, tint: this.palette.ink3 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.text('Close', '关闭'))
          .onClick((): void => { this.selected = -1; });
        }
        .alignItems(VerticalAlign.Top)
        .width('100%')
        .padding({ left: 10, right: 8, top: 8, bottom: 8 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .border({ width: 0.5, color: this.palette.line });
      }
      if (this.readingHours()) {
        Text(projectStrings(this.language === 'zh-CN' ? 'zh-CN' : 'en').readingDots).fontColor(this.palette.ink3)
          .width('100%').height(146).textAlign(TextAlign.Center);
      } else {
        UsageBarChart({ axisSize: scaledFont(11, this.textSizeIndex), bars: this.trend.bars, series: this.shownSeries(),
          colors: this.shownSeries().map((id: string): string => this.agentColor(id)), palette: this.palette,
          selected: this.selected, kind: this.kind(), dollar: this.dollarSign(), unit: this.trend.unit, language: this.language, now: Date.now(),
          onSelect: (from: number): void => { this.selected = from; } });
      }
      GridRow({ columns: this.textSizeIndex > 3 ? 1 : 2, gutter: { x: 14, y: 6 } }) {
        ForEach(this.series(), (id: string) => {
          GridCol() {
            UsageLegendRow({ color: this.agentColor(id), name: this.agentName(id), value: this.amount(this.seriesTotal(id)),
              palette: this.palette, textSizeIndex: this.textSizeIndex })
              .padding({ top: 6, bottom: 6 }).opacity(this.hidden.includes(id) ? 0.4 : 1)
              .onClick((): void => { this.toggleSeries(id); })
              .accessibilityDescription(this.hidden.includes(id) ? this.text('Hidden', '已隐藏') : this.text('Shown', '已显示'));
          }
        }, (id: string): string => id);
      }.width('100%');
    }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(18).border({ width: 1, color: this.palette.lineSubtle });
  }

  @Builder
  private groupingButtons() {
    Row({ space: 2 }) {
      ForEach(this.page.dailyOnly ? this.groups.slice(0, 1) : this.groups, (group: UsageGrouping) => {
        Button(group === 'agent' ? this.text('Agent', '智能体') : group === 'model' ? this.text('Model', '模型') : this.text('Project', '项目'))
          .type(ButtonType.Normal).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.grouping === group ? this.palette.ink : this.palette.ink3)
          .backgroundColor(this.grouping === group ? this.palette.card : Color.Transparent).borderRadius(7)
          .padding({ left: 9, right: 9 }).height(30)
          .onClick((): void => {
            if (this.grouping !== group) { this.grouping = group; this.refreshBreakdown(true); }
          });
      });
    }.padding(2).backgroundColor(this.palette.subtle).borderRadius(9);
  }

  @Builder
  private breakdownRing() {
    Stack() {
      UsageDonut({ rows: this.rows, colors: this.rowColors(), selected: this.selectedSlice, palette: this.palette,
        donutSize: 114, language: this.language, onSelect: (key: string | null): void => { this.selectedSlice = key; } });
      Column({ space: 0 }) {
        Text(this.amount(this.selectedRow()?.value ?? this.breakdownTotal())).fontSize(scaledFont(18, this.textSizeIndex))
          .fontFamily(usageNumberFont()).letterSpacing(usageTracking(scaledFont(18, this.textSizeIndex)))
          .fontWeight(600).fontColor(this.palette.ink).maxLines(1);
        Text(this.selectedRow() ? this.rowName(this.selectedRow()!) : this.metric === 'cost' ? this.text('est.', '估算') : UsageFormat.metric(this.kind(), this.language))
          .fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }.width(78).hitTestBehavior(HitTestMode.Transparent);
    }.width(114).height(114);
  }

  @Builder
  private breakdownRows() {
    ForEach(this.rows.map((_row: UsageBreakdownRow, index: number): number => index), (index: number) => {
      UsageLegendRow({ color: this.rowColors()[index], name: this.rowName(this.rows[index]),
        value: this.rows[index].value === undefined ? this.text('No price', '无价格') : this.amount(this.rows[index].value!),
        share: UsageFormat.share((this.rows[index].value ?? 0) / this.breakdownTotal()),
        palette: this.palette, textSizeIndex: this.textSizeIndex })
        .padding({ top: 3, bottom: 3 }).opacity(this.selectedSlice === null || this.selectedSlice === this.rows[index].key ? 1 : 0.4)
        .onClick((): void => { this.selectedSlice = this.selectedSlice === this.rows[index].key ? null : this.rows[index].key; });
    }, (index: number): string => index.toString());
  }

  @Builder
  private breakdown() {
    Column({ space: 12 }) {
      if (this.textSizeIndex > 3) {
        Column({ space: 8 }) {
          Text(this.text('Breakdown', '明细')).fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(600).fontColor(this.palette.ink);
          this.groupingButtons();
        }.width('100%').alignItems(HorizontalAlign.Start);
      } else {
        Row({ space: 8 }) {
          Text(this.text('Breakdown', '明细')).fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
          this.groupingButtons();
        }.width('100%');
      }
      if (this.page.dailyOnly) {
        Text(this.text('Only daily totals are cached for this range. Model, project and time-of-day details are unavailable.',
          '这个日期范围只有逐日缓存，无法显示模型、项目和时段明细。'))
          .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
      }
      if (this.breakdownTotal() <= 0) { this.nothing(); }
      else {
        if (this.textSizeIndex > 3) {
          this.breakdownRing();
          Column({ space: 6 }) {
            this.breakdownRows();
          }.width('100%');
        } else {
          Row({ space: 12 }) {
            this.breakdownRing();
            Column({ space: 6 }) {
              this.breakdownRows();
            }.layoutWeight(1);
          }.width('100%').alignItems(VerticalAlign.Center);
        }
        if (this.selectedRow()) {
          Text(this.selectedRow()?.path || this.rowName(this.selectedRow()!)).fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink2).width('100%').textAlign(TextAlign.Start);
        }
      }
    }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(18).border({ width: 1, color: this.palette.lineSubtle });
  }

  @Builder
  private timeOfDay() {
    Column({ space: 10 }) {
      UsageCardHeader({ title: this.text('Time of day', '一天中的时段'), note: this.clockNote(),
        palette: this.palette, textSizeIndex: this.textSizeIndex });
      if (usageBusiestHours(this.clockValues)) {
        if (this.selectedHour >= 0) {
          Text() {
            Span(UsageFormat.hourSpan(this.selectedHour, this.language) + ' · ');
            Span(this.amount(this.clockValues[this.selectedHour])).fontFamily(usageNumberFont()).fontWeight(600)
              .letterSpacing(usageTracking(scaledFont(13, this.textSizeIndex)));
          }.fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink).width('100%').textAlign(TextAlign.Start);
        }
        UsageBarChart({ axisSize: scaledFont(11, this.textSizeIndex), bars: this.clockBars, series: ['clock'], colors: [this.palette.attDot], palette: this.palette,
          timeOfDay: true, busyFrom: usageBusiestHours(this.clockValues)?.from ?? -1, kind: this.kind(), dollar: this.dollarSign(), language: this.language,
          selected: this.selectedHour, onSelect: (hour: number): void => { this.selectedHour = hour; } });
        Text(this.busyCaption()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2).width('100%').textAlign(TextAlign.Start);
      } else { this.nothing(); }
    }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(18).border({ width: 1, color: this.palette.lineSubtle });
  }

  @Builder
  private activityCard() {
    Column({ space: 10 }) {
      UsageCardHeader({ title: this.text('Activity', '活动'), note: this.selected >= 0 && !this.page.hours ? UsageFormat.weekdayDay(this.selected, this.language) :
        this.text('Past year · today outlined', '过去一年 · 今天有描边'), palette: this.palette, textSizeIndex: this.textSizeIndex });
      UsageHeatmap({ activity: this.activity, range: this.page.range, today: this.page.today, selected: this.page.hours ? -1 : this.selected,
        palette: this.palette, language: this.language, canPick: this.trend.unit === 'day',
        onSelect: (day: number): void => { this.selected = day; } });
      Row({ space: 3 }) {
        Blank().layoutWeight(1);
        Text(this.text('Less', '少')).fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3);
        ForEach(usageChartColors(this.palette).activity, (color: string) => { Rect().width(11).height(11).radius(3).fill(color); });
        Text(this.text('More', '更多')).fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3);
      }.width('100%');
      Row({ space: 12 }) {
        UsageStat({ value: this.text(`${this.activity.current} days`, `${this.activity.current} 天`),
          label: this.text('Current streak', '当前连续天数'), large: false, palette: this.palette,
          textSizeIndex: this.textSizeIndex }).layoutWeight(1);
        UsageStat({ value: this.activity.longest ? this.text(`${this.activity.longest.days} days`, `${this.activity.longest.days} 天`) : '—',
          label: this.text('Longest', '最长连续'), note: this.activity.longest ? UsageFormat.range({ from: this.activity.longest.from,
            to: this.page.calendar.add(1, this.activity.longest.to) }, this.language) : '', large: false,
          palette: this.palette, textSizeIndex: this.textSizeIndex }).layoutWeight(1);
      }.width('100%');
      Row({ space: 12 }) {
        UsageStat({ value: this.text(`${this.facts.activeDays} of ${this.facts.days}`, `${this.facts.activeDays} / ${this.facts.days}`),
          label: this.text('Active days in range', '范围内的活跃天数'), large: false, palette: this.palette,
          textSizeIndex: this.textSizeIndex }).layoutWeight(1);
        UsageStat({ value: this.activity.weekday === undefined ? '—' : UsageFormat.weekday(this.activity.weekday, this.language),
          label: this.text('Busiest day', '用量最多的一天'),
          note: this.activity.weekday === undefined ? '' : UsageFormat.share(this.activity.weekdayShare), large: false,
          palette: this.palette, textSizeIndex: this.textSizeIndex }).layoutWeight(1);
      }.width('100%');
    }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(18).border({ width: 1, color: this.palette.lineSubtle });
  }

  build() {
    Column({ space: 12 }) {
      this.overview();
      if (!this.page.provisional) {
        this.trendCard();
        this.breakdown();
        if (this.clockValues.length > 0) { this.timeOfDay(); }
        this.activityCard();
      }
    }.width('100%');
  }
}
