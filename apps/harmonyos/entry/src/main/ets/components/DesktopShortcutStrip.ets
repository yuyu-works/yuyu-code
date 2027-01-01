import { shortcutCanSend } from '@yuyu/kit';
import type { RemoteDesktopShortcut, ShortcutOS } from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import { DESKTOP_HAND_HEIGHT, DESKTOP_HAND_SIDE_WIDTH, shortcutWidths } from '../state/RemoteDesktopLayout';
import { desktopShortcutA11y, desktopShortcutName } from '../yuyu/DesktopShortcutStrings';

const CAP_BG: string = '#1FFFFFFF';
const CAP_BORDER: string = '#24FFFFFF';
const CAP_PRESSED: string = '#4D8DFF';

@Component
export struct DesktopShortcutStrip {
  @Prop language: string;
  @Prop os: ShortcutOS;
  @Prop items: RemoteDesktopShortcut[];
  @Prop vertical: boolean;
  @Prop room: number;
  @Prop supportsLiteral: boolean = false;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) textScale: number = 1;
  onPress: (item: RemoteDesktopShortcut) => void = () => {};
  @State private pressedId: string = '';
  private cancelled: boolean = false;
  private cancelledAt: number = 0;

  aboutToDisappear(): void {
    this.pressedId = '';
    this.cancelled = false;
  }

  private widths(): number[] {
    return shortcutWidths(this.items.map((item: RemoteDesktopShortcut): string =>
      desktopShortcutName(this.language, this.os, item)), Math.max(60, this.room - 8), this.textScale);
  }

  private caption(item: RemoteDesktopShortcut): string {
    const name = desktopShortcutName(this.language, this.os, item);
    if (this.vertical && /^[\u3400-\u9fff]{3,4}$/.test(name)) return name.slice(0, 2) + '\n' + name.slice(2);
    if (this.vertical && /^[\u3400-\u9fff]{5,8}$/.test(name)) {
      const split = Math.ceil(name.length / 2);
      return name.slice(0, split) + '\n' + name.slice(split);
    }
    return name;
  }

  private handleTouch(item: RemoteDesktopShortcut, event: TouchEvent, width: number): void {
    if (event.type === TouchType.Down) {
      this.pressedId = item.id;
      this.cancelled = false;
    } else if (event.type === TouchType.Move) {
      const finger = event.changedTouches[0];
      const boxW = Number(event.target?.area?.width) || width;
      const boxH = Number(event.target?.area?.height) || DESKTOP_HAND_HEIGHT;
      if (finger && (finger.x < 0 || finger.y < 0 || finger.x > boxW || finger.y > boxH)) {
        if (this.pressedId === item.id) this.pressedId = '';
        this.cancelled = true;
        this.cancelledAt = Date.now();
      }
    } else if (event.type === TouchType.Cancel) {
      if (this.pressedId === item.id) this.pressedId = '';
      this.cancelled = true;
      this.cancelledAt = Date.now();
    } else if (event.type === TouchType.Up) {
      if (this.pressedId === item.id) this.pressedId = '';
      if (this.cancelled) this.cancelledAt = Date.now();
    }
  }

  private canSend(item: RemoteDesktopShortcut): boolean {
    return shortcutCanSend(item, this.os, this.supportsLiteral);
  }

  @Builder
  private Key(item: RemoteDesktopShortcut, width: number) {
    Stack() {
      if (this.vertical) {
        Text(this.caption(item)).fontSize(12.5).maxFontScale(1.35).lineHeight(15)
          .fontColor(Color.White).fontWeight(FontWeight.Medium).textAlign(TextAlign.Center)
          .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis });
      } else {
        Text(this.caption(item)).fontSize(14).maxFontScale(1.5).fontColor(Color.White)
          .fontWeight(FontWeight.Medium).maxLines(1).textOverflow({ overflow: TextOverflow.MARQUEE });
      }
    }
    .width(width)
    .constraintSize({ minHeight: DESKTOP_HAND_HEIGHT, minWidth: 44 })
    .height(this.vertical ? 'auto' : DESKTOP_HAND_HEIGHT)
    .padding(this.vertical ? { left: 3, right: 3, top: 4, bottom: 4 } : { left: 13, right: 13 })
    .borderRadius(10)
    .border({ width: 0.75, color: CAP_BORDER })
    .backgroundColor(this.pressedId === item.id ? CAP_PRESSED : CAP_BG)
    .enabled(this.canSend(item))
    .opacity(this.canSend(item) ? 1 : 0.4)
    .stateStyles({ normal: { .backgroundColor(CAP_BG) }, pressed: { .backgroundColor(CAP_PRESSED) } })
    .accessibilityGroup(true).accessibilityText(desktopShortcutA11y(this.language, this.os, item))
    .onTouch((event: TouchEvent): void => {
      if (this.canSend(item)) this.handleTouch(item, event, width);
    })
    .onClick((): void => {
      if (!this.canSend(item)) return;
      if (this.cancelled) {
        const recent = Date.now() - this.cancelledAt < 500;
        this.cancelled = false;
        if (recent) return;
      }
      this.onPress(item);
    });
  }

  @Builder
  private Keys() {
    ForEach(this.items, (item: RemoteDesktopShortcut, index: number) => {
      this.Key(item, this.vertical ? DESKTOP_HAND_SIDE_WIDTH : this.widths()[index]);
    }, (item: RemoteDesktopShortcut, index: number): string =>
      this.language + this.os + this.supportsLiteral + this.vertical + (this.vertical ? DESKTOP_HAND_SIDE_WIDTH : this.widths()[index]) + JSON.stringify(item));
  }

  build() {
    Scroll() {
      if (this.vertical) {
        Column({ space: 6 }) { this.Keys(); }
      } else {
        Row({ space: 6 }) { this.Keys(); }.padding({ left: 8, right: 8 })
      }
    }.width('100%').height('100%').scrollable(this.vertical ? ScrollDirection.Vertical : ScrollDirection.Horizontal)
    .align(this.vertical ? Alignment.Top : Alignment.Start).scrollBar(BarState.Off).clip(true);
  }
}
