import type { RemoteDesktopShortcut, ShortcutOS } from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import { shortcutWidths } from '../state/RemoteDesktopLayout';
import { desktopShortcutA11y, desktopShortcutName, desktopShortcutStrings } from '../yuyu/DesktopShortcutStrings';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct DesktopShortcutStrip {
  @Prop language: string;
  @Prop os: ShortcutOS;
  @Prop items: RemoteDesktopShortcut[];
  @Prop vertical: boolean;
  @Prop room: number;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) textScale: number = 1;
  onPress: (item: RemoteDesktopShortcut) => void = () => {};
  onEdit: () => void = () => {};
  private held: boolean = false;

  private widths(): number[] {
    return shortcutWidths(this.items.map((item: RemoteDesktopShortcut): string =>
      desktopShortcutName(this.language, this.os, item)), this.room, this.textScale);
  }

  private caption(item: RemoteDesktopShortcut): string {
    const name = desktopShortcutName(this.language, this.os, item);
    if (this.vertical && /^[\u3400-\u9fff]{3,4}$/.test(name)) return name.slice(0, 2) + '\n' + name.slice(2);
    return name;
  }

  @Builder
  private Key(item: RemoteDesktopShortcut, size: number) {
    Stack() {
      if (this.vertical && this.caption(item).includes('\n')) {
        Text(this.caption(item)).fontSize(14.5).maxFontScale(1.35).lineHeight(21)
          .fontColor(Color.White).fontWeight(FontWeight.Medium).textAlign(TextAlign.Center);
      } else {
        Text(this.caption(item)).fontSize(14.5).maxFontScale(1.5).fontColor(Color.White)
          .fontWeight(FontWeight.Medium).maxLines(1).textOverflow({ overflow: TextOverflow.MARQUEE });
      }
    }
    .width(size).height(this.vertical ? 48 : 44).padding({ left: 4, right: 4 }).borderRadius(11)
    .stateStyles({ normal: { .backgroundColor('#21FFFFFF') }, pressed: { .backgroundColor('#4D8DFF') } })
    .accessibilityGroup(true).accessibilityText(desktopShortcutA11y(this.language, this.os, item))
    .onTouch((event: TouchEvent): void => { if (event.type === TouchType.Down) this.held = false; })
    .onClick((): void => { if (!this.held) this.onPress(item); })
    .gesture(LongPressGesture({ duration: 400, repeat: false }).onAction((): void => {
      this.held = true;
      this.onEdit();
    }));
  }

  @Builder
  private Keys() {
    ForEach(this.items, (item: RemoteDesktopShortcut, index: number) => {
      this.Key(item, this.vertical ? 58 : this.widths()[index]);
    }, (item: RemoteDesktopShortcut, index: number): string =>
      this.language + this.os + this.vertical + this.widths()[index] + JSON.stringify(item));
    Stack() {
      YuyuIcon({ icon: 'plus', iconSize: 22, tint: '#CFFFFFFF' });
    }
    .width(this.vertical ? 58 : 48).height(this.vertical ? 48 : 44).borderRadius(11)
    .border({ width: 1, color: '#61FFFFFF', style: BorderStyle.Dashed })
    .stateStyles({ normal: { .backgroundColor(Color.Transparent) }, pressed: { .backgroundColor('#4D8DFF') } })
    .accessibilityGroup(true).accessibilityText(desktopShortcutStrings(this.language).edit)
    .onClick((): void => this.onEdit());
  }

  build() {
    Scroll() {
      if (this.vertical) {
        Column({ space: 6 }) { this.Keys(); }
      } else {
        Row({ space: 6 }) { this.Keys(); }
      }
    }.width('100%').height('100%').scrollable(this.vertical ? ScrollDirection.Vertical : ScrollDirection.Horizontal)
    .align(this.vertical ? Alignment.Top : Alignment.Start).scrollBar(BarState.Off).clip(true);
  }
}
