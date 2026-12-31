import { usageNumberFont, usageTracking } from '../theme/UsageNumbers';
import type { ThemePalette } from '../theme/Palette';
import { UsageFormat, usageText } from './UsageFormat';
import { usageScaleTop } from './UsageStats';
import type { DayRange } from '../state/UsageTypes';
import type { UsageActivity, UsageBreakdownRow, UsageKind, UsageTrendBar, UsageTrendUnit } from './UsageStats';

const AXIS_LABEL_STEPS: number[] = [1, 2, 3, 7, 14, 28, 56, 91];
const AXIS_LABEL_GAP: number = 6;

interface AxisLabel {
  text: string;
  x: number;
  width: number;
}

export interface UsageChartColors {
  series: string[];
  shares: string[];
  parts: string[];
  activity: string[];
  hour: string;
  rest: string;
}

export function usageChartColors(palette: ThemePalette): UsageChartColors {
  if (palette.app === '#141416') {
    return {
      series: ['#3987E5', '#D95926', '#199E70', '#C98500', '#8A939E', '#69727D'],
      shares: ['#FA8F62', '#FA6E28', '#AF5630', '#7A442F', '#50342C'],
      parts: ['#3987E5', '#7BB6F8', '#22B57F', '#EE7444', '#A17DFF'],
      activity: ['#2A2A2D', '#5A2F1D', '#8F4320', '#C9571C', '#FF6A2B'], hour: '#8F4320', rest: '#5A5A5E'
    };
  }
  return {
    series: ['#2A78D6', '#EB6834', '#1BAF7A', '#EDA100', '#7E8792', '#A3AAB3'],
    shares: ['#C14B24', '#FA5615', '#FF9370', '#FFBBA3', '#FFDACD'],
    parts: ['#2A78D6', '#7CB6F4', '#1BAF7A', '#EB6834', '#8B5CF6'],
    activity: ['#F1F1F2', '#FBD9C8', '#F8AD88', '#F47F47', '#E8540F'], hour: '#F8AD88', rest: '#BEBEBE'
  };
}

@Component
export struct UsageBarChart {
  @Prop @Watch('redraw') axisSize: number = 11;
  @Prop @Watch('redraw') bars: UsageTrendBar[] = [];
  @Prop @Watch('redraw') series: string[] = [];
  @Prop @Watch('redraw') colors: string[] = [];
  @Prop @Watch('redraw') palette: ThemePalette;
  @Prop @Watch('redraw') selected: number = -1;
  @Prop @Watch('redraw') kind: UsageKind = 'tokens';
  @Prop @Watch('redraw') dollar: string = '$';
  @Prop @Watch('redraw') unit: UsageTrendUnit = 'day';
  @Prop @Watch('redraw') language: string = 'en';
  @Prop @Watch('redraw') timeOfDay: boolean = false;
  @Prop @Watch('redraw') busyFrom: number = -1;
  @Prop @Watch('redraw') now: number = Date.now();
  onSelect: (from: number) => void = () => {};
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;

  private shownTotal(bar: UsageTrendBar): number {
    return this.series.reduce((sum: number, id: string): number => sum + (bar.byAgent.get(id) ?? 0), 0);
  }

