// Every small menu: one line a row, the icon first, the value and the check at the end, and no
// text under a name. The one in use sits on a wash with its name in medium. A row that leads
// further puts its own rows in the card's place.

import { AnimatorOptions, AnimatorResult, display, LengthMetrics } from '@kit.ArkUI';
import { KeyCode } from '@kit.InputKit';
import { SYSTEM_REDUCE_MOTION_KEY, WINDOW_HEIGHT_KEY } from '../entryability/EntryAbility';
import { backSteps } from '../state/BackSteps';
import { MenuSize, TypeSize } from '../theme/Metrics';
import type { ThemePalette } from '../theme/Palette';
import { popHeight, popPlace, popLayout, POP_ACTIONS_ROW, POP_BACK_ROW, POP_HEAD_ROW, POP_LINE_ROOM } from '../theme/PopPlace';
import type { PopAnchor, PopLayout, PopPlace } from '../theme/PopPlace';
import { closedPop, popDuration, popFrame, popGlass, popRow } from '../theme/PopMotion';
import type { PopFrame, PopGlass, PopRow } from '../theme/PopMotion';
import { isDarkInk, withAlpha } from '../theme/PullColors';
import { scaledFont } from '../theme/Typography';
import { glassOptions } from './GlassParts';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';

export type PopEntryKind = 'row' | 'line' | 'head' | 'actions';

export class PopEntry {
  kind: PopEntryKind = 'row';
  name: string = '';
  icon: string = '';
  /** A computer's own mark in place of the icon. */
  platform: string | undefined = undefined;
  value: string = '';
  /** The value in the attention orange. */
  warm: boolean = false;
  disclosure: boolean = false;
  on: boolean = false;
  danger: boolean = false;
  disabled: boolean = false;
  /** The menu stays open after a tap, for switches. */
  stays: boolean = false;
  more: PopEntry[] | undefined = undefined;
  buttons: PopEntry[] = [];
  action: () => void = () => {};

  static actions(buttons: PopEntry[]): PopEntry {
    const entry = new PopEntry();
    entry.kind = 'actions';
    entry.buttons = buttons;
    return entry;
  }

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

