import { AgentMark } from '../../components/AgentMark';
import { usageLimitsText } from '../../state/UsageLimitsFormat';
import type { ThemePalette } from '../../theme/Palette';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { scaledFont } from '../../theme/Typography';
import { usageStyle } from './UsageStyle';
import { fullest } from './UsageAccounts';
import { QuotaBoard } from './QuotaBoard';
import type { MapBand, MapCell } from './QuotaBoard';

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
  @State private selected: string = '';
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private startX: number = 0;
  private startY: number = 0;
  private moved: boolean = false;
  private points: Map<number, MapCell[]> = new Map();

  private snapshot(): QuotaBoard {
    // The parent owns the full board. Only the revision crosses the component boundary.
    const version = this.revision;
    return this.read();
  }

  private paint(cell: MapCell): string {
    if (cell.color === 'blank') return usageStyle(this.dark).gray;
    if (cell.color === 'used') return usageStyle(this.dark).rings[2];
    if (cell.color === 'early') return usageStyle(this.dark).rings[1];
    return usageStyle(this.dark).rings[0];
  }

  private note(): string {
    const item = this.snapshot().items.get(this.selected);
    if (!item) return this.snapshot().small;
    const w = fullest(item.facts);
    const figure = w ? w.name + ' ' + w.percent + '%' : '';
    return [item.card.tier ?? '', figure, item.note].filter(v => !!v).join(' · ');
  }

  private draw(): void {
    if (!this.ready) return;
    const board = this.read();
    const c = this.context;
    c.clearRect(0, 0, c.width, c.height);
    this.points.clear();
    for (const cell of board.cells) {
      const row: MapCell[] = this.points.get(cell.y) ?? [];
      row.push(cell);
      this.points.set(cell.y, row);
      c.globalAlpha = !this.filter || this.filter === cell.state ? 1 : 0.18;
      if (cell.color === 'need') {
        c.lineWidth = 1.5;
        c.strokeStyle = usageStyle(this.dark).rings[2];
        c.strokeRect(cell.x + 0.75, cell.y + 0.75, board.size - 1.5, board.size - 1.5);
      } else {
        if (typeof cell.color === 'number') c.globalAlpha *= usageStyle(this.dark).shades[cell.color];
        c.fillStyle = this.paint(cell);
        c.fillRect(cell.x, cell.y, board.size, board.size);
      }
    }
  }

  private touch(event: TouchEvent): void {
    const point = event.changedTouches[0];
    if (event.type === TouchType.Cancel || !point) {
      this.selected = '';
      return;
    }
    if (event.type === TouchType.Down) {
      this.startX = point.x;
      this.startY = point.y;
      this.moved = false;
    }
    if (Math.abs(this.startX - point.x) > 5 || Math.abs(this.startY - point.y) > 5) this.moved = true;
    const side = this.snapshot().size;
    let key = '';
    for (let y = Math.floor(point.y); y >= point.y - side; y--) {
      const row = this.points.get(y);
      if (!row) continue;
      const index = Math.floor(point.x / (row.length > 1 ? row[1].x : side));
      const cell = row[index];
      if (cell && point.x < cell.x + side) key = cell.id;
      break;
    }
    if (event.type === TouchType.Up) {
      this.selected = '';
      if (key && !this.moved) this.onOpen(key);
    } else if (key && key !== this.selected) this.selected = key;
  }

  private average(band: MapBand): string {
    const value = band.row.average;
    return value === null ? '' : usageLimitsText(this.language, value + '% used on average', '平均用了 ' + value + '%');
  }

  private t(en: string, zh: string): string { return usageLimitsText(this.language, en, zh); }

  @Builder
  private Legend() {
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center, justifyContent: FlexAlign.SpaceBetween }) {
      Row({ space: 3 }) {
        Text(this.t('Low', '用得少')).fontSize(11).fontColor(this.palette.ink2);
        ForEach(usageStyle(this.dark).shades, (alpha: number) => {
          Row().width(9).height(9).borderRadius(2).backgroundColor(usageStyle(this.dark).rings[0]).opacity(alpha);
        });
        Text(this.t('High', '多')).fontSize(11).fontColor(this.palette.ink2);
      }
      ForEach([this.t('Low quota', '快用完'), this.t('Used up', '用完了'), this.t('Action', '要处理')], (name: string, i: number) => {
        Row({ space: 4 }) {
          Row().width(9).height(9).backgroundColor(i === 2 ? Color.Transparent : usageStyle(this.dark).rings[i + 1])
            .border({ width: i === 2 ? 1.5 : 0, color: usageStyle(this.dark).rings[2] }).borderRadius(2);
          Text(name).fontSize(11).fontColor(this.palette.ink2);
        }
      });
    }.width('100%');
  }

  build() {
    Column({ space: 3 }) {
      Text(this.snapshot().items.get(this.selected)?.name ?? this.snapshot().big)
        .fontColor(this.palette.ink).fontSize(scaledFont(23, this.step)).fontWeight(FontWeight.Medium)
        .fontFamily(this.selected ? 'sans-serif' : usageNumberFont()).letterSpacing(this.selected ? 0 : usageTracking(23))
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.CENTER);
      Text(this.note())
        .fontColor(this.palette.ink2).fontSize(scaledFont(13, this.step)).maxLines(1);
      Stack({ alignContent: Alignment.TopStart }) {
        Canvas(this.context).width('100%').height(this.snapshot().height)
          .onReady((): void => { this.ready = true; this.draw(); }).onSizeChange((): void => this.draw())
          .onTouch((event: TouchEvent): void => this.touch(event));
        ForEach(this.snapshot().bands, (band: MapBand) => {
          Row({ space: 5 }) {
            AgentMark({ agentId: this.snapshot().items.get(band.row.ids[0])!.card.agentId, agentName: band.row.agent ?? '',
              markSize: 16, ink: this.palette.ink, isDark: this.dark });
            Text(band.row.agent ?? usageLimitsText(this.language, 'Other', '其他')).fontSize(scaledFont(14, this.step))
              .fontColor(this.palette.ink).maxLines(1).flexShrink(1);
            Text(String(band.row.count)).fontFamily(usageNumberFont()).fontSize(14).fontColor(this.palette.ink2);
            Blank();
            Text(this.average(band)).fontColor(this.palette.ink2).fontSize(scaledFont(12, this.step)).maxLines(1);
          }.width('100%').height(32).position({ x: 0, y: band.top }).hitTestBehavior(HitTestMode.None);
        }, (b: MapBand): string => JSON.stringify([b.row.agent, b.top, b.row.average, b.row.count, b.row.ids[0]]));
      }.width('100%').height(this.snapshot().height);
      this.Legend();
    }.width('100%').padding(16).alignItems(HorizontalAlign.Start).borderRadius(22)
      .backgroundColor(usageStyle(this.dark).card).border({ width: 0.5, color: usageStyle(this.dark).border });
  }
}
