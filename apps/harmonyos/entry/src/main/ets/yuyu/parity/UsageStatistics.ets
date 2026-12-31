import { LengthMetrics } from '@kit.ArkUI';
import { AgentMark } from '../../components/AgentMark';
import { YuyuIcon } from '../../components/YuyuIcon';
import { UsageFormat, usageText } from '../../components/UsageFormat';
import type { UsageGrouping } from '../../components/UsageStats';
import { partsTotal } from '../../state/UsageTypes';
import type { UsagePage } from '../../state/UsageTypes';
import type { ThemePalette } from '../../theme/Palette';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { scaledFont } from '../../theme/Typography';
import { usageStyle } from './UsageStyle';
import { UsageHighlight, UsagePicker, usageHaptic } from './UsagePicker';
import { UsagePlot } from './UsagePlot';
import { UsageCharts, usageMoney } from './UsageCharts';
import type { ChartRow, UsageDimension } from './UsageCharts';
import type { UsageSeries } from './UsageAccounts';
import { usageHarness } from './UsageNames';

interface FigureLabel { value: string; points: number; }
interface FigureTitle { name: string; note: string; value: string; savings?: boolean; time?: boolean; }

@Component
export struct UsageStatistics {
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop step: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop @Watch('refresh') language: string = 'en';
  @Prop @Watch('refresh') revision: number = 0;
  @Prop @Watch('refresh') index: number = 0;
  @Prop @Watch('refresh') agent: string = '';
  @Prop @Watch('refresh') selection: string = '';
  @Prop dimension: UsageDimension | null = null;
  @Prop widthVp: number = 390;
  read: () => UsagePage | null = () => null;
  names: () => Map<string, string> = (): Map<string, string> => new Map();
  catalog: () => string[] = () => [];
  onIndex: (index: number) => void = () => {};
  onAgent: (agent: string) => void = () => {};
  onOther: (ids: string[]) => void = () => {};
  onSeries: (key: string, name: string) => void = () => {};
  onDimension: (dimension: UsageDimension | null) => void = () => {};
  @State private data: UsageCharts = new UsageCharts();
  @State private version: number = 0;
  @State private group: number = 0;
  @State private currency: string = '';
  @State private held: number = -1;
  @State private day: number = -1;
  @State private expanded: boolean = false;
  @State private pressed: number = -1;
  private scroll: Scroller = new Scroller();
  private startX: number = 0;
  private startY: number = 0;
  private groups: UsageGrouping[] = ['model', 'project', 'agent'];
  private icons: string[] = ['chart-line', 'arrow-up', 'database', 'database'];

  aboutToAppear(): void { this.refresh(); }

  private refresh(): void {
    const page = this.read();
    if (!page) return;
    this.data = new UsageCharts(page, this.names(), this.agent, this.index, this.groups[this.group],
      this.currency, this.language, this.catalog(), this.selection);
    this.version++;
    this.held = -1;
    this.day = -1;
  }

  private t(en: string, zh: string): string { return usageText(this.language, en, zh); }
  private points(n: number): number { return scaledFont(n, this.step); }
  private pitch(): number {
    const width = this.widthVp >= 720 && this.step <= 4 ? (this.widthVp - 32) * 0.49 : this.widthVp - 32;
    return Math.max(10, Math.floor((width - 30) / 26));
  }

  private columns(): number { return this.step > 4 ? 1 : this.widthVp >= 720 ? 4 : 2; }
  private cell(): number { return (this.widthVp - 22) / this.columns() - 10; }
  private heightVp(): number { return Math.max(82, this.points(48) + 34); }
  private metric(i: number): string {
    return [this.t('Tokens', 'Token'), this.data.turns ? this.t('Turns', '回合') : this.t('Requests', '请求'),
      this.t('Cost', '费用'), this.t('Cache rate', '缓存率')][i];
  }

  private label(): string {
    const unit = this.data.unit;
    const metric = this.metric(this.index);
    return this.t((unit === 'hour' ? 'Hourly ' : unit === 'month' ? 'Monthly ' : unit === 'week' ? 'Weekly ' : 'Daily ') +
      metric.toLowerCase(), (unit === 'hour' ? '每小时' : unit === 'month' ? '每月' : unit === 'week' ? '每周' : '每天') + '的' + metric);
  }

  private heldTitle(): string {
    const bar = this.data.bars[this.held];
    if (!bar) return '';
    return this.data.unit === 'hour' ? UsageFormat.hourSpan(new Date(bar.at).getHours(), this.language) :
      UsageFormat.weekdayDay(bar.at, this.language);
  }

