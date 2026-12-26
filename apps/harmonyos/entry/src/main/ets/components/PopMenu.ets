// Every small menu: one line a row, the icon first, the value and the check at the end, and no
// text under a name. The one in use sits on a wash with its name in medium. A row that leads
// further puts its own rows in the card's place.

import { display, LengthMetrics } from '@kit.ArkUI';
import { WINDOW_HEIGHT_KEY } from '../entryability/EntryAbility';
import { MenuSize, TypeSize } from '../theme/Metrics';
import type { ThemePalette } from '../theme/Palette';
import { popHeight, popPlace, POP_BACK_ROW, POP_HEAD_ROW, POP_LINE_ROOM } from '../theme/PopPlace';
import type { PopPlace } from '../theme/PopPlace';
import { isDarkInk, withAlpha } from '../theme/PullColors';
import { scaledFont } from '../theme/Typography';
import { glassOptions } from './GlassParts';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';

export type PopEntryKind = 'row' | 'line' | 'head';

export class PopEntry {
  kind: PopEntryKind = 'row';
  name: string = '';
  icon: string = '';
  /** A computer's own mark in place of the icon. */
  platform: string | undefined = undefined;
  value: string = '';
  /** The value in the attention orange. */
  warm: boolean = false;
  on: boolean = false;
  danger: boolean = false;
  disabled: boolean = false;
  /** The menu stays open after a tap, for switches. */
  stays: boolean = false;
  more: PopEntry[] | undefined = undefined;
  action: () => void = () => {};

  static line(): PopEntry {
    const entry = new PopEntry();
    entry.kind = 'line';
    return entry;
  }

  static head(name: string): PopEntry {
    const entry = new PopEntry();
    entry.kind = 'head';
    entry.name = name;
    return entry;
  }

  static row(name: string, icon: string, action: () => void): PopEntry {
    const entry = new PopEntry();
    entry.name = name;
    entry.icon = icon;
    entry.action = action;
    return entry;
  }

  static host(name: string, platform: string, action: () => void): PopEntry {
    const entry = PopEntry.row(name, '', action);
    entry.platform = platform;
    return entry;
  }

  static further(name: string, icon: string, value: string, more: PopEntry[]): PopEntry {
    const entry = PopEntry.row(name, icon, (): void => {});
    entry.value = value;
    entry.more = more;
    return entry;
  }

  checked(on: boolean): PopEntry {
    this.on = on;
    return this;
  }

  says(value: string, warm: boolean = false): PopEntry {
    this.value = value;
    this.warm = warm;
    return this;
  }

  dangerous(): PopEntry {
    this.danger = true;
    return this;
  }

  enabled(enabled: boolean): PopEntry {
    this.disabled = !enabled;
    return this;
  }

  staying(): PopEntry {
    this.stays = true;
    return this;
  }
}

/** Joins sections with a line between, leaving out empty ones. */
export function popSections(sections: PopEntry[][]): PopEntry[] {
  const out: PopEntry[] = [];
  for (let i = 0; i < sections.length; i++) {
    if (sections[i].length === 0) continue;
    if (out.length > 0) out.push(PopEntry.line());
    for (let j = 0; j < sections[i].length; j++) out.push(sections[i][j]);
  }
  return out;
}

/** Where the menu of the button `id` opens, read as it is touched. */
export function popPlaceOf(ui: UIContext, id: string): PopPlace {
  const button = ui.getComponentUtils().getRectangleById(id);
  return popPlace(ui.px2vp(button.windowOffset.y), ui.px2vp(button.size.height),
    AppStorage.get<number>(WINDOW_HEIGHT_KEY) ?? 0);
}

/** For every `bindMenu`, whose card is the glass itself; without `place` the system finds one. */
export function popMenuOptions(palette: ThemePalette, place?: PopPlace): MenuOptions {
  return {
    placement: place === undefined ? undefined : place.up ? Placement.TopRight : Placement.BottomRight,
    backgroundColor: withAlpha(palette.raised, 0.72),
    backgroundBlurStyle: BlurStyle.COMPONENT_REGULAR,
    backgroundBlurStyleOptions: glassOptions(palette, isDarkInk(palette.ink)),
    borderRadius: MenuSize.radius,
    enableArrow: false,
  };
}

