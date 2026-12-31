import { UsageFormat } from '../../components/UsageFormat';
import { usageNumberFont } from '../../theme/UsageNumbers';
import { UsageCharts } from './UsageCharts';
import { usageStyle } from './UsageStyle';

function eased(time: number): number {
  let low = 0;
  let high = 1;
  for (let i = 0; i < 10; i++) {
    const t = (low + high) / 2;
    const x = t * (0.66 + t * (-0.24 + t * 0.58));
    if (x > time) high = t;
    else low = t;
  }
  return 1 - Math.pow(1 - high, 3);
}

@Component
export struct UsagePlot {
  read: () => UsageCharts = (): UsageCharts => new UsageCharts();
  @Prop @Watch('refresh') version: number = 0;
  @Prop @Watch('paint') held: number = -1;
  @Prop @Watch('paint') dark: boolean = false;
  @Prop @Watch('paint') ink: string = '';
  @Prop @Watch('paint') axis: string = '';
  @Prop @Watch('paint') selected: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop mini: number = -1;
  @Prop clock: boolean = false;
  @Prop @Watch('paint') pitch: number = 12;
  @Prop history: boolean = false;
  onHold: (index: number) => void = () => {};
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private timer: number = -1;
  private progress: number = 1;
  private old: UsageCharts = new UsageCharts();
  private current: UsageCharts = new UsageCharts();
  private startY: number = 0;
  private tracking: boolean = false;
  private plotWidth: number = 0;

  aboutToDisappear(): void { clearInterval(this.timer); }

  private refresh(): void {
    clearInterval(this.timer);
    this.old = this.current;
    this.current = this.read();
    this.progress = 1;
    if (!this.ready || this.reduceMotion || this.history || this.mini >= 0 || !this.old.bars.length) {
      this.paint();
      return;
    }
    const start = Date.now();
    this.timer = setInterval((): void => {
      const t = Math.min(1, (Date.now() - start) / 420);
      this.progress = eased(t);
      this.paint();
      if (t >= 1) clearInterval(this.timer);
    }, 16);
  }

  private dot(x: number, y: number, size: number): void {
    const c = this.ctx;
    c.beginPath();
    c.arc(x, y, size, 0, Math.PI * 2);
    c.fill();
  }

