import { AgentMark } from '../../components/AgentMark';
import { usageLimitsText } from '../../state/UsageLimitsFormat';
import type { ThemePalette } from '../../theme/Palette';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { scaledFont } from '../../theme/Typography';
import { usageStyle } from './UsageStyle';
import { QuotaBoard } from './QuotaBoard';
import type { MapBand, MapCell, QuotaItem } from './QuotaBoard';

@Component
export struct QuotaMap {
  read: () => QuotaBoard = (): QuotaBoard => new QuotaBoard();
  onOpen: (key: string) => void = () => {};
  @Prop @Watch('draw') revision: number = 0;
  @Prop @Watch('draw') dark: boolean = false;
  @Prop @Watch('draw') filter: string = '';
  @Prop palette: ThemePalette;
  @Prop step: number = 2;
  @Prop language: string = 'en';
  @Prop left: boolean = false;
  @State private selected: string = '';
  @State private contentWidth: number = 372;
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private startX: number = 0;
  private startY: number = 0;
  private pressed: string = '';
  private moved: boolean = false;
  private points: Map<number, MapCell[]> = new Map();
  @State private heldX: number = 0;
  @State private heldY: number = 0;

  private snapshot(): QuotaBoard {
    // The parent owns the full board. Only the revision crosses the component boundary.
    const version = this.revision;
    return this.read();
  }

  private t(en: string, zh: string): string { return usageLimitsText(this.language, en, zh); }
  private font(n: number): number { return scaledFont(n, this.step); }
  private held(): QuotaItem | undefined { return this.snapshot().items.get(this.selected); }
  private headingLines(): number {
    const width = this.contentWidth * 14 / this.font(14);
    return width < 230 ? 3 : width < 320 || !this.language.startsWith('zh') ? 2 : 1;
  }

  private detail(): string {
    const item = this.held();
    if (!item) return '';
    const parts = [item.tier];
    const w = item.primary;
    if (w && !item.blocked) {
      if (w.usedUp) {
        parts.push(item.focus);
      } else {
        const figure = w.percent + '%';
        parts.push(this.left ? this.t(w.name + ' ' + figure + ' left', w.name + '剩余 ' + figure) :
          this.t(w.name + ' ' + figure + ' used', w.name + '用了 ' + figure));
      }
    }
    const prefix = parts.filter(s => !!s).join(' · ');
    return prefix && item.note ? prefix + this.t(', ', '，') : prefix;
  }

  private statusColor(): string {
    const item = this.held();
    if (!item) return this.palette.ink3;
    const style = usageStyle(this.dark);
    if (item.facts.attention === 'login') return style.warning;
    if (item.blocked || item.state === 'used' || item.card.state === 'failed' || item.card.limitsError) {
      return style.danger;
    }
    return item.state === 'early' ? style.warning : this.palette.ink;
  }

  private radius(): number {
    const side = this.snapshot().size;
    return side >= 14 ? 4 : side >= 10 ? 3 : 1.7;
  }

  private draw(): void {
    if (!this.ready) return;
    const board = this.read();
    const style = usageStyle(this.dark);
    const c = this.context;
    c.clearRect(0, 0, c.width, c.height);
    const radius = this.radius();
    const filter = this.filter;
    const selected = this.selected;
    this.points.clear();
    for (const cell of board.cells) {
      const top = Math.floor(cell.y);
      const row: MapCell[] = this.points.get(top) ?? [];
      row.push(cell);
      this.points.set(top, row);
      if (cell.id === selected) {
        this.heldX = cell.x;
        this.heldY = cell.y;
      }
      c.globalAlpha = !filter || filter === cell.state ? 1 : 0.15;
      c.beginPath();
      if (cell.color === 'need') {
        c.lineWidth = 1.5;
        c.strokeStyle = style.rings[2];
        c.roundRect(cell.x + 0.75, cell.y + 0.75, board.size - 1.5, board.size - 1.5, radius);
        c.stroke();
      } else {
        if (typeof cell.color === 'number') c.globalAlpha *= style.shades[cell.color];
        c.fillStyle = cell.color === 'blank' ? style.gray : style.rings[cell.color === 'used' ? 2 : cell.color === 'early' ? 1 : 0];
        c.roundRect(cell.x, cell.y, board.size, board.size, radius);
        c.fill();
      }
    }
  }

  private hit(x: number, y: number): MapCell | undefined {
    if (x < 0 || x >= this.contentWidth) return undefined;
    const side = this.snapshot().size;
    for (let top = Math.floor(y); top >= Math.floor(y - side); top--) {
      const row = this.points.get(top);
      if (!row) continue;
      const pitch = row.length > 1 ? row[1].x : side;
      const cell = row[Math.floor(x / pitch)];
      if (cell && x < cell.x + side && y >= cell.y && y < cell.y + side) return cell;
      break;
    }
    return undefined;
  }

  private touch(event: TouchEvent): void {
    const point = event.changedTouches[0];
    if (event.type === TouchType.Cancel || !point) {
      this.selected = '';
      this.pressed = '';
      return;
    }
    const cell = this.hit(point.x, point.y);
    if (event.type === TouchType.Down) {
      this.startX = point.x;
      this.startY = point.y;
      this.pressed = cell?.id ?? '';
      this.moved = false;
    }
    if (Math.abs(this.startX - point.x) > 5 || Math.abs(this.startY - point.y) > 5) this.moved = true;
    if (event.type === TouchType.Up) {
      const open = !this.moved && this.pressed === cell?.id;
      this.selected = '';
      this.pressed = '';
      if (open && cell) this.onOpen(cell.id);
    } else if (this.pressed && cell && cell.id !== this.selected) {
      this.heldX = cell.x;
      this.heldY = cell.y;
      this.selected = cell.id;
    }
  }

