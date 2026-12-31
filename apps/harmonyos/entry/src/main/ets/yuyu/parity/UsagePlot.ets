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
  @Prop ink: string = '';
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

  private line(values: (number | null)[], width: number, height: number, floor: number): void {
    const c = this.ctx;
    const pitch = width / values.length;
    c.lineWidth = this.mini >= 0 ? 1.6 : 2;
    c.strokeStyle = c.fillStyle = usageStyle(this.dark).chart[0];
    let last = -1;
    let prev = 0;
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (value === null) continue;
      const y = 3 + (height - 6) * (1 - value) / (1 - floor);
      const x = (i + 0.5) * pitch;
      c.globalAlpha = this.held < 0 || this.held === i ? 1 : 0.32;
      if (last === i - 1 && last >= 0) {
        c.beginPath();
        c.moveTo(x - pitch, prev);
        c.lineTo(x, y);
        c.stroke();
      }
      if (this.mini < 0 || i === values.length - 1) this.dot(x, y, this.held === i ? 4 : 2.3);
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
    const h = c.height - (this.clock ? 18 : 0);
    for (let i = 0; i < values.length; i++) {
      const y = h * (values[i] / max * this.progress + (old[i] ?? 0) / previous * (1 - this.progress));
      c.fillStyle = i === peak ? style.chart[0] : style.gray;
      c.fillRect(pitch * i, h - y, pitch * 0.76, y);
      if (this.clock && i % 6 === 0) {
        c.fillStyle = this.ink;
        c.fillText(String(i) + ':00', pitch * i, h + 15);
      }
    }
  }

  private chart(data: UsageCharts): void {
    const c = this.ctx;
    const style = usageStyle(this.dark);
    const width = c.width - 52;
    const height = c.height - 24;
    const step = width / data.bars.length;
    const span = data.ceiling - data.floor;
    c.textAlign = 'right';
    for (let i = 0; i <= 2; i++) {
      const y = height * i / 2;
      c.fillStyle = style.line;
      c.fillRect(0, y, width, 0.6);
      c.fillStyle = this.ink;
      const tick = data.ceiling - span * i / 2;
      c.fillText(data.display(data.index === 3 ? Math.round(tick * 10) / 10 : tick, data.index, true), c.width, y + 4, 48);
    }
    if (data.average !== null) {
      const old = ((this.old.average ?? 0) - this.old.floor) / (this.old.ceiling - this.old.floor);
      const y = height * (1 - old * (1 - this.progress) - (data.average - data.floor) / span * this.progress);
      for (let x = 0; x < width; x += 5) c.fillRect(x, y, 3, 1);
    }
    for (let i = 0; i < data.bars.length; i++) {
      const bar = data.bars[i];
      const x = step * (i + 0.5);
      c.globalAlpha = 1;
      if (i % Math.ceil(data.bars.length / 5) === 0) {
        c.fillStyle = this.ink;
        c.textAlign = i ? 'center' : 'left';
        const d = new Date(bar.at);
        c.fillText(data.unit === 'hour' ? d.getHours() + ':00' : data.unit === 'month' ?
          UsageFormat.month(bar.at, data.language) : (d.getMonth() + 1) + '/' + d.getDate(), i ? x : 0, height + 18, width / 5);
      }
      if (data.index === 3) continue;
      c.globalAlpha = this.held < 0 || this.held === i ? 1 : 0.25;
      let bottom = height;
      const old = this.old.bars[i];
      const w = Math.min(step * 0.75, 24);
      for (let j = 0; j < bar.values.length; j++) {
        const from = (old?.values[j] ?? 0) / this.old.ceiling;
        const h = height * (from * (1 - this.progress) + this.progress * bar.values[j] / data.ceiling);
        if (h <= 0) continue;
        c.fillStyle = style.chart[(data.legends[j].color || 5) - 1];
        c.fillRect(x - w / 2, bottom - h, w, bottom === height ? h : Math.max(0.5, h - 1.5));
        bottom -= h;
      }
    }
    if (data.index === 3) this.line(data.bars.map(b => b.value), width, height, data.floor);
  }

  private paint(): void {
    if (!this.ready) return;
    const data = this.current;
    const c = this.ctx;
    c.clearRect(0, 0, c.width, c.height);
    c.globalAlpha = 1;
    c.font = '11px ' + usageNumberFont(true);
    if (this.history) {
      const colors = usageStyle(this.dark).heat;
      let last = -1;
      for (let i = 0; i < data.levels.length; i++) {
        const date = new Date(data.activity[i].day);
        if (date.getMonth() !== last) {
          last = date.getMonth();
          c.fillStyle = this.ink;
          c.fillText(UsageFormat.month(data.activity[i].day, data.language), Math.floor(i / 7) * this.pitch, 12, this.pitch * 3);
        }
        c.fillStyle = colors[data.levels[i]];
        c.fillRect(Math.floor(i / 7) * this.pitch, 18 + i % 7 * this.pitch, this.pitch - 2, this.pitch - 2);
      }
    } else if (this.clock) {
      this.simple(data.hours, data.busiest);
    } else if (this.mini >= 0) {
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
      this.onHold(Math.max(0, Math.min(n - 1, Math.floor(point.x * n / (this.ctx.width - 52)))));
    }
  }

  build() {
    Canvas(this.ctx).width('100%').height(this.mini >= 0 ? 28 : this.history ? 18 + 7 * this.pitch : this.clock ? 90 : 150)
      .onReady((): void => { this.current = this.read(); this.ready = true; this.paint(); })
      .onSizeChange((): void => this.paint()).onTouch((event: TouchEvent): void => this.touch(event));
  }
}
