import { canonicalModifiers, shortcutCanSend, shortcutKey } from '@yuyu/kit';
import type { RemoteDesktopShortcut, ShortcutOS } from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import {
  DESKTOP_HAND_CAP_BORDER, DESKTOP_HAND_HEIGHT, DESKTOP_HAND_SIDE_WIDTH,
  fitShortcutWidths, shortcutCapWidth, verticalShortcutCaption,
} from '../state/RemoteDesktopLayout';
import {
  desktopShortcutA11y, desktopShortcutKeyFace, desktopShortcutName, desktopShortcutSymbol,
} from '../yuyu/DesktopShortcutStrings';
import { DesktopShortcutFace } from './DesktopShortcutFace';

const CAP_BG: string = '#1FFFFFFF';
const CAP_BORDER: string = '#24FFFFFF';
const CAP_PRESSED: string = '#4D8DFF';
const CAP_TEXT_COLOR: string = '#FFFFFF';
const SIDE_PAD_H: number = 3;
const SIDE_INNER_WIDTH: number = DESKTOP_HAND_SIDE_WIDTH - SIDE_PAD_H * 2 - DESKTOP_HAND_CAP_BORDER * 2;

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
  private cachedWidthsKey: string = '';
  private cachedWidths: number[] = [];
  private cachedFitsFourScale: number = -1;
  private cachedFitsFour: boolean = true;

  aboutToDisappear(): void {
    this.pressedId = '';
    this.cancelled = false;
  }

  private usesFace(item: RemoteDesktopShortcut): boolean {
    return item.key !== undefined && !item.name;
  }

  private measureTextVp(content: string, baseSize: number, maxScale: number, weight: FontWeight): number {
    const scale = Math.min(Math.max(this.textScale, 1), maxScale);
    try {
      const ui = this.getUIContext();
      const size = ui.getMeasureUtils().measureTextSize({
        textContent: content,
        fontSize: `${baseSize * scale}vp`,
        fontWeight: weight,
        maxLines: 1,
      });
      return Math.ceil(ui.px2vp(Number(size.width)));
    } catch {
      let ems = 0;
      for (const ch of content) ems += /[a-z0-9 ]/.test(ch) ? 0.66 : 1;
      return Math.ceil(ems * baseSize * scale);
    }
  }

  private contentWidth(item: RemoteDesktopShortcut): number {
    if (this.usesFace(item) && this.os === 'mac') {
      const bound = shortcutKey(item, 'mac');
      const mods = canonicalModifiers(bound.modifiers, 'mac');
      const main = desktopShortcutKeyFace(this.language, 'mac', bound.code);
      const textWidth = main.length > 0 ? this.measureTextVp(main, 14, 1.5, FontWeight.Medium) : 0;
      const parts = mods.length + (main.length > 0 ? 1 : 0);
      return mods.length * 17 + textWidth + Math.max(0, parts - 1) * 3;
    }
    const label = this.usesFace(item)
      ? desktopShortcutSymbol(this.language, this.os, item)
      : desktopShortcutName(this.language, this.os, item);
    return this.measureTextVp(label, 14, 1.5, FontWeight.Medium);
  }

  private widthsKey(): string {
    let key = this.language + '|' + this.os + '|' + this.textScale + '|' + this.room + '|' + this.items.length;
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      key += '|' + item.id + ':' + (item.name ?? '') + ':' +
        (item.key ? item.key.code + ',' + item.key.modifiers.join('.') : '');
    }
    return key;
  }

  private widths(): number[] {
    const key = this.widthsKey();
    if (this.cachedWidthsKey === key) return this.cachedWidths;
    const natural = this.items.map((item: RemoteDesktopShortcut): number =>
      shortcutCapWidth(this.contentWidth(item), this.room));
    this.cachedWidths = fitShortcutWidths(natural, this.room);
    this.cachedWidthsKey = key;
    return this.cachedWidths;
  }

  private sideFitsFour(): boolean {
    const scale = Math.min(Math.max(this.textScale, 1), 1.35);
    if (this.cachedFitsFourScale === scale) return this.cachedFitsFour;
    this.cachedFitsFour = this.measureTextVp('截取选定', 12.5, 1.35, FontWeight.Medium) <= SIDE_INNER_WIDTH;
    this.cachedFitsFourScale = scale;
    return this.cachedFitsFour;
  }

  private caption(item: RemoteDesktopShortcut): string {
    const name = desktopShortcutName(this.language, this.os, item);
    return this.vertical ? verticalShortcutCaption(name, this.sideFitsFour()) : name;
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
      if (this.usesFace(item)) {
        DesktopShortcutFace({
          language: this.language,
          os: this.os,
          item: item,
          iconSize: this.vertical ? 15 : 17,
          gap: this.vertical ? 1.5 : 3,
          fontSize: this.vertical ? 12.5 : 14,
          maxFontScale: this.vertical ? 1.35 : 1.5,
          fontWeight: FontWeight.Medium,
          tint: CAP_TEXT_COLOR,
          singleLine: !this.vertical,
          maxWidth: this.vertical ? SIDE_INNER_WIDTH : 0,
          textAlign: TextAlign.Center,
        });
      } else if (this.vertical) {
        Text(this.caption(item)).fontSize(12.5).maxFontScale(1.35).lineHeight(15)
          .fontColor(Color.White).fontWeight(FontWeight.Medium).textAlign(TextAlign.Center)
          .wordBreak(WordBreak.BREAK_WORD)
          .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis });
      } else {
        Text(this.caption(item)).fontSize(14).maxFontScale(1.5).fontColor(Color.White)
          .fontWeight(FontWeight.Medium).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .width(width)
    .constraintSize({ minHeight: DESKTOP_HAND_HEIGHT, minWidth: 44 })
    .height(this.vertical ? 'auto' : DESKTOP_HAND_HEIGHT)
    .padding(this.vertical ? { left: SIDE_PAD_H, right: SIDE_PAD_H, top: 4, bottom: 4 } : { left: 13, right: 13 })
    .borderRadius(10)
    .border({ width: DESKTOP_HAND_CAP_BORDER, color: CAP_BORDER })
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
  private Keys(widths: number[]) {
    ForEach(this.items, (item: RemoteDesktopShortcut, index: number) => {
      this.Key(item, this.vertical ? DESKTOP_HAND_SIDE_WIDTH : widths[index]);
    }, (item: RemoteDesktopShortcut, index: number): string =>
      this.language + this.os + this.supportsLiteral + this.vertical + this.textScale +
      (this.vertical ? DESKTOP_HAND_SIDE_WIDTH : widths[index]) + JSON.stringify(item));
  }

  build() {
    Scroll() {
      if (this.vertical) {
        Column({ space: 6 }) { this.Keys([]); }
      } else {
        Row({ space: 6 }) { this.Keys(this.widths()); }.padding({ left: 8, right: 8 })
      }
    }.width('100%').height('100%').scrollable(this.vertical ? ScrollDirection.Vertical : ScrollDirection.Horizontal)
    .align(this.vertical ? Alignment.Top : Alignment.Start).scrollBar(BarState.Off).clip(true);
  }
}