  @Builder
  private Heading() {
    Column({ space: 2 }) {
      if (this.held()) {
        Row({ space: 9 }) {
          AgentMark({ agentId: this.held()?.card.agentId ?? '', agentName: this.held()?.facts.agent ?? '',
            isDark: this.dark, ink: this.palette.ink, markSize: 24 });
          Text(this.held()?.name ?? '').fontSize(this.font(23)).fontColor(this.palette.ink).fontWeight(600)
            .letterSpacing(-0.6).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .ellipsisMode(EllipsisMode.CENTER).layoutWeight(1);
        }.width('100%').height(this.font(34));
        Text() {
          Span(this.detail()).fontColor(this.palette.ink3);
          Span(this.held()?.note ?? '').fontWeight(600).fontColor(this.statusColor());
        }.fontSize(this.font(14)).lineHeight(this.font(19)).letterSpacing(-0.15)
          .maxLines(this.headingLines()).textOverflow({ overflow: TextOverflow.Ellipsis });
      } else {
        Text(this.snapshot().big).fontColor(this.palette.ink).fontSize(this.font(26)).fontWeight(600)
          .fontFamily(usageNumberFont()).letterSpacing(usageTracking(this.font(26))).lineHeight(this.font(34));
        Text(this.snapshot().small).fontColor(this.palette.ink3).fontSize(this.font(14))
          .lineHeight(this.font(19)).letterSpacing(-0.15).maxLines(this.headingLines());
      }
    }.width('100%').height(this.font(34) + 2 + this.headingLines() * this.font(19))
      .alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Start).margin({ bottom: 8 });
  }

  @Builder
  private Legend() {
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center, justifyContent: FlexAlign.SpaceBetween }) {
      Row({ space: 3 }) {
        Text(this.t('Less', '用得少')).fontSize(this.font(11.5)).fontColor(this.palette.ink3);
        ForEach(usageStyle(this.dark).shades, (alpha: number) => {
          Row().width(10).height(10).borderRadius(3).backgroundColor(usageStyle(this.dark).rings[0]).opacity(alpha);
        });
        Text(this.t('More', '多')).fontSize(this.font(11.5)).fontColor(this.palette.ink3);
      }
      ForEach([this.t('Low', '快用完'), this.t('Used up', '用完了'), this.t('Action', '要处理')], (name: string, i: number) => {
        Row({ space: 4 }) {
          Row().width(10).height(10).backgroundColor(i === 2 ? Color.Transparent : usageStyle(this.dark).rings[i + 1])
            .border({ width: i === 2 ? 1.5 : 0, color: usageStyle(this.dark).rings[2] }).borderRadius(3);
          Text(name).fontSize(this.font(11.5)).fontColor(this.palette.ink3);
        }
      });
    }.width('100%').margin({ top: 7 });
  }

  private average(band: MapBand): string {
    const value = band.row.average;
    return value === null ? '' : this.t('Avg ' + value + '% used', '平均用了 ' + value + '%');
  }

  @Builder
  private Band(band: MapBand) {
    Row({ space: 6 }) {
      if (band.row.agent) {
        AgentMark({ agentId: this.snapshot().items.get(band.row.ids[0])?.card.agentId ?? '', agentName: band.row.agent ?? '',
          markSize: 16, ink: this.palette.ink, isDark: this.dark });
      }
      Text(band.row.agent ?? this.t('Other (' + band.row.kinds + ')', '其他 ' + band.row.kinds + ' 种'))
        .fontSize(this.font(14.5)).fontColor(this.palette.ink).fontWeight(600)
        .letterSpacing(-0.25).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
      Text(String(band.row.count)).fontFamily(usageNumberFont()).letterSpacing(usageTracking(this.font(14)))
        .fontSize(this.font(14)).fontColor(this.palette.faint);
      Blank();
      Text(this.average(band)).fontColor(this.palette.ink3).fontSize(this.font(12.5)).maxLines(1);
    }.width('100%').height(this.snapshot().bandHeight).position({ x: 0, y: band.top }).hitTestBehavior(HitTestMode.None);
  }

  build() {
    Column() {
      this.Heading();
      Stack({ alignContent: Alignment.TopStart }) {
        Canvas(this.context).width('100%').height(this.snapshot().height)
          .onReady((): void => { this.ready = true; this.draw(); }).onSizeChange((): void => this.draw())
          .onTouch((event: TouchEvent): void => this.touch(event));
        ForEach(this.snapshot().bands, (band: MapBand) => {
          this.Band(band);
        }, (b: MapBand): string => JSON.stringify([b.row.agent, b.top, b.row.average, b.row.count, b.row.kinds, b.row.ids[0]]));
        if (this.held()) {
          // Keep the outline outside the canvas so it can extend past the first and last columns.
          Row().width(this.snapshot().size + 8).height(this.snapshot().size + 8)
            .position({ x: this.heldX - 4, y: this.heldY - 4 })
            .border({ width: 2, radius: this.radius() + 3.4, color: this.palette.ink })
            .hitTestBehavior(HitTestMode.None);
        }
      }.width('100%').height(this.snapshot().height)
        .onSizeChange((_old, area): void => { this.contentWidth = Number(area.width); });
      this.Legend();
    }.width('100%').padding({ left: 18, right: 18, top: 16, bottom: 18 }).alignItems(HorizontalAlign.Start)
      .borderRadius(22).backgroundColor(usageStyle(this.dark).card).border({ width: 0.5, color: usageStyle(this.dark).border });
  }
}
