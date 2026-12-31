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
  @Prop @Watch('fitLegend') step: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop @Watch('refresh') language: string = 'en';
  @Prop @Watch('refresh') revision: number = 0;
  @Prop @Watch('refresh') index: number = 0;
  @Prop @Watch('refresh') agent: string = '';
  @Prop @Watch('refresh') selection: string = '';
  @Prop dimension: UsageDimension | null = null;
  @Prop @Watch('fitLegend') widthVp: number = 390;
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
  private icons: string[] = ['chart-line', 'arrow-up', 'money', 'database'];
  @State private legendWidth: number = 0;
  @State private legendColumns: number = 1;

  aboutToAppear(): void { this.refresh(); }

  private refresh(): void {
    const page = this.read();
    if (!page) return;
    this.data = new UsageCharts(page, this.names(), this.agent, this.index, this.groups[this.group],
      this.currency, this.language, this.catalog(), this.selection);
    this.version++;
    this.held = -1;
    this.day = -1;
    this.fitLegend();
  }

  private t(en: string, zh: string): string { return usageText(this.language, en, zh); }
  private points(n: number): number { return scaledFont(n, this.step); }
  private pitch(): number {
    const width = this.widthVp >= 720 && this.step <= 4 ? (this.widthVp - 32) * 0.49 : this.widthVp - 32;
    return Math.max(8, (width - 37 + 2.6) / 26);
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
      metric.toLowerCase(), (unit === 'hour' ? '每小时' : unit === 'month' ? '每月' : unit === 'week' ? '每周' : '每天') +
      (this.index === 0 ? '的 ' : '的') + metric);
  }

  private heldTitle(): string {
    const bar = this.data.bars[this.held];
    if (!bar) return '';
    if (this.data.unit === 'hour') return UsageFormat.hourSpan(new Date(bar.at).getHours(), this.language);
    return this.t(UsageFormat.weekdayDay(bar.at, this.language),
      UsageFormat.day(bar.at, this.language, bar.at) + ' ' + UsageFormat.weekday(new Date(bar.at).getDay(), this.language));
  }

  private value(i: number): string {
    const value = this.data.figure(this.data.bars[this.held]?.parts ?? this.data.total, i);
    return i === 2 ? value.replace(/\.00(?= \+ |$)/g, '') : value;
  }

  private side(i: number): string {
    if (this.held >= 0) return this.index === i ? this.heldTitle() : '';
    if (this.selection || this.agent) {
      const legend = this.data.legends.find(s => s.key === this.selection || s.agents.includes(this.agent));
      return legend && i === this.index ? this.legendName(legend) : '';
    }
    return this.data.difference(i);
  }

  private spoken(i: number): string {
    const side = this.side(i);
    const prefix = this.held >= 0 || this.selection || this.agent ? ', ' : this.t(', vs previous period ', '，比上一段 ');
    return this.metric(i) + ', ' + this.value(i) + (side ? prefix + side : '');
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
    if (s.key === 'google') return 'Google';
    if (s.key === 'claude') return 'Claude';
    const title = usageHarness(s.key);
    return title === 'Agent' && !s.key.includes('@') ? s.key.split('~')[0] : title;
  }

  private legendValue(s: UsageSeries, held: number): string {
    return this.data.display(this.data.value(this.data.groupParts(s,
      this.data.bars[held]?.agents ?? this.data.all)));
  }

  private fitLegend(): void {
    const n = this.data.legends.length;
    if (!this.legendWidth || this.step > 4 || n <= 1) {
      this.legendColumns = 1;
      return;
    }
    if (this.widthVp < 392 || n > 4) {
      this.legendColumns = 2;
      return;
    }
    const ui = this.getUIContext();
    let needed = (n - 1) * 6;
    for (const s of this.data.legends) {
      needed += 15 + 12 + ui.px2vp(Number(ui.getMeasureUtils().measureTextSize({
        textContent: this.legendName(s), fontSize: this.points(13.5) + 'fp', maxLines: 1,
      }).width)) + ui.px2vp(Number(ui.getMeasureUtils().measureTextSize({
        textContent: this.legendValue(s, -1), fontFamily: usageNumberFont(), fontSize: this.points(14) + 'fp', maxLines: 1,
      }).width));
    }
    this.legendColumns = needed <= this.legendWidth ? n : 2;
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
    if (i === 2) {
      const value = this.value(i);
      const split = value.indexOf(' + ');
      return split < 0 ? '' : value.slice(split);
    }
    const match = /(万亿|万|亿|%|[KMBT])$/.exec(this.value(i));
    return match?.[1] ?? '';
  }

  private numeral(i: number): string {
    const value = this.value(i);
    return value.slice(0, value.length - this.unit(i).length);
  }

  @Builder
  private NumberLabel($$: FigureLabel) {
    Text($$.value).fontFamily(usageNumberFont()).fontWeight(600).fontColor(this.palette.ink)
      .fontSize(this.points($$.points)).letterSpacing(usageTracking(this.points($$.points))).maxLines(1)
      .maxFontSize(this.points($$.points)).minFontSize(9).flexShrink(1);
  }

  @Builder
  private Title($$: FigureTitle) {
    Row({ space: 5 }) {
      Text($$.name).fontSize(this.points(16)).fontWeight(600).fontColor(this.palette.ink).flexShrink(1);
      if (!$$.time && !$$.savings && this.index === 2 && this.data.currencies.length > 1) {
        UsagePicker({ labels: this.data.currencyLabels(), index: this.data.currencies.indexOf(this.data.currency),
          heightVp: 26, points: 13, palette: this.palette, dark: this.dark, reduceMotion: this.reduceMotion, step: this.step,
          onPick: (i: number): void => { this.currency = this.data.currencies[i]; this.refresh(); } })
          .width(this.currencyWidth()).margin({ left: 5 });
      }
      Blank();
      if ($$.note) {
        Text($$.note).fontSize(this.points(13)).fontColor(this.palette.ink3).flexShrink(1);
      }
      if ($$.value) {
        Text($$.value).fontColor($$.savings ? this.palette.success : $$.time ? this.palette.ink3 : this.palette.ink)
          .fontFamily($$.time ? 'sans-serif' : usageNumberFont()).fontSize(this.points($$.time ? 13 : 14))
          .fontWeight($$.time ? FontWeight.Normal : 600)
          .letterSpacing($$.time ? 0 : usageTracking(this.points(14))).flexShrink(1);
      }
    }.width('100%').constraintSize({ minHeight: 22 });
  }

  private currencyWidth(): number {
    const labels = this.data.currencyLabels();
    const letters = labels.reduce((n, label) => Math.max(n, label.length), 1);
    return Math.min((20 + this.points(8 * letters)) * labels.length + 4, this.widthVp * 0.35);
  }

  @Builder
  private Tile(i: number) {
    Column({ space: 6 }) {
      Row({ space: this.widthVp < 392 ? 5 : 6 }) {
        YuyuIcon({ icon: this.icons[i], iconSize: 16, tint: this.palette.ink2 }).rotate({ angle: i === 1 ? 45 : 0 });
        Text(this.metric(i)).fontColor(this.index === i ? this.palette.ink : this.palette.ink2)
          .fontSize(this.points(14)).maxLines(1).minFontSize(10)
          .maxFontSize(this.points(14)).flexShrink(1);
        Blank();
        Text(this.side(i))
          .fontSize(this.points(13)).minFontSize(9).maxFontSize(this.points(13)).fontColor(this.palette.ink3)
          .maxLines(1).flexShrink(1);
      }.width('100%').constraintSize({ minHeight: 20 });
      Row({ space: 1 }) {
        this.NumberLabel({ value: this.numeral(i), points: this.widthVp < 392 ? 25 : 28 });
        if (this.unit(i)) {
          Text(this.unit(i)).fontSize(this.points(15)).fontColor(this.palette.ink).fontWeight(600)
            .fontFamily(usageNumberFont()).maxLines(1).margin({ bottom: 2 })
            .minFontSize(10).maxFontSize(this.points(15)).flexShrink(1);
        }
        Stack({ alignContent: Alignment.End }) {
          UsagePlot({ read: (): UsageCharts => this.data, version: this.version, mini: i,
            selected: this.index === i, held: this.data.unit === 'day' || this.data.unit === 'hour' ? this.held : -1,
            dark: this.dark, reduceMotion: this.reduceMotion }).width('100%').constraintSize({ maxWidth: 76 });
        }.layoutWeight(1).margin({ left: this.widthVp < 392 ? 7 : 9, bottom: 6 });
      }.width('100%').alignItems(VerticalAlign.Bottom);
    }.width(this.cell()).height(this.heightVp()).justifyContent(FlexAlign.Center)
      .padding({ top: 12, left: this.widthVp < 392 ? 12 : 14, right: this.widthVp < 392 ? 12 : 14, bottom: 9 })
      .backgroundColor(usageStyle(this.dark).card)
      .border({ width: 0.5, color: usageStyle(this.dark).border }).borderRadius(18)
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 })
      .scale({ x: !this.reduceMotion && this.pressed === i ? 0.965 : 1, y: !this.reduceMotion && this.pressed === i ? 0.965 : 1 })
      .accessibilityGroup(true).accessibilitySelected(this.index === i).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.spoken(i))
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
    Column() {
      this.Title({ name: this.label(), note: this.index === 3 ? this.t('Average', '平均') :
        this.data.unit === 'day' ? this.t('Daily avg', '日均') : this.t('Average', '平均'), value: this.data.display(this.data.average) });
      UsagePlot({ read: (): UsageCharts => this.data, version: this.version, ink: this.palette.ink, axis: this.palette.ink3, dark: this.dark,
        reduceMotion: this.reduceMotion, held: this.held, onHold: (i: number): void => { this.held = i; } })
        .margin({ top: 9, bottom: 15 });
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, space: { cross: LengthMetrics.vp(9) } }) {
        ForEach(this.data.legends, (s: UsageSeries) => {
          Row({ space: 6 }) {
            if (s.color) {
              AgentMark({ agentId: s.key === 'google' ? 'antigravity' : s.agents[0],
                agentName: this.legendName(s), markSize: 15, isDark: this.dark, ink: this.palette.ink });
            } else {
              Row().width(9).height(9).borderRadius(3).backgroundColor(usageStyle(this.dark).gray);
            }
            Text(this.legendName(s)).maxLines(1).fontSize(this.points(13.5)).fontColor(this.palette.ink2)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
            if (this.legendColumns < this.data.legends.length) {
              Blank();
            }
            this.NumberLabel({ value: this.legendValue(s, this.held), points: 14 });
          }.width(this.legendColumns === 1 ? '100%' : this.legendColumns < this.data.legends.length ?
            'calc(50% - 13vp)' : 'auto').constraintSize({ minHeight: 18 })
            .opacity(this.selection ? (this.selection === s.key ? 1 : 0.38) :
              !this.agent || s.agents.includes(this.agent) ? 1 : 0.38)
            .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => {
              if (this.selection === s.key || s.agents.includes(this.agent)) this.onAgent('');
              else if (!s.color) this.onOther(s.agents);
              else if (s.agents.length > 1) this.onSeries(s.key, this.legendName(s));
              else this.onAgent(s.agents[0]);
            });
        }, (s: UsageSeries): string => this.version + '/' + s.key);
      }.width('100%').onSizeChange((_old, size): void => {
        this.legendWidth = Number(size.width);
        this.fitLegend();
      });
    }.width('100%').padding({ left: 18, right: 18, top: 15, bottom: 15 }).borderRadius(22)
      .backgroundColor(usageStyle(this.dark).card).border({ width: 0.5, color: usageStyle(this.dark).border })
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 });
  }

  @Builder
  private Parts() {
    Column({ space: 12 }) {
      this.Title({ name: this.t('Token breakdown', 'Token 构成'), note: usageMoney(this.data.total, this.language, true) ?
        this.t('Cache saved', '缓存省了') : '', value: usageMoney(this.data.total, this.language, true), savings: true });
      Row({ space: 2 }) {
        ForEach(this.amounts(), (amount: number, i: number) => {
          if (amount > 0) {
            Row().height(10).layoutWeight(amount).borderRadius(2).backgroundColor(usageStyle(this.dark).parts[i]);
          }
        }, (amount: number, i: number): string => i + '/' + amount);
      }.width('100%').borderRadius(5).clip(true);
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach([this.t('Cache read', '缓存读取'), this.t('Cache write', '缓存写入'), this.t('Input', '输入'),
          this.t('Output', '输出'), this.t('Reasoning', '推理')], (label: string, i: number) => {
          Row({ space: 7 }) {
            Row().width(8).height(8).borderRadius(2.5).backgroundColor(usageStyle(this.dark).parts[i]);
            Text(label).fontSize(this.points(13.5)).fontColor(this.palette.ink2).flexShrink(1);
            Blank();
            this.NumberLabel({ value: UsageFormat.figure(this.amounts()[i], this.language), points: 14 });
          }.width(this.step > 4 ? '100%' : '50%').constraintSize({ minHeight: 26 })
            .padding({ left: this.step <= 4 && i % 2 ? 13 : 0, right: this.step > 4 || i % 2 ? 0 : 13 });
        });
      }.width('100%');
    }.width('100%').padding({ top: 15, left: 18, right: 18, bottom: 15 }).borderRadius(22)
      .backgroundColor(usageStyle(this.dark).card)
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 })
      .border({ width: 0.5, color: usageStyle(this.dark).border });
  }

  @Builder
  private Details() {
    Column() {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center,
        space: { cross: LengthMetrics.vp(8) } }) {
        Text(this.t('Breakdown', '明细')).fontSize(this.points(16)).fontColor(this.palette.ink).fontWeight(600);
        UsagePicker({ labels: this.breakdownLabels(), index: this.group, heightVp: 30, points: 13, palette: this.palette,
          dark: this.dark, reduceMotion: this.reduceMotion, step: this.step, onPick: (i: number): void => {
            this.group = i; this.expanded = false; this.refresh();
          } }).width(Math.min(this.widthVp - 70, 70 + this.points(this.language.startsWith('zh') ? 93 : 138)));
      }.width('100%').margin({ bottom: 6 });
      ForEach(this.data.rows.slice(0, this.expanded ? this.data.rows.length : 5), (row: ChartRow, i: number) => {
        if (i > 0) {
          Divider().strokeWidth(0.5).color(usageStyle(this.dark).line);
        }
        Column({ space: 8 }) {
          Row() {
            Text(row.name).fontColor(this.palette.ink).fontSize(this.points(15)).maxLines(this.step > 4 ? 2 : 1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1).margin({ right: 8 });
            if (row.value !== null || this.index !== 2) {
              Text(this.index === 2 ? this.data.figure(row.parts, 0) : this.data.figure(row.parts, 2))
                .fontColor(this.palette.ink3).fontSize(this.points(14)).fontFamily(usageNumberFont(true))
                .constraintSize({ maxWidth: '40%' }).textAlign(TextAlign.End);
              Row() {
                this.NumberLabel({ value: this.data.display(row.value), points: 15 });
              }.width(this.points(66)).justifyContent(FlexAlign.End);
            } else {
              Text(this.t('Unpriced', '无价格')).fontSize(this.points(13)).fontColor(this.palette.ink3);
            }
          }.width('100%').constraintSize({ minHeight: 20 });
          Row() {
            Row().height(5).borderRadius(3).backgroundColor(this.detailColor(row))
              .width(this.share(row) * 100 + '%')
              .opacity(row.color !== undefined ? 1 : 0.24 + 0.76 * Math.sqrt(Math.min(1, this.share(row) / 0.7)));
          }.width('100%').height(5).borderRadius(3).backgroundColor(usageStyle(this.dark).rail);
        }.padding({ top: 10, bottom: 11 }).accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.detail(row));
      }, (r: ChartRow, i: number): string => this.version + '/' + i + '/' + r.key);
      if (this.data.rows.length > 5) {
        Row({ space: 4 }) {
          Text(this.expanded ? this.t('Show less', '收起') : this.t('Show ' + (this.data.rows.length - 5) + ' more',
            '另外 ' + (this.data.rows.length - 5) + ' 个' + this.breakdownLabels()[this.group]))
            .fontSize(this.points(13)).fontColor(this.palette.ink3);
          if (!this.expanded) {
            YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.ink3 });
          }
        }.padding(6).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => { this.expanded = !this.expanded; });
      }
    }.padding({ top: 15, left: 18, right: 18, bottom: 7 }).width('100%')
      .backgroundColor(usageStyle(this.dark).card).borderRadius(22)
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 })
      .border({ width: 0.5, color: usageStyle(this.dark).border });
  }

  private detailColor(row: ChartRow): string {
    const style = usageStyle(this.dark);
    return row.color === undefined ? style.heat[4] : style.chart[(row.color || 5) - 1];
  }

  private share(row: ChartRow): number {
    return Math.min(1, (row.value ?? 0) / Math.max(0.000001, this.index === 3 ? 1 : this.data.value(this.data.total) ?? 0));
  }

  @Builder
  private Activity() {
    Column({ space: 12 }) {
      Row({ space: 4 }) {
        Text(this.t('Activity', '活动')).fontSize(this.points(16)).fontColor(this.palette.ink).fontWeight(600);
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
        UsagePlot({ read: (): UsageCharts => this.data, version: this.version, history: true, dark: this.dark, pitch: this.pitch(), ink: this.palette.ink3,
          onHold: (i: number): void => { this.day = i < this.data.activity.length ? i : -1; } })
          .width(Math.ceil(this.data.activity.length / 7) * this.pitch() - 2.6);
      }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
        .onAppear((): void => this.scroll.scrollEdge(Edge.End));
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.factLabels(), (name: string, i: number) => {
          Column({ space: 4 }) {
            Text(name).fontSize(this.points(13)).fontColor(this.palette.ink3);
            if (i === 2) {
              Text(this.data.facts[i]).fontSize(this.points(17)).fontWeight(600).fontColor(this.palette.ink);
            } else {
              Row({ space: 2 }) {
                this.NumberLabel({ value: this.data.facts[i], points: 17 });
                if (i === 1 || i === 4 || i === 3) {
                  Text(i === 3 ? '/ 365' : this.t(this.data.facts[i] === '1' ? 'day' : 'days', '天'))
                    .fontSize(this.points(i === 3 ? 13 : 17)).fontWeight(i === 3 ? FontWeight.Normal : 600)
                    .fontColor(i === 3 ? this.palette.ink3 : this.palette.ink);
                }
              }
            }
          }.width(this.step > 4 ? '50%' : '33.33%').alignItems(HorizontalAlign.Start).padding({ top: 6, bottom: 5 });
        });
      }.width('100%');
    }.width('100%').padding({ top: 15, left: 18, right: 18, bottom: 12 }).borderRadius(22)
      .backgroundColor(usageStyle(this.dark).card)
      .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 })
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
          reduceMotion: this.reduceMotion, ink: this.palette.ink, axis: this.palette.ink3 });
      }.width('100%').padding({ top: 15, left: 18, right: 18, bottom: 15 }).borderRadius(22)
        .backgroundColor(usageStyle(this.dark).card)
        .shadow({ radius: 3, color: usageStyle(this.dark).shadow, offsetY: 1 })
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