  private value(i: number): string {
    return this.data.figure(this.data.bars[this.held]?.parts ?? this.data.total, i);
  }

  private space(i: number): number {
    const w = this.cell() - 31 - this.value(i).length * this.points(this.widthVp < 392 ? 14 : 15);
    return w < 34 ? 0 : Math.min(w, 76);
  }

  private pick(i: number): void {
    if (i < 0 || i >= 4 || this.index === i) return;
    usageHaptic();
    this.onIndex(i);
  }

  private drag(event: TouchEvent): void {
    const point = event.touches[0];
    if (event.type === TouchType.Up || event.type === TouchType.Cancel || !point) {
      this.pressed = -1;
      return;
    }
    const i = Math.floor(point.y / (this.heightVp() + 10)) * this.columns() + Math.floor(point.x / (this.cell() + 10));
    if (event.type === TouchType.Down) {
      this.startX = point.x;
      this.startY = point.y;
      this.pressed = i;
    } else if (this.pressed >= 0 && Math.abs(point.x - this.startX) > 8) {
      this.pick(i);
      this.pressed = i;
    } else if (Math.abs(point.y - this.startY) > 8) this.pressed = -1;
  }

  private detail(row: ChartRow): void {
    const kind = this.groups[this.group];
    if (kind === 'agent') this.onAgent(this.agent === row.key ? '' : row.key);
    else this.onDimension(this.dimension?.kind === kind && this.dimension.value === row.key ? null :
      { kind, value: row.key, name: row.name });
  }

  private legendName(s: UsageSeries): string {
    if (!s.color) return this.t('Other', '其他');
    if (s.key === 'google' && s.agents.length > 1) return 'Google';
    return usageHarness(s.agents[0], s.agents.length === 1 ? this.names().get(s.agents[0]) : undefined);
  }

  private amounts(): number[] {
    const p = this.data.total;
    return [p.cacheRead, p.cacheWrite, p.input, p.output, p.reasoning];
  }

  private breakdownLabels(): string[] {
    return [this.t('Models', '模型'), this.t('Projects', '项目'), this.t('Agents', '智能体')];
  }

  private factLabels(): string[] {
    return [this.t('Daily avg', '日均'), this.t('Streak', '当前连续'), this.t('Busiest', '最忙的星期'),
      this.t('Active days', '有用量的天数'), this.t('Longest', '最长连续')];
  }

  private unit(i: number): string {
    const match = /(万亿|万|亿|%|[KMBT])$/.exec(this.value(i));
    return i === 2 ? '' : match?.[1] ?? '';
  }

  private numeral(i: number): string {
    const value = this.value(i);
    return value.slice(0, value.length - this.unit(i).length);
  }

  @Builder
  private NumberLabel($$: FigureLabel) {
    Text($$.value).fontFamily(usageNumberFont()).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
      .fontSize(this.points($$.points)).letterSpacing(usageTracking(this.points($$.points))).maxLines(1)
      .maxFontSize(this.points($$.points)).minFontSize(9).flexShrink(1);
  }

  @Builder
  private Title($$: FigureTitle) {
    Row({ space: 5 }) {
      Text($$.name).fontSize(this.points(16)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).flexShrink(1);
      Blank();
      if ($$.note) {
        Text($$.note).fontSize(this.points(12)).fontColor(this.palette.ink2).flexShrink(1);
      }
      if ($$.value) {
        Text($$.value).fontColor($$.savings ? this.palette.success : this.palette.ink)
          .fontFamily($$.time ? 'sans-serif' : usageNumberFont()).fontSize(this.points($$.time ? 13 : 16))
          .letterSpacing($$.time ? 0 : usageTracking(16)).maxLines(1).flexShrink(1)
          .minFontSize(10).maxFontSize(this.points($$.time ? 13 : 16));
      }
    }.width('100%');
  }