/** For every `bindContextMenu`: a long press, which lifts what was pressed. */
export function popContextOptions(palette: ThemePalette): ContextMenuOptions {
  return {
    backgroundColor: withAlpha(palette.raised, 0.72),
    backgroundBlurStyle: BlurStyle.COMPONENT_REGULAR,
    backgroundBlurStyleOptions: glassOptions(palette, isDarkInk(palette.ink)),
    borderRadius: MenuSize.radius,
    enableArrow: false,
    preview: MenuPreviewMode.IMAGE,
  };
}

/**
 * What a system `Menu` is written in. The system colours it by its own light or dark, which is not always the app's,
 * so one opened with `popMenuOptions` takes the app's colours from here.
 */
export class MenuInk implements AttributeModifier<MenuAttribute> {
  private palette: ThemePalette;

  constructor(palette: ThemePalette) {
    this.palette = palette;
  }

  applyNormalAttribute(menu: MenuAttribute): void {
    const line: DividerStyleOptions = {
      strokeWidth: LengthMetrics.vp(0.5), color: this.palette.line,
      startMargin: LengthMetrics.vp(12), endMargin: LengthMetrics.vp(12),
    };
    menu.fontColor(this.palette.ink);
    menu.menuItemGroupDivider(line);
  }
}

@Component
export struct PopMenu {
  /** Read again after a tap that leaves the menu open. */
  entries: () => PopEntry[] = (): PopEntry[] => [];
  palette: ThemePalette | undefined = undefined;
  isDark: boolean = false;
  textSizeIndex: number = 2;
  /** The height there is where it opens; 0 leaves that to the system. */
  room: number = 0;
  @State private path: number[] = [];
  @State private shown: PopEntry[] = [];
  @State private title: string = '';
  @State private pressed: number = -1;
  @State private round: number = 0;
  /** The first page's width: a further page is no narrower, so its rows stay under the finger. */
  @State private firstWidth: number = 0;

  aboutToAppear(): void {
    this.read();
  }

  private colors(): ThemePalette {
    return this.palette!;
  }

  private read(): void {
    let list = this.entries();
    let title = '';
    for (let i = 0; i < this.path.length; i++) {
      const entry = list[this.path[i]];
      if (entry === undefined || entry.more === undefined) break;
      title = entry.name;
      list = entry.more;
    }
    this.title = title;
    this.shown = list;
    if (this.path.length === 0) {
      this.firstWidth = this.widest();
    }
    this.round++;
  }

  private pick(entry: PopEntry, index: number): void {
    if (entry.disabled) return;
    if (entry.more !== undefined) {
      this.path = this.path.concat([index]);
      this.read();
      return;
    }
    if (entry.stays) {
      entry.action();
      this.read();
      return;
    }
    this.getUIContext().getContextMenuController().close();
    entry.action();
  }

  private wash(entry: PopEntry, index: number): ResourceColor {
    if (entry.on && !entry.stays) {
      return entry.danger ? withAlpha(this.colors().dangerStrong, this.isDark ? 0.2 : 0.1) : this.colors().selected;
    }
    return this.pressed === index && !entry.disabled ? this.colors().hover : Color.Transparent;
  }