  private block(x: number, y: number, w: number, h: number, radius: number, squareBase: boolean = false): void {
    if (h <= 0 || w <= 0) return;
    const c = this.ctx;
    const r = Math.min(w / 2, h / 2, radius);
    const b = squareBase ? 0 : r;
    c.beginPath();
    c.moveTo(x, y + r);
    c.arcTo(x, y, x + w, y, r);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, b);
    c.arcTo(x, y + h, x, y, b);
    c.closePath();
    c.fill();
  }

  private line(values: (number | null)[], width: number, height: number, floor: number): void {
    const c = this.ctx;
    const style = usageStyle(this.dark);
    const pitch = width / values.length;
    const mini = this.mini >= 0;
    c.lineWidth = mini ? 1.8 : 2;
    c.strokeStyle = mini ? (this.selected ? style.blue : style.gray) : style.chart[0];
    c.lineCap = 'round';
    const mark = this.held >= 0 ? this.held : values.length - 1;
    let last = -1;
    let prev = 0;
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (value === null) continue;
      const y = 3 + (height - 6) * (1 - value) / (1 - floor);
      const x = (i + 0.5) * pitch;
      c.globalAlpha = mini ? (this.selected ? 0.6 : 1) * (this.held < 0 ? 1 : 0.45) :
        this.held < 0 || this.held === i ? 1 : 0.32;
      if (last === i - 1 && last >= 0) {
        c.beginPath();
        c.moveTo(x - pitch, prev);
        c.lineTo(x, y);
        c.stroke();
      }
      if (i === mark || ((last < 0 || last !== i - 1) && (i + 1 === values.length || values[i + 1] === null))) {
        c.globalAlpha = 1;
        c.fillStyle = mini ? style.blue : style.chart[0];
        this.dot(x, y, i !== mark ? 1.5 : mini ? 2.6 : 4);
      }
      prev = y;
      last = i;
    }
  }

  private simple(values: number[], peak: number): void {
    const c = this.ctx;
    const style = usageStyle(this.dark);
    const pitch = c.width / values.length;
    const max = values.reduce((a, b) => Math.max(a, b), 0.00001);
    const old = this.old.hours;
    const previous = old.reduce((a, b) => Math.max(a, b), 0.00001);
    const h = c.height - (this.clock ? 21 : 0);
    for (let i = 0; i < values.length; i++) {
      const y = h * (values[i] / max * this.progress + (old[i] ?? 0) / previous * (1 - this.progress));
      if (this.clock) {
        c.globalAlpha = i === peak ? 1 : 0.17;
        c.fillStyle = i === peak ? style.peak : this.ink;
        this.block(pitch * i, h - y, pitch - 3, y, 2.5, true);
      } else {
        const highlighted = i === (this.held < 0 ? peak : this.held);
        c.globalAlpha = highlighted ? 1 : (this.selected ? 0.46 : 1) * (this.held < 0 ? 1 : 0.45);
        c.fillStyle = highlighted ? style.chart[0] : this.selected ? style.blue : style.gray;
        c.fillRect(pitch * i, h - y, pitch * 0.72, y);
      }
    }
    if (this.clock) {
      c.globalAlpha = 1;
      c.fillStyle = this.axis;
      for (let i = 0; i <= 24; i += 6) {
        c.textAlign = i === 0 ? 'left' : i === 24 ? 'right' : 'center';
        c.fillText(String(i) + ':00', pitch * i, h + 17);
      }
    }
  }

  private axisLabel(data: UsageCharts, i: number): string {
    const at = data.bars[i].at;
    const d = new Date(at);
    if (data.unit === 'hour') return d.getHours() + ':00';
    if (data.unit === 'month') return UsageFormat.month(at, data.language);
    if (data.unit === 'day' && data.endsToday && i === data.bars.length - 1) {
      return data.language.startsWith('zh') ? '今天' : 'Today';
    }
    if (data.language.startsWith('zh')) {
      return (i > 0 && d.getMonth() === new Date(data.bars[0].at).getMonth() ? '' : (d.getMonth() + 1) + '月') + d.getDate() + '日';
    }
    return (d.getMonth() + 1) + '/' + d.getDate();
  }

  private chart(data: UsageCharts): void {
    const c = this.ctx;
    const style = usageStyle(this.dark);
    const span = data.ceiling - data.floor;
    const labels: string[] = [];
    let margin = 34;
    for (let i = 0; i <= 2; i++) {
      const tick = data.ceiling - span * i / 2;
      const label = tick === 0 && data.index !== 3 ? '0' :
        data.display(data.index === 3 ? Math.round(tick * 10) / 10 : tick, data.index, true);
      labels.push(label);
      margin = Math.max(margin, c.measureText(label).width + 6);
    }
    const width = c.width - Math.min(margin, c.width / 3);
    this.plotWidth = width;
    const height = c.height - 32;
    const count = data.bars.length;
    const step = width / count;
    c.save();
    c.translate(0, 8);
    c.textAlign = 'right';
    for (let i = 0; i <= 2; i++) {
      const y = height * i / 2;
      c.fillStyle = style.line;
      c.fillRect(0, y, width, 0.6);
      c.fillStyle = this.axis;
      c.fillText(labels[i], c.width, y + 4, c.width - width - 4);
    }
    const ticks = Math.min(count, width < 270 ? 4 : 5);
    for (let j = 0; j < ticks; j++) {
      const i = Math.floor((count - 1) * j / Math.max(1, ticks - 1));
      c.textAlign = j === 0 ? 'left' : j === ticks - 1 ? 'right' : 'center';
      c.fillText(this.axisLabel(data, i), j === 0 ? 0 : j === ticks - 1 ? width : (i + 0.5) * step, height + 20, width / ticks);
    }
    for (let i = 0; i < count && data.index !== 3; i++) {
      const bar = data.bars[i];
      const x = step * (i + 0.5);
      c.globalAlpha = this.held < 0 || this.held === i ? 1 : 0.25;
      let bottom = height;
      const old = this.old.bars[i];
      const w = Math.min(Math.max(step - 3, step * 0.45), 24);
      let top = bar.values.length - 1;
      while (top > 0 && !bar.values[top] && (this.progress === 1 || !old?.values[top])) top--;
      for (let j = 0; j < bar.values.length; j++) {
        const from = (old?.values[j] ?? 0) / this.old.ceiling;
        const h = height * (from * (1 - this.progress) + this.progress * bar.values[j] / data.ceiling);
        if (h <= 0) continue;
        c.fillStyle = style.chart[(data.legends[j].color || 5) - 1];
        this.block(x - w / 2, bottom - h, w, bottom === height ? h : Math.max(0.5, h - 1.5),
          j === top ? 2.8 : 0.5, j === top);
        bottom -= h;
      }
    }
    if (data.index === 3) this.line(data.bars.map(b => b.value), width, height, data.floor);
    if (data.average !== null) {
      const old = ((this.old.average ?? 0) - this.old.floor) / (this.old.ceiling - this.old.floor);
      const y = height * (1 - old * (1 - this.progress) - (data.average - data.floor) / span * this.progress);
      c.fillStyle = this.ink;
      c.globalAlpha = 0.45;
      for (let x = 0; x < width; x += 5) c.fillRect(x, y, 3, 1.3);
    }
    c.restore();
  }

  private paint(): void {
    if (!this.ready) return;
    const data = this.current;
    const c = this.ctx;
    c.clearRect(0, 0, c.width, c.height);
    c.globalAlpha = 1;
    c.font = '11.5px ' + usageNumberFont(true);
    if (this.history) {
      const colors = usageStyle(this.dark).heat;
      let last = -1;
      let textEnd = -1;
      for (let i = 0; i < data.levels.length; i++) {
        const date = new Date(data.activity[i].day);
        const x = Math.floor(i / 7) * this.pitch;
        if (date.getMonth() !== last && x > textEnd) {
          last = date.getMonth();
          c.fillStyle = this.ink;
          const label = UsageFormat.month(data.activity[i].day, data.language);
          textEnd = x + c.measureText(label).width + 4;
          if (textEnd <= c.width + 4) c.fillText(label, x, 12, this.pitch * 3);
        }
        c.fillStyle = colors[data.levels[i]];
        this.block(x, 18 + i % 7 * this.pitch, this.pitch - 2.6, this.pitch - 2.6, 3);
      }
    } else if (this.clock) {
      this.simple(data.hours, data.busiest);
    } else if (this.mini >= 0) {
      if (c.width < 34) return;
      const values = (data.unit === 'hour' ? data.bars.map(bar => bar.parts) : data.daily).map(p => data.value(p, this.mini));
      if (this.mini === 3) this.line(values, c.width, c.height, Math.max(0, values.reduce<number>((min: number, v) => Math.min(min, v ?? 1), 1) - 0.05));
      else this.simple(values.map(v => v ?? 0), data.endsToday ? values.length - 1 : -1);
    } else if (data.bars.length > 0 && c.width > 52) this.chart(data);
  }

  private touch(event: TouchEvent): void {
    if (this.clock || this.mini >= 0) return;
    const point = event.changedTouches[0];
    if (this.history) {
      if (event.type === TouchType.Up && point && point.y >= 18) {
        this.onHold(Math.floor(point.x / this.pitch) * 7 + Math.floor((point.y - 18) / this.pitch));
      }
      return;
    }
    if (event.type === TouchType.Down && point) {
      this.startY = point.y;
      this.tracking = true;
    }
    if (!this.tracking) return;
    if (!point || Math.abs(point.y - this.startY) > 12 || event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.tracking = false;
      this.onHold(-1);
    } else {
      const n = this.current.bars.length;
      this.onHold(Math.max(0, Math.min(n - 1, Math.floor(point.x * n / Math.max(1, this.plotWidth)))));
    }
  }

  build() {
    Canvas(this.ctx).width('100%').height(this.mini >= 0 ? 28 : this.history ? 18 + 7 * this.pitch : this.clock ? 85 : 182)
      .onReady((): void => { this.current = this.read(); this.ready = true; this.paint(); })
      .onSizeChange((): void => this.paint()).onTouch((event: TouchEvent): void => this.touch(event));
  }
}