  redraw(): void {
    if (!this.ready) { return; }
    const ctx = this.context;
    const width = ctx.width;
    const height = ctx.height;
    ctx.clearRect(0, 0, width, height);
    const left = 45;
    const plotWidth = width - left - 5;
    const plotHeight = height - 28;
    if (plotWidth <= 0) { return; }
    const values = this.bars.map((bar: UsageTrendBar): number => this.shownTotal(bar));
    const most = values.reduce((peak: number, value: number): number => Math.max(peak, value), 0);
    const top = usageScaleTop(most);
    ctx.font = this.axisSize + 'vp ' + usageNumberFont();
    ctx.letterSpacing = usageTracking(this.axisSize) + 'vp';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 0.5;
    for (let line = 0; line < 3; line++) {
      const y = 6 + plotHeight * line / 2;
      ctx.strokeStyle = this.palette.line;
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(width, y); ctx.stroke();
      ctx.fillStyle = this.palette.ink3;
      const value = top * (1 - line / 2);
      ctx.fillText(value === 0 ? '0' : UsageFormat.axisValue(value, this.kind, this.language, this.dollar), left - 6, y, left - 8);
    }
    ctx.font = '11vp sans-serif';
    ctx.letterSpacing = '0vp';
    const step = plotWidth / Math.max(1, this.bars.length);
    const peak = values.indexOf(most);
    const chartColors = usageChartColors(this.palette);
    for (let index = 0; index < this.bars.length; index++) {
      const bar = this.bars[index];
      const x = left + (index + 0.17) * step;
      const barWidth = Math.max(1, step * 0.66);
      ctx.globalAlpha = this.selected < 0 || this.selected === bar.from ? 1 : 0.35;
      if (!this.timeOfDay && bar.from > this.now) {
        ctx.fillStyle = this.palette.subtle;
        ctx.fillRect(x, plotHeight + 4, barWidth, 2);
        continue;
      }
      let base = 0;
      for (let seriesIndex = 0; seriesIndex < this.series.length; seriesIndex++) {
        const value = bar.byAgent.get(this.series[seriesIndex]) ?? 0;
        const barHeight = value / top * plotHeight;
        ctx.fillStyle = this.timeOfDay ? (index === peak ? this.palette.attDot : chartColors.hour) : this.colors[seriesIndex];
        if (value > 0) {
          const drawnHeight = Math.max(this.timeOfDay ? 2 : 0.5, barHeight - 1);
          ctx.beginPath();
          ctx.roundRect(x, 6 + plotHeight - base - Math.max(barHeight, drawnHeight), barWidth, drawnHeight, 1.5);
          ctx.fill();
        }
        base += barHeight;
      }
      if (this.timeOfDay && values[index] === 0) {
        ctx.fillStyle = chartColors.hour;
        ctx.fillRect(x, plotHeight + 4, barWidth, 2);
      }
      if (this.timeOfDay && this.busyFrom >= 0 && (index - this.busyFrom + 24) % 24 < 9) {
        ctx.fillStyle = this.palette.faint;
        ctx.fillRect(left + index * step, plotHeight + 10, step, 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.palette.ink3;
    ctx.textBaseline = 'bottom';
    const labelStep = AXIS_LABEL_STEPS.find((step: number): boolean => this.bars.length <= step * 5) ??
      Math.max(1, Math.floor(this.bars.length / 5));
    const hours = this.timeOfDay || this.unit === 'hour';
    // The first label sits inside the plot, leaving room for only half of its neighbor.
    const compact = hours && !this.language.startsWith('zh') &&
      step * 6 < 1.5 * ctx.measureText(UsageFormat.hour(0, this.language)).width + AXIS_LABEL_GAP;
    const labels: AxisLabel[] = [];
    for (let index = 0; index < this.bars.length; index++) {
      const bar = this.bars[index];
      const date = new Date(bar.from);
      const hour = this.timeOfDay ? index : date.getHours();
      if (hours ? hour % 6 !== 0 || !this.timeOfDay && date.getMinutes() !== 0 :
        index !== 0 && (index % labelStep !== 0 || index === this.bars.length - 1)) { continue; }
      const label = hours ? UsageFormat.hour(hour, this.language) : this.unit === 'month' ?
        UsageFormat.month(bar.from, this.language) : UsageFormat.day(bar.from, this.language);
      const text = compact ? label.replace(':00', '') : label;
      const span = ctx.measureText(text).width;
      if (span > plotWidth) continue;
      const center = left + (index + 0.5) * step;
      labels.push({ text, width: span, x: Math.max(left, Math.min(center - span / 2, left + plotWidth - span)) });
    }
    ctx.textAlign = 'left';
    let next = left;
    for (let index = 0; index < labels.length; index++) {
      const tick = labels[index];
      if (tick.x < next) continue;
      const end = tick.x + tick.width + AXIS_LABEL_GAP;
      if (index > 0 && index < labels.length - 1 && end > labels[labels.length - 1].x) continue;
      ctx.fillText(tick.text, tick.x, height);
      next = end;
    }
  }

  private pick(x: number, toggle: boolean): void {
    const index = Math.floor((x - 45) / ((this.context.width - 50) / Math.max(1, this.bars.length)));
    const bar = this.bars[index];
    if (index < 0 || !bar || this.shownTotal(bar) <= 0 || !this.timeOfDay && bar.from > this.now) {
      if (toggle) { this.onSelect(-1); }
      return;
    }
    const next = toggle && this.selected === bar.from ? -1 : bar.from;
    if (next !== this.selected) { this.onSelect(next); }
  }

  build() {
    Canvas(this.context).width('100%').height(this.timeOfDay ? 124 : 146)
      .onReady((): void => { this.ready = true; this.redraw(); })
      .onAreaChange((): void => { this.redraw(); })
      .onClick((event: ClickEvent): void => { this.pick(event.x, true); })
      .gesture(GestureGroup(GestureMode.Sequence,
        LongPressGesture({ duration: 250 }),
        PanGesture({ direction: PanDirection.Horizontal, distance: 1 })
          .onActionUpdate((event: GestureEvent): void => {
            if (!this.timeOfDay && event.fingerList[0]) { this.pick(event.fingerList[0].localX, false); }
          })
      ))
      .accessibilityText(usageText(this.language, 'Usage chart', '用量图表'))
      .accessibilityDescription(usageText(this.language, 'Tap a bar to show its usage', '轻点柱状条查看用量'));
  }
}

@Component
export struct UsageDonut {
  @Prop @Watch('redraw') rows: UsageBreakdownRow[] = [];
  @Prop @Watch('redraw') colors: string[] = [];
  @Prop @Watch('redraw') selected: string | null = null;
  @Prop @Watch('redraw') palette: ThemePalette;
  @Prop @Watch('redraw') donutSize: number = 132;
  @Prop language: string = 'en';
  onSelect: (key: string | null) => void = () => {};
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;

  private ringStroke(): number { return this.donutSize <= 120 ? 14 : 16; }

  private ringRadius(): number { return this.donutSize / 2 - this.ringStroke() / 2 - 2; }

  redraw(): void {
    if (!this.ready) { return; }
    const ctx = this.context;
    const size = this.donutSize;
    const center = size / 2;
    const radius = this.ringRadius();
    ctx.clearRect(0, 0, size, size);
    const total = this.rows.reduce((sum: number, row: UsageBreakdownRow): number => sum + (row.value ?? 0), 0);
    let angle = -Math.PI / 2;
    ctx.lineWidth = this.ringStroke();
    for (let index = 0; index < this.rows.length; index++) {
      const row = this.rows[index];
      const length = total > 0 ? (row.value ?? 0) / total * Math.PI * 2 : 0;
      ctx.strokeStyle = this.colors[index];
      ctx.globalAlpha = this.selected === null || this.selected === row.key ? 1 : 0.35;
      if (length > 0) {
        ctx.beginPath();
        const gap = Math.min(0.012, length / 4);
        ctx.arc(center, center, radius, angle + gap, angle + length - gap);
        ctx.stroke();
      }
      angle += length;
    }
    ctx.globalAlpha = 1;
  }

  private pick(x: number, y: number): void {
    const center = this.donutSize / 2;
    const radius = Math.sqrt((x - center) * (x - center) + (y - center) * (y - center));
    const ring = this.ringRadius();
    const half = this.ringStroke() / 2 + 4;
    if (radius < ring - half || radius > ring + half) { this.onSelect(null); return; }
    const share = ((Math.atan2(y - center, x - center) + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
    const total = this.rows.reduce((sum: number, row: UsageBreakdownRow): number => sum + (row.value ?? 0), 0);
    let end = 0;
    for (const row of this.rows) {
      end += (row.value ?? 0) / total;
      if (share < end) { this.onSelect(this.selected === row.key ? null : row.key); return; }
    }
  }

  build() {
    Canvas(this.context).width(this.donutSize).height(this.donutSize)
      .onReady((): void => { this.ready = true; this.redraw(); })
      .onClick((event: ClickEvent): void => { this.pick(event.x, event.y); })
      .accessibilityText(usageText(this.language, 'Usage breakdown', '用量分类'));
  }
}

@Component
export struct UsageHeatmap {
  @Prop @Watch('redraw') activity: UsageActivity;
  @Prop @Watch('redraw') range: DayRange;
  @Prop @Watch('redraw') today: number;
  @Prop @Watch('redraw') selected: number = -1;
  @Prop @Watch('redraw') palette: ThemePalette;
  @Prop @Watch('redraw') language: string = 'en';
  @Prop canPick: boolean = true;
  onSelect: (day: number) => void = () => {};
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;

  redraw(): void {
    if (!this.ready) { return; }
    const ctx = this.context;
    ctx.clearRect(0, 0, ctx.width, ctx.height);
    const colors = usageChartColors(this.palette).activity;
    ctx.font = '11vp sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    let previousMonth = -1;
    let todayIndex = -1;
    let selectedIndex = -1;
    for (let index = 0; index < this.activity.days.length; index++) {
      const day = this.activity.days[index].day;
      const col = Math.floor(index / 7);
      const row = index % 7;
      const x = 5 + col * 13;
      const y = 24 + row * 13;
      if (row === 0) {
        const month = new Date(day).getMonth();
        if (month !== previousMonth) {
          ctx.fillStyle = this.palette.ink3;
          ctx.fillText(UsageFormat.month(day, this.language), x, 2);
          previousMonth = month;
        }
      }
      ctx.fillStyle = colors[this.activity.levels[index]];
      ctx.beginPath(); ctx.roundRect(x, y, 11, 11, 3); ctx.fill();
      if (day === this.today) { todayIndex = index; }
      if (day === this.selected) { selectedIndex = index; }
    }
    const singleDayInRange = this.activity.days.filter((item) => item.day >= this.range.from && item.day < this.range.to).length === 1;
    ctx.strokeStyle = this.palette.ink;
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let index = 0; index < this.activity.days.length; index++) {
      const day = this.activity.days[index].day;
      if (day < this.range.from || day >= this.range.to) { continue; }
      if (singleDayInRange && (day === this.today || day === this.selected)) { continue; }
      const col = Math.floor(index / 7);
      const row = index % 7;
      const x = 5 + col * 13;
      const y = 24 + row * 13;
      ctx.beginPath();
      const first = index === 0 || this.activity.days[index - 1].day < this.range.from;
      const last = index + 1 === this.activity.days.length || this.activity.days[index + 1].day >= this.range.to;
      if (row === 0 || first) { ctx.moveTo(x - 1, y - 1); ctx.lineTo(x + 12, y - 1); }
      if (row === 6 || last) { ctx.moveTo(x - 1, y + 12); ctx.lineTo(x + 12, y + 12); }
      if (index < 7 || this.activity.days[index - 7].day < this.range.from) {
        ctx.moveTo(x - 1, y - 1); ctx.lineTo(x - 1, y + 12);
      }
      if (index + 7 >= this.activity.days.length || this.activity.days[index + 7].day >= this.range.to) {
        ctx.moveTo(x + 12, y - 1); ctx.lineTo(x + 12, y + 12);
      }
      ctx.stroke();
    }
    const outlineCell = (index: number, isSelected: boolean): void => {
      if (index < 0) { return; }
      const col = Math.floor(index / 7);
      const row = index % 7;
      const x = 5 + col * 13;
      const y = 24 + row * 13;
      ctx.strokeStyle = this.palette.card;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(x - 1, y - 1, 13, 13, 4);
      ctx.stroke();
      ctx.strokeStyle = this.palette.ink;
      ctx.lineWidth = isSelected ? 2 : 1.5;
      ctx.beginPath();
      ctx.roundRect(x - 2, y - 2, 15, 15, 5);
      ctx.stroke();
    };
    if (todayIndex >= 0 && todayIndex !== selectedIndex) { outlineCell(todayIndex, false); }
    if (selectedIndex >= 0) { outlineCell(selectedIndex, true); }
  }

  private pick(x: number, y: number): void {
    if (!this.canPick || x < 5 || y < 24) { return; }
    const col = Math.floor((x - 5) / 13);
    const row = Math.floor((y - 24) / 13);
    if (row >= 7 || col >= 53) { return; }
    const day = this.activity.days[col * 7 + row]?.day;
    if (day === undefined || day < this.range.from || day >= this.range.to) { return; }
    this.onSelect(this.selected === day ? -1 : day);
  }

  build() {
    Row({ space: 4 }) {
      Column({ space: 2 }) {
        ForEach([0, 1, 2, 3, 4, 5, 6], (row: number) => {
          Text(this.activity.days[row] && [1, 3, 5].includes(new Date(this.activity.days[row].day).getDay()) ?
            UsageFormat.weekday(new Date(this.activity.days[row].day).getDay(), this.language)
              .charAt(this.language.startsWith('zh') ? 1 : 0) : '')
            .fontSize(10).fontColor(this.palette.ink3).height(11).width(18).maxLines(1);
        });
      }.padding({ top: 24 }).alignItems(HorizontalAlign.Start);
      Scroll() {
        Canvas(this.context).width(699).height(120)
          .onReady((): void => { this.ready = true; this.redraw(); })
          .onClick((event: ClickEvent): void => { this.pick(event.x, event.y); })
          .accessibilityText(usageText(this.language, 'Activity heatmap, past year', '过去一年的活跃热力图'));
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).initialOffset({ xOffset: 699, yOffset: 0 })
        .layoutWeight(1).height(120);
    }.width('100%').alignItems(VerticalAlign.Top);
  }
}