  @Builder
  private Line(entry: PopEntry, index: number) {
    if (entry.kind === 'line') {
      Column()
        .height(0.5)
        .width(Math.max(this.widest(), this.firstWidth) - 2 * MenuSize.padding - 20)
        .backgroundColor(this.colors().line)
        .margin({ top: (POP_LINE_ROOM - 0.5) / 2, bottom: (POP_LINE_ROOM - 0.5) / 2, left: 10, right: 10 });
    } else if (entry.kind === 'head') {
      Text(entry.name)
        .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex))
        .fontColor(this.colors().ink3)
        .maxLines(1)
        .height(POP_HEAD_ROW)
        .padding({ left: 10, right: 10 });
    } else {
      Row({ space: 10 }) {
        if (entry.platform !== undefined) {
          Row() {
            HostIcon({ platform: entry.platform, iconSize: 17, tint: this.colors().ink2 });
          }
          .width(20)
          .justifyContent(FlexAlign.Center);
        } else if (entry.icon.length > 0) {
          Row() {
            YuyuIcon({
              icon: entry.icon, iconSize: 17, tint: entry.danger ? this.colors().danger : this.colors().ink2,
            });
          }
          .width(20)
          .justifyContent(FlexAlign.Center);
        }
        Text(entry.name)
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex))
          .fontWeight(entry.on ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(entry.danger ? this.colors().danger : this.colors().ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .wordBreak(WordBreak.BREAK_ALL)
          .layoutWeight(1);
        if (entry.value.length > 0) {
          Text(entry.value)
            .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
            .fontColor(entry.warm ? this.colors().att : this.colors().ink3)
            .maxLines(1)
            .margin({ left: 8 });
        }
        if (entry.on) {
          YuyuIcon({ icon: 'check', iconSize: 17, tint: entry.danger ? this.colors().danger : this.colors().ink });
        }
        if (entry.more !== undefined) {
          YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.colors().faint });
        }
      }
      .width('100%')
      .height(MenuSize.row)
      .padding({ left: 10, right: 10 })
      .borderRadius(MenuSize.rowRadius)
      .backgroundColor(this.wash(entry, index))
      .opacity(entry.disabled ? 0.4 : 1)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilitySelected(entry.on)
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Down) this.pressed = index;
        else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = -1;
        // The system puts a menu away for any touch it sees; these rows leave it open.
        if (entry.more !== undefined || entry.stays || entry.disabled) event.stopPropagation();
      })
      .onClick((): void => this.pick(entry, index));
    }
  }

  build() {
    Scroll() {
      Column() {
        if (this.path.length > 0) {
          Row({ space: 10 }) {
            Row() {
              YuyuIcon({ icon: 'back', iconSize: 15, tint: this.colors().ink3 });
            }
            .width(20)
            .justifyContent(FlexAlign.Center);
            Text(this.title)
              .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors().ink3)
              .maxLines(1)
              .layoutWeight(1);
          }
          .width('100%')
          .height(POP_BACK_ROW)
          .padding({ left: 10, right: 10 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onTouch((event: TouchEvent): void => event.stopPropagation())
          .onClick((): void => {
            this.path = this.path.slice(0, this.path.length - 1);
            this.read();
          });
        }
        ForEach(this.shown, (entry: PopEntry, index: number) => {
          this.Line(entry, index);
        }, (_entry: PopEntry, index: number): string => `${this.round}:${index}`);
      }
      .padding(MenuSize.padding)
      .alignItems(HorizontalAlign.Start);
    }
    .width(Math.max(this.widest(), this.firstWidth))
    .height(this.tall())
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: false });
  }

  /** The page's height, given to the card outright: it looks for a new place whenever it is laid out anew. */
  private tall(): number {
    return popHeight(this.shown.map((entry: PopEntry): string => entry.kind), this.path.length > 0,
      MenuSize.row, MenuSize.padding, this.room);
  }

  /** Wide enough for the longest row, so every row's end lines up. */
  private widest(): number {
    let widest = MenuSize.minWidth;
    const measure = this.getUIContext().getMeasureUtils();
    const row = scaledFont(TypeSize.row, this.textSizeIndex);
    const detail = scaledFont(TypeSize.detail, this.textSizeIndex);
    for (let i = 0; i < this.shown.length; i++) {
      const entry = this.shown[i];
      if (entry.kind !== 'row') continue;
      const name = this.getUIContext().px2vp(measure.measureTextSize({
        textContent: entry.name, fontSize: `${row}fp`, fontWeight: FontWeight.Medium, maxLines: 1,
      }).width as number);
      const value = entry.value.length === 0 ? 0 : this.getUIContext().px2vp(measure.measureTextSize({
        textContent: entry.value, fontSize: `${detail}fp`, maxLines: 1,
      }).width as number) + 18;
      const marks = (entry.icon.length > 0 || entry.platform !== undefined ? 30 : 0) + (entry.on ? 27 : 0) +
        (entry.more !== undefined ? 22 : 0);
      widest = Math.max(widest, name + value + marks + 20 + 2 * MenuSize.padding + 10);
    }
    // The system holds a menu to less than a narrow screen's width and would cut off the rows' ends.
    const screen = this.getUIContext().px2vp(display.getDefaultDisplaySync().width);
    return Math.min(widest, 320, screen - 64);
  }
}

export interface PlainMenuParts {
  items: MenuElement[];
  palette: ThemePalette;
  textSizeIndex: number;
}

function plainEntries(items: MenuElement[]): PopEntry[] {
  return items.map((item: MenuElement): PopEntry =>
    PopEntry.row(item.value as string, '', (): void => item.action()).enabled(item.enabled !== false));
}

/** The small menu of a list that has only names, for `bindMenu` with `popMenuOptions`. */
@Builder
export function PlainMenu(parts: PlainMenuParts) {
  PopMenu({
    entries: (): PopEntry[] => plainEntries(parts.items), palette: parts.palette, isDark: isDarkInk(parts.palette.ink),
    textSizeIndex: parts.textSizeIndex,
  })
}