  opens(value: string): PopEntry {
    this.disclosure = true;
    return this.says(value);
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
  @Prop palette: ThemePalette | undefined = undefined;
  @Prop isDark: boolean = false;
  @Prop @Watch('onTextSizeChanged') textSizeIndex: number = 2;
  /** The height there is where it opens; 0 leaves that to the system. */
  room: number = 0;
  @StorageLink('activeMenuStep') private activeMenuStep: number = 0;
  @Prop @Watch('onAnchorChanged') bottomInset: number = 0;
  /** Pass button bounds relative to the stage. Omit them for a system menu. */
  @Prop @Watch('onAnchorChanged') anchor: PopAnchor | undefined = undefined;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private systemReduceMotion: boolean = false;
  @Prop closeLabel: string = '';
  @Prop @Watch('onWanted') open: boolean = false;
  onClose?: () => void;
  onMountChange: (mounted: boolean) => void = () => {};
  @State private pageWidth: number = MenuSize.minWidth;
  @State private contentHeight: number = 0;
  @State private layout: PopLayout | undefined = undefined;
  @State private mounted: boolean = false;
  @State private frame: PopFrame = closedPop();
  private run: number = 0;
  private step: number = 0;
  private wanted: boolean = false;
  private trigger: string = '';
  private animator: AnimatorResult | null = null;
  @State private path: number[] = [];
  @State private shown: PopEntry[] = [];
  @State private title: string = '';
  @State private pressed: number = -1;
  @State private round: number = 0;
  /** The first page's width: a further page is no narrower, so its rows stay under the finger. */
  @State private firstWidth: number = 0;

  aboutToAppear(): void {
    if (!this.anchor) this.read();
    else if (this.open) this.onWanted();
  }

  aboutToDisappear(): void {
    this.stopMotion();
    if (this.step && this.activeMenuStep === this.step) this.activeMenuStep = 0;
    backSteps.close(this.step);
  }

  private stopMotion(): void {
    this.run++;
    this.animator?.cancel();
    this.animator = null;
  }

  onWanted(): void {
    if (!this.anchor || this.wanted === this.open) return;
    this.wanted = this.open;
    this.stopMotion();
    if (this.step && this.activeMenuStep === this.step) this.activeMenuStep = 0;
    backSteps.close(this.step);
    if (this.open) {
      // Reversing a close must keep the subpage's rectangle as well as the spring position.
      const trigger = this.anchor.id ?? '';
      if (!this.mounted || this.trigger !== trigger) {
        this.trigger = trigger;
        this.path = [];
        this.frame = closedPop();
      }
      this.read();
      this.step = backSteps.open((): void => this.onClose?.(), true, true);
      if (!this.mounted) {
        this.mounted = true;
        this.onMountChange(true);
      }
      this.activeMenuStep = this.step;
    }
    const round = this.run;
    const opening = this.open;
    const reduced = this.reduceMotion || this.systemReduceMotion;
    const duration = popDuration(opening, reduced);
    const start = this.frame;
    const draw = (ms: number): void => {
      if (this.run === round) this.frame = popFrame(start, opening, ms, reduced);
    };
    const finish = (): void => {
      if (this.run !== round) return;
      draw(duration);
      this.animator = null;
      if (!opening) {
        this.mounted = false;
        this.onMountChange(false);
      }
    };
    draw(0);
    const options: AnimatorOptions = {
      duration, easing: 'linear', delay: 0, fill: 'forwards', direction: 'normal', iterations: 1, begin: 0, end: 1,
    };
    try {
      const animator = this.getUIContext().createAnimator(options);
      this.animator = animator;
      animator.onFrame = (progress: number): void => draw(progress * duration);
      animator.onFinish = finish;
      animator.play();
    } catch {
      finish();
    }
  }

  private glass(): PopGlass {
    return popGlass(this.layout!, this.frame);
  }

  private row(index: number): PopRow {
    if (!this.layout) return { opacity: 1, dy: 0 };
    const back = this.path.length > 0 ? 1 : 0;
    return popRow(this.frame, index + back, this.shown.length + back, this.layout.up);
  }

  onAnchorChanged(): void {
    if (this.open && this.anchor && this.mounted) this.sizePage();
  }

  onTextSizeChanged(): void {
    if (this.anchor && !this.mounted) return;
    if (this.path.length > 0) this.firstWidth = this.widest(this.entries());
    this.sizePage();
  }

  private sizePage(): void {
    const width = this.widest();
    if (this.path.length === 0) this.firstWidth = width;
    this.pageWidth = Math.max(width, this.firstWidth);
    if (this.anchor) {
      this.layout = popLayout(this.anchor, this.pageWidth, this.pageHeight(), this.bottomInset);
      this.pageWidth = this.layout.card.width;
    }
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
    this.sizePage();
    this.round++;
  }

  private pick(entry: PopEntry, index: number): void {
    if (entry.disabled || (this.anchor && !this.open)) return;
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
    if (this.onClose) this.onClose();
    else if (!this.anchor) this.getUIContext().getContextMenuController().close();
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
    if (entry.kind === 'actions') {
      Row() {
        ForEach(entry.buttons, (item: PopEntry) => {
          Column({ space: 6 }) {
            YuyuIcon({ icon: item.icon, iconSize: 20, tint: this.colors().ink })
              .accessibilityLevel('no-hide-descendants');
            Text(item.name)
              .fontSize(scaledFont(TypeSize.small, this.textSizeIndex))
              .fontColor(this.colors().ink).textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_WORD);
          }
          .layoutWeight(1)
          .padding({ top: 6, bottom: 6, left: 2, right: 2 })
          .constraintSize({ minHeight: POP_ACTIONS_ROW })
          .justifyContent(FlexAlign.Center)
          .enabled(!item.disabled)
          .opacity(item.disabled ? 0.4 : 1)
          .accessibilityGroup(true).accessibilityText(item.name)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.pick(item, index));
        }, (item: PopEntry): string => `${this.round}:${item.name}`);
      }.width('100%');
    } else if (entry.kind === 'line') {
      Column()
        .height(0.5)
        .width(Math.max(0, this.pageWidth - 2 * MenuSize.padding - 20))
        .backgroundColor(this.colors().line)
        .margin({ top: (POP_LINE_ROOM - 0.5) / 2, bottom: (POP_LINE_ROOM - 0.5) / 2, left: 10, right: 10 });
    } else if (entry.kind === 'head') {
      Text(entry.name)
        .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex))
        .fontColor(this.colors().ink3)
        .constraintSize({ minHeight: POP_HEAD_ROW }).wordBreak(WordBreak.BREAK_WORD)
        .padding({ left: 10, right: 10, top: 5, bottom: 5 });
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
              icon: entry.icon, iconSize: entry.disclosure ? 19 : 17, tint: entry.danger ? this.colors().danger : this.colors().ink2,
            })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(20)
          .justifyContent(FlexAlign.Center);
        }
        Text(entry.name)
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex))
          .fontWeight(entry.on ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(entry.danger ? this.colors().danger : this.colors().ink)
          .wordBreak(WordBreak.BREAK_WORD)
          .layoutWeight(1);
        if (entry.value.length > 0) {
          Text(entry.value)
            .fontSize(scaledFont(entry.disclosure ? 13.5 : TypeSize.detail, this.textSizeIndex))
            .fontColor(entry.warm ? this.colors().att : this.colors().ink3)
            .wordBreak(WordBreak.BREAK_WORD)
            .constraintSize({ maxWidth: '40%' })
            .margin({ left: 8 });
        }
        if (entry.on) {
          YuyuIcon({ icon: 'check', iconSize: 17, tint: entry.danger ? this.colors().danger : this.colors().ink })
            .accessibilityLevel('no-hide-descendants');
        }
        if (entry.disclosure || entry.more !== undefined) {
          YuyuIcon({ icon: 'chevron-right', iconSize: entry.disclosure ? 14 : 12, tint: this.colors().faint })
            .accessibilityLevel('no-hide-descendants');
        }
      }
      .width('100%')
      .constraintSize({ minHeight: MenuSize.row })
      .padding({ left: 10, right: 10, top: 5, bottom: 5 })
      .borderRadius(MenuSize.rowRadius)
      .backgroundColor(this.wash(entry, index))
      .opacity(entry.disabled ? 0.4 : 1)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityGroup(true).accessibilityText([entry.name, entry.value].join(' ').trim())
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

  @Builder
  private Page() {
    Scroll() {
      Column() {
        if (this.path.length > 0) {
          Row({ space: 10 }) {
            Row() {
              YuyuIcon({ icon: 'back', iconSize: 15, tint: this.colors().ink3 })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(20)
            .justifyContent(FlexAlign.Center);
            Text(this.title)
              .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors().ink3)
              .layoutWeight(1);
          }
          .width('100%')
          .constraintSize({ minHeight: POP_BACK_ROW })
          .opacity(this.row(-1).opacity)
          .translate({ y: this.row(-1).dy })
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .accessibilityGroup(true).accessibilityText(this.title)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onTouch((event: TouchEvent): void => event.stopPropagation())
          .onClick((): void => {
            if (this.anchor && !this.open) return;
            this.path = this.path.slice(0, this.path.length - 1);
            this.read();
          });
        }
        ForEach(this.shown, (entry: PopEntry, index: number) => {
          Column() {
            this.Line(entry, index);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .opacity(this.row(index).opacity)
          .translate({ y: this.row(index).dy });
        }, (_entry: PopEntry, index: number): string => `${this.round}:${index}`);
      }
      .padding(MenuSize.padding)
      .alignItems(HorizontalAlign.Start)
      .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
        if (typeof next.height === 'number') this.fitContent(next.height);
      });
    }
    .width(this.pageWidth)
    .height(this.tall())
    .constraintSize({ minWidth: this.pageWidth, minHeight: this.tall() })
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(this.reduceMotion || this.systemReduceMotion ? EdgeEffect.None : EdgeEffect.Spring, { alwaysEnabled: false });
  }

  build() {
    if (!this.anchor) {
      this.Page();
    } else if (this.mounted && this.layout) {
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.open) {
          Column()
            .width('100%').height('100%')
            .accessibilityText(this.closeLabel)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => this.onClose?.());
        }
        // The page stays at its final size and screen position inside the moving clip.
        Stack({ alignContent: Alignment.TopStart }) {
          Stack() {
            this.Page();
          }
          .constraintSize({ minWidth: this.pageWidth, minHeight: this.tall() })
          .width(this.pageWidth)
          .height(this.tall())
          .position({ x: this.layout.card.x - this.glass().x, y: this.layout.card.y - this.glass().y });
        }
        .width(this.glass().width)
        .height(this.glass().height)
        .position({ x: this.glass().x, y: this.glass().y })
        .borderRadius(this.glass().radius)
        .clip(true)
        .backgroundColor(withAlpha(this.colors().raised, 0.72))
        .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, glassOptions(this.colors(), this.isDark))
        .shadow({ radius: 18, offsetY: 5, color: withAlpha(this.colors().scrim, this.isDark ? 0.31 : 0.13) })
        .opacity(this.frame.opacity)
        .accessibilityLevel('no').onClick((): void => {});
        if (this.anchor.plus) {
          Stack() {
            YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.colors().ink })
              .accessibilityLevel('no-hide-descendants')
              .rotate({ angle: this.frame.angle });
          }
          .width(this.anchor.width).height(this.anchor.height)
          .position({ x: this.anchor.x, y: this.anchor.y })
          .accessibilityText(this.closeLabel)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onClose?.());
        }
      }
      .width('100%').height('100%')
      .hitTestBehavior(this.open ? HitTestMode.Default : HitTestMode.None)
      .enabled(this.open)
      .id('pop-menu-' + this.step)
      .focusable(this.open)
      .onAppear((): void => {
        if (this.open) this.getUIContext().getFocusController().requestFocus('pop-menu-' + this.step);
      })
      .onKeyEvent((event: KeyEvent): boolean => {
        if (!this.open || event.type !== KeyType.Down || event.keyCode !== KeyCode.KEYCODE_ESCAPE) return false;
        this.onClose?.();
        return true;
      })
      .accessibilityLevel(this.open ? 'auto' : 'no-hide-descendants');
    }
  }

  /** The page's height, given to the card outright: it looks for a new place whenever it is laid out anew. */
  private tall(): number {
    return this.layout?.card.height ?? this.pageHeight();
  }

  // Measure the column inside the scroll view so wrapped rows can grow and shrink the viewport.
  private fitContent(height: number): void {
    const measured = Math.ceil(height);
    if (measured <= 0 || measured === this.contentHeight) return;
    this.contentHeight = measured;
    if (this.anchor) this.layout = popLayout(this.anchor, this.pageWidth, this.pageHeight(), this.bottomInset);
  }

  private pageHeight(): number {
    const minimum = popHeight(this.shown.map((entry: PopEntry): string => entry.kind), this.path.length > 0,
      MenuSize.row, MenuSize.padding, 0);
    const height = Math.max(minimum, this.contentHeight);
    return this.room > 0 ? Math.min(height, this.room) : height;
  }

  /** Wide enough for the longest row, so every row's end lines up. */
  private widest(entries: PopEntry[] = this.shown): number {
    let widest = MenuSize.minWidth;
    const measure = this.getUIContext().getMeasureUtils();
    const row = scaledFont(TypeSize.row, this.textSizeIndex);
    const detail = scaledFont(TypeSize.detail, this.textSizeIndex);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.kind !== 'row') continue;
      const name = this.getUIContext().px2vp(measure.measureTextSize({
        textContent: entry.name, fontSize: `${row}fp`, fontWeight: FontWeight.Medium, maxLines: 1,
      }).width as number);
      const value = entry.value.length === 0 ? 0 : this.getUIContext().px2vp(measure.measureTextSize({
        textContent: entry.value, fontSize: `${detail}fp`, maxLines: 1,
      }).width as number) + 18;
      const marks = (entry.icon.length > 0 || entry.platform !== undefined ? 30 : 0) + (entry.on ? 27 : 0) +
        (entry.disclosure || entry.more !== undefined ? 24 : 0);
      widest = Math.max(widest, name + value + marks + 20 + 2 * MenuSize.padding + 10);
    }
    if (this.anchor) return Math.min(widest, 320);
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