  @Builder
  private Tile(i: number) {
    Column({ space: 4 }) {
      Row({ space: 4 }) {
        YuyuIcon({ icon: this.icons[i], iconSize: 16, tint: this.palette.ink2 });
        Text(this.metric(i)).fontColor(this.palette.ink).fontSize(this.points(14)).maxLines(1).minFontSize(10)
          .maxFontSize(this.points(14)).flexShrink(1);
        Blank();
        Text(this.held >= 0 ? (this.index === i ? this.heldTitle() : '') : this.data.difference(i))
          .fontSize(this.points(13)).minFontSize(9).maxFontSize(this.points(13)).fontColor(this.palette.ink2)
          .maxLines(1).flexShrink(1);
      }.width('100%');
      Row({ space: 3 }) {
        this.NumberLabel({ value: this.numeral(i), points: this.widthVp < 392 ? 25 : 28 });
        if (this.unit(i)) {
          Text(this.unit(i)).fontSize(this.points(15)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium)
            .fontFamily(usageNumberFont()).maxLines(1).margin({ left: -3, top: 7 });
        }
        Blank();
        if (this.space(i) >= 34) {
          UsagePlot({ read: (): UsageCharts => this.data, version: this.version, mini: i,
            dark: this.dark, reduceMotion: this.reduceMotion }).width(this.space(i));
        }
      }.width('100%');
    }.width(this.cell()).height(this.heightVp()).justifyContent(FlexAlign.Center)
      .padding({ top: 12, left: 14, right: 14, bottom: 9 }).backgroundColor(usageStyle(this.dark).card)
      .border({ width: 0.5, color: usageStyle(this.dark).border }).borderRadius(18)
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 })
      .scale({ x: !this.reduceMotion && this.pressed === i ? 0.965 : 1, y: !this.reduceMotion && this.pressed === i ? 0.965 : 1 })
      .accessibilityGroup(true).accessibilitySelected(this.index === i).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.metric(i) + ', ' + this.value(i) + (this.data.difference(i) ?
        this.t(', vs previous period ', '，比上一段 ') + this.data.difference(i) : ''))
      .onClick((): void => this.pick(i));
  }

  @Builder
  private Tiles() {
    Stack({ alignContent: Alignment.TopStart }) {
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(10), cross: LengthMetrics.vp(10) } }) {
        ForEach([0, 1, 2, 3], (i: number) => { this.Tile(i); });
      }.width('100%');
      UsageHighlight({ index: this.index, columns: this.columns(), cellWidth: this.cell(), cellHeight: this.heightVp(),
        gap: 10, radius: 18, fill: usageStyle(this.dark).blue, outlined: true, reduceMotion: this.reduceMotion });
    }.width('100%').onTouch((event: TouchEvent): void => this.drag(event));
  }

  @Builder
  private Trend() {
    Column({ space: 12 }) {
      this.Title({ name: this.label(), note: this.index === 3 ? this.t('Average', '平均') :
        this.data.unit === 'day' ? this.t('Daily avg', '日均') : this.t('Average', '平均'), value: this.data.display(this.data.average) });
      if (this.index === 2 && this.data.currencies.length > 1) {
        UsagePicker({ labels: this.data.currencies, index: this.data.currencies.indexOf(this.data.currency),
          heightVp: 32, points: 13, palette: this.palette, dark: this.dark, reduceMotion: this.reduceMotion,
          onPick: (i: number): void => { this.currency = this.data.currencies[i]; this.refresh(); } });
      }
      UsagePlot({ read: (): UsageCharts => this.data, version: this.version, ink: this.palette.ink2, dark: this.dark,
        reduceMotion: this.reduceMotion, held: this.held, onHold: (i: number): void => { this.held = i; } });
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.data.legends, (s: UsageSeries) => {
          Row({ space: 4 }) {
            AgentMark({ agentId: s.agents[0], agentName: this.legendName(s), markSize: 15, isDark: this.dark, ink: this.palette.ink });
            Text(this.legendName(s)).maxLines(1).fontSize(this.points(12)).fontColor(this.palette.ink2).flexShrink(1);
            this.NumberLabel({ value: this.data.display(this.data.value(this.data.groupParts(s,
              this.data.bars[this.held]?.agents ?? this.data.all))), points: 14 });
          }.width(this.step > 4 ? '100%' : this.widthVp < 392 || this.widthVp >= 720 || this.data.legends.length > 3 ?
            '50%' : 100 / this.data.legends.length + '%').padding({ top: 6, bottom: 6 })
            .opacity(this.selection ? (this.selection === s.key ? 1 : 0.38) :
              !this.agent || s.agents.includes(this.agent) ? 1 : 0.38)
            .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => {
              if (this.selection === s.key || s.agents.includes(this.agent)) this.onAgent('');
              else if (!s.color) this.onOther(s.agents);
              else if (s.agents.length > 1) this.onSeries(s.key, this.legendName(s));
              else this.onAgent(s.agents[0]);
            });
        }, (s: UsageSeries): string => JSON.stringify(s));
      }.width('100%');
    }.width('100%').padding({ left: 18, right: 18, top: 15, bottom: 15 }).borderRadius(22)
      .backgroundColor(usageStyle(this.dark).card).border({ width: 0.5, color: usageStyle(this.dark).border })
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 });
  }

  @Builder
  private Parts() {
    Column({ space: 12 }) {
      this.Title({ name: this.t('Token breakdown', 'Token 构成'), note: usageMoney(this.data.total, this.language, true) ?
        this.t('Cache saved', '缓存省了') : '', value: usageMoney(this.data.total, this.language, true), savings: true });
      Row() {
        ForEach(this.amounts(), (amount: number, i: number) => {
          if (amount > 0) {
            Row().height(10).layoutWeight(amount).backgroundColor(usageStyle(this.dark).parts[i]);
          }
        }, (amount: number, i: number): string => i + '/' + amount);
      }.width('100%').borderRadius(5).clip(true);
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach([this.t('Cache read', '缓存读取'), this.t('Cache write', '缓存写入'), this.t('Input', '输入'),
          this.t('Output', '输出'), this.t('Reasoning', '推理')], (label: string, i: number) => {
          Row({ space: 5 }) {
            Row().width(8).height(8).borderRadius(2).backgroundColor(usageStyle(this.dark).parts[i]);
            Text(label).fontSize(this.points(13)).fontColor(this.palette.ink2).flexShrink(1);
            Blank();
            this.NumberLabel({ value: UsageFormat.figure(this.amounts()[i], this.language), points: 15 });
          }.width(this.step > 4 ? '100%' : '50%').padding({ top: 4, bottom: 4, left: i % 2 ? 12 : 0, right: i % 2 ? 0 : 12 });
        });
      }.width('100%');
    }.width('100%').padding(15).borderRadius(22).backgroundColor(usageStyle(this.dark).card)
      .border({ width: 0.5, color: usageStyle(this.dark).border });
  }

  @Builder
  private Details() {
    Column({ space: 12 }) {
      Row({ space: 6 }) {
        Text(this.t('Breakdown', '明细')).fontSize(this.points(16)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
        Blank();
        UsagePicker({ labels: this.breakdownLabels(), index: this.group, heightVp: 31, points: 13, palette: this.palette,
          dark: this.dark, reduceMotion: this.reduceMotion, step: this.step, onPick: (i: number): void => {
            this.group = i; this.expanded = false; this.refresh();
          } }).width('59%');
      }.width('100%');
      ForEach(this.data.rows.slice(0, this.expanded ? this.data.rows.length : 5), (row: ChartRow) => {
        Column({ space: 5 }) {
          Row({ space: 7 }) {
            Text(row.name).fontColor(this.palette.ink).fontSize(this.points(14)).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
            Text(this.index === 2 ? this.data.figure(row.parts, 0) + ' Token' : this.data.figure(row.parts, 2))
              .fontColor(this.palette.ink2).fontSize(this.points(12)).maxLines(1).flexShrink(1);
            this.NumberLabel({ value: row.value === null && this.index === 2 ? this.t('Unpriced', '无价格') :
              this.data.display(row.value), points: 16 });
          }.width('100%');
          Row() {
            Row().height(5).borderRadius(3).backgroundColor(usageStyle(this.dark).heat[4])
              .width(this.share(row) * 100 + '%').opacity(0.25 + 0.75 * Math.sqrt(this.share(row)));
          }.width('100%').height(5).borderRadius(3).backgroundColor(usageStyle(this.dark).heat[0]);
        }.accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.detail(row));
      }, (r: ChartRow): string => JSON.stringify(r));
      if (this.data.rows.length > 5) {
        Row({ space: 4 }) {
          Text(this.expanded ? this.t('Show less', '收起') : this.t('Show ' + (this.data.rows.length - 5) + ' more',
            '另外 ' + (this.data.rows.length - 5) + ' 个' + this.breakdownLabels()[this.group]))
            .fontSize(this.points(14)).fontColor(this.palette.ink2);
          if (!this.expanded) {
            YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.ink2 });
          }
        }.padding(6).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => { this.expanded = !this.expanded; });
      }
    }.padding(16).width('100%').backgroundColor(usageStyle(this.dark).card).borderRadius(22)
      .border({ width: 0.5, color: usageStyle(this.dark).border });
  }

  private share(row: ChartRow): number {
    return Math.min(1, (row.value ?? 0) / Math.max(0.000001, this.index === 3 ? 1 : this.data.value(this.data.total) ?? 0));
  }

  @Builder
  private Activity() {
    Column({ space: 12 }) {
      Row({ space: 4 }) {
        Text(this.t('Activity', '活动')).fontSize(this.points(16)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
        Blank();
        if (this.day >= 0 && this.data.activity[this.day]) {
          Text(UsageFormat.weekdayDay(this.data.activity[this.day].day, this.language))
            .fontSize(this.points(12)).fontColor(this.palette.ink2);
          this.NumberLabel({ value: this.data.figure(this.data.activity[this.day].parts, this.index), points: 15 });
        } else {
          Text(this.t('Less', '少')).fontSize(12).fontColor(this.palette.ink2);
          ForEach(usageStyle(this.dark).heat, (color: string) => {
            Row().width(10).height(10).borderRadius(3).backgroundColor(color);
          });
          Text(this.t('More', '多')).fontSize(12).fontColor(this.palette.ink2);
        }
      }.width('100%');
      Scroll(this.scroll) {
        UsagePlot({ read: (): UsageCharts => this.data, version: this.version, history: true, dark: this.dark, pitch: this.pitch(), ink: this.palette.ink2,
          onHold: (i: number): void => { this.day = i < this.data.activity.length ? i : -1; } })
          .width(Math.ceil(this.data.activity.length / 7) * this.pitch());
      }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
        .onAppear((): void => this.scroll.scrollEdge(Edge.End));
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.factLabels(), (name: string, i: number) => {
          Column({ space: 4 }) {
            Text(name).fontSize(this.points(12)).fontColor(this.palette.ink2);
            if (i === 2) {
              Text(this.data.facts[i]).fontSize(this.points(15)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
            } else {
              Row({ space: 2 }) {
                this.NumberLabel({ value: this.data.facts[i], points: 17 });
                if (i === 1 || i === 4 || i === 3) {
                  Text(i === 3 ? '/ 365' : this.t('days', '天')).fontSize(this.points(12)).fontColor(this.palette.ink2);
                }
              }
            }
          }.width(this.step > 4 ? '50%' : '33.33%').alignItems(HorizontalAlign.Start).padding({ top: 6, bottom: 5 });
        });
      }.width('100%');
    }.width('100%').padding(15).borderRadius(22).backgroundColor(usageStyle(this.dark).card)
      .border({ width: 0.5, color: usageStyle(this.dark).border });
  }

  @Builder
  private Distribution() {
    if (this.data.activity.length) {
      this.Activity();
    }
    if (this.data.hours.length) {
      Column({ space: 12 }) {
        this.Title({ name: this.t('Time of day', '一天里什么时候用'), note: this.t('Peak', '最忙'),
          value: UsageFormat.hourSpan(this.data.busiest, this.language), time: true });
        UsagePlot({ read: (): UsageCharts => this.data, version: this.version, clock: true, dark: this.dark,
          reduceMotion: this.reduceMotion, ink: this.palette.ink2 });
      }.width('100%').padding(16).borderRadius(22).backgroundColor(usageStyle(this.dark).card)
        .border({ width: 0.5, color: usageStyle(this.dark).border });
    }
  }

  build() {
    Column({ space: 10 }) {
      this.Tiles();
      Flex({ direction: this.widthVp >= 720 && this.step <= 4 ? FlexDirection.Row : FlexDirection.Column,
        alignItems: ItemAlign.Start, space: { main: LengthMetrics.vp(10) } }) {
        Column({ space: 10 }) {
          this.Trend();
          if (partsTotal(this.data.total) > 0) {
            this.Parts();
          }
          if (this.widthVp < 720 || this.step > 4) {
            this.Details();
          }
        }.width(this.widthVp >= 720 && this.step <= 4 ? '49%' : '100%');
        Column({ space: 10 }) {
          if (this.widthVp >= 720 && this.step <= 4) {
            this.Details();
          }
          this.Distribution();
        }.width(this.widthVp >= 720 && this.step <= 4 ? '49%' : '100%');
      }.width('100%');
      if (this.data.total.unpricedTokens > 0) {
        Text(this.t('Estimates exclude models without prices.', '没有单价的模型不算进费用。'))
          .fontSize(this.points(13)).fontColor(this.palette.ink2);
      }
      Text(this.t('Costs use API prices. Times are local to this device.', '费用按 API 价格估算。时间是这部手机的时区。'))
        .fontSize(this.points(12)).fontColor(this.palette.ink2).width('100%').padding(5);
    }.width('100%');
  }
}
