import { LengthMetrics } from '@kit.ArkUI';
import { MAX_SHORTCUT_NAME, MAX_SHORTCUTS, newShortcutId, readShortcut, SHORTCUT_IDS } from '@yuyu/kit';
import type { RemoteDesktopModifier, RemoteDesktopShortcut, ShortcutOS } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { desktopShortcutA11y, desktopShortcutName, desktopShortcutStrings, desktopShortcutSymbol } from '../yuyu/DesktopShortcutStrings';
import type { DesktopShortcutStrings } from '../yuyu/DesktopShortcutStrings';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

const KEY_FIELD = 'desktop-shortcut-key';

interface ModifierFace {
  value: RemoteDesktopModifier;
  mac: string;
  caption: string;
  windows: string;
}

const FACES: ModifierFace[] = [
  { value: 'ctrl', mac: '⌃', caption: 'Control', windows: 'Ctrl' },
  { value: 'alt', mac: '⌥', caption: 'Option', windows: 'Alt' },
  { value: 'shift', mac: '⇧', caption: 'Shift', windows: 'Shift' },
  { value: 'meta', mac: '⌘', caption: 'Command', windows: 'Win' },
];

const SPECIAL_KEYS: string[] = [
  'Escape', 'Tab', 'Space', 'Enter', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
];

interface SymbolKey {
  pair: string;
  code: string;
}

// The unshifted and shifted characters on each physical key.
const SYMBOL_KEYS: SymbolKey[] = [
  { pair: '1!', code: 'Digit1' }, { pair: '2@', code: 'Digit2' }, { pair: '3#', code: 'Digit3' },
  { pair: '4$', code: 'Digit4' }, { pair: '5%', code: 'Digit5' }, { pair: '6^', code: 'Digit6' },
  { pair: '7&', code: 'Digit7' }, { pair: '8*', code: 'Digit8' }, { pair: '9(', code: 'Digit9' },
  { pair: '0)', code: 'Digit0' }, { pair: '\u0060~', code: 'Backquote' }, { pair: '-_', code: 'Minus' },
  { pair: '=+', code: 'Equal' }, { pair: '[{', code: 'BracketLeft' }, { pair: ']}', code: 'BracketRight' },
  { pair: '\\|', code: 'Backslash' }, { pair: ';:', code: 'Semicolon' }, { pair: "'\"", code: 'Quote' },
  { pair: ',<', code: 'Comma' }, { pair: '.>', code: 'Period' }, { pair: '/?', code: 'Slash' },
];

@Component
export struct DesktopShortcutSheet {
  @Prop language: string;
  @Prop os: ShortcutOS;
  @Prop items: RemoteDesktopShortcut[];
  @Prop bottom: number;
  @Prop sheetHeight: number;
  @Prop palette: ThemePalette;
  @Prop status: string = 'ready';
  onRetry: () => void = () => {};
  onEdit: (items: RemoteDesktopShortcut[]) => void = () => {};
  onTry: (item: RemoteDesktopShortcut) => void = () => {};
  onClose: () => void = () => {};

  @State private making: boolean = false;
  @State private manual: RemoteDesktopModifier[] = [];
  @State private automaticShift: boolean = false;
  @State private invalidKey: boolean = false;
  @State private code: string = '';
  @State private label: string = '';
  private draftId: string = '';

  private words(): DesktopShortcutStrings {
    return desktopShortcutStrings(this.language);
  }

  private nameOf(item: RemoteDesktopShortcut): string {
    return desktopShortcutName(this.language, this.os, item);
  }

  private symbolOf(item: RemoteDesktopShortcut): string {
    return desktopShortcutSymbol(this.language, this.os, item);
  }

  private indexOf(id: string): number {
    return this.items.findIndex((item: RemoteDesktopShortcut): boolean => item.id === id);
  }

  private available(): RemoteDesktopShortcut[] {
    return SHORTCUT_IDS.filter((id: string): boolean => this.indexOf(id) < 0)
      .map((id: string): RemoteDesktopShortcut => ({ id }));
  }

  private remove(id: string): void {
    if (this.status !== 'ready') return;
    if (this.indexOf(id) < 0) return;
    this.onEdit(this.items.filter((item: RemoteDesktopShortcut): boolean => item.id !== id));
  }

  private append(item: RemoteDesktopShortcut): void {
    if (this.status !== 'ready') return;
    if (this.items.length >= MAX_SHORTCUTS || this.indexOf(item.id) >= 0) return;
    this.onEdit(this.items.concat([item]));
  }

  private move(from: number, to: number): void {
    if (this.status !== 'ready') return;
    if (from < 0 || from >= this.items.length || to < 0 || to >= this.items.length || from === to) return;
    const next = this.items.slice();
    const item = next.splice(from, 1)[0];
    next.splice(to, 0, item);
    this.onEdit(next);
  }

  // Menus can outlive a settings update, so find the row again at activation.
  private nudge(id: string, delta: number): void {
    const from = this.indexOf(id);
    this.move(from, from + delta);
  }

  private begin(): void {
    if (this.status !== 'ready') return;
    if (this.items.length >= MAX_SHORTCUTS) return;
    this.draftId = newShortcutId();
    this.setKey('');
    this.label = '';
    this.manual = [];
    this.making = true;
  }

  private draft(): RemoteDesktopShortcut | undefined {
    if (this.status !== 'ready' || !this.making || !this.code) return undefined;
    const modifiers = FACES.filter((face: ModifierFace): boolean => this.hasModifier(face.value))
      .map((face: ModifierFace): RemoteDesktopModifier => face.value);
    return readShortcut({ id: this.draftId, name: this.label, key: { code: this.code, modifiers } });
  }

  private canFinish(): boolean {
    return !this.making || (this.items.length < MAX_SHORTCUTS && this.draft() !== undefined);
  }

  private finish(): void {
    if (!this.making) {
      this.onClose();
      return;
    }
    const item = this.draft();
    if (!item || this.items.length >= MAX_SHORTCUTS || this.indexOf(item.id) >= 0) return;
    this.append(item);
    this.making = false;
  }

  private hasModifier(mod: RemoteDesktopModifier): boolean {
    return this.manual.includes(mod) || (mod === 'shift' && this.automaticShift);
  }

  private toggle(mod: RemoteDesktopModifier): void {
    if (mod === 'shift' && this.automaticShift) {
      this.automaticShift = false;
      return;
    }
    this.manual = this.manual.includes(mod) ?
      this.manual.filter((held: RemoteDesktopModifier): boolean => held !== mod) : this.manual.concat([mod]);
  }

  private keyText(code: string, spoken: boolean = false): string {
    switch (code) {
      case 'Escape': return 'Esc';
      case 'Space': return this.words().space;
      case 'Enter': return this.words().enter;
      case 'Delete': return this.words().deleteKey;
      case 'ArrowUp': return spoken ? this.words().up : '↑';
      case 'ArrowDown': return spoken ? this.words().down : '↓';
      case 'ArrowLeft': return spoken ? this.words().left : '←';
      case 'ArrowRight': return spoken ? this.words().right : '→';
      default:
        return SYMBOL_KEYS.find((key: SymbolKey): boolean => key.code === code)?.pair.charAt(0) ?? code.replace(/^Key/, '');
    }
  }

  private setKey(code: string, shifted: boolean = false): void {
    this.code = code;
    this.automaticShift = shifted && !this.manual.includes('shift');
    this.invalidKey = false;
  }

  private typeKey(text: string): void {
    if (/^[a-zA-Z]$/.test(text)) this.setKey('Key' + text.toUpperCase());
    else if (text === ' ') this.setKey('Space');
    else {
      const key = SYMBOL_KEYS.find((item: SymbolKey): boolean => text.length === 1 && item.pair.includes(text));
      this.setKey(key?.code ?? '', key?.pair.charAt(1) === text);
      this.invalidKey = !key;
    }
  }

  @Builder
  private Header() {
    Row() {
      Stack({ alignContent: Alignment.Start }) {
        if (this.status === 'saving') {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 16 });
        } else if (this.making) {
          Stack() {
            YuyuIcon({ icon: 'arrow-left', iconSize: 24, tint: this.palette.control });
          }.width(44).height(44).accessibilityGroup(true).accessibilityText(this.words().back)
          .onClick((): void => { this.making = false; });
        }
      }.width('22%');
      Text(this.making ? this.words().make : this.words().title)
        .layoutWeight(1).fontSize(17).fontWeight(FontWeight.Bold).textAlign(TextAlign.Center)
        .fontColor(this.palette.ink);
      Text(this.making ? this.words().add : this.words().done)
        .width('22%').constraintSize({ minHeight: 44, minWidth: 44 }).padding({ right: 14 })
        .fontSize(16).fontWeight(FontWeight.Medium).textAlign(TextAlign.End)
        .fontColor(this.canFinish() ? this.palette.control : this.palette.disabled)
        .enabled(this.canFinish()).onClick((): void => this.finish());
    }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 4, right: 4 });
  }

  @Builder
  private ShortcutRow(item: RemoteDesktopShortcut) {
    Column() {
      if (this.items[0]?.id !== item.id) {
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle).margin({ left: 50 });
      }
      Row() {
        Stack() {
          YuyuIcon({ icon: 'minus-circle', iconSize: 22, tint: this.palette.danger });
        }.width(48).height(48).accessibilityGroup(true).accessibilityText(this.words().remove + this.nameOf(item))
        .onClick((): void => this.remove(item.id));
        Row({ space: 8 }) {
          Text(this.nameOf(item)).layoutWeight(1).fontSize(16).fontColor(this.palette.ink)
            .wordBreak(WordBreak.BREAK_ALL);
          if (!item.key || item.name) {
            Text(this.symbolOf(item)).constraintSize({ maxWidth: '55%' }).fontSize(15).fontColor(this.palette.ink2)
              .letterSpacing(0.5).wordBreak(WordBreak.BREAK_ALL).textAlign(TextAlign.End);
          }
        }.layoutWeight(1).padding({ top: 5, bottom: 5 }).accessibilityGroup(true)
        .accessibilityText(desktopShortcutA11y(this.language, this.os, item));
        Stack() {
          YuyuIcon({ icon: 'drag', iconSize: 22, tint: this.palette.faint });
        }.width(48).height(48).accessibilityGroup(true).accessibilityText(this.words().reorder + this.nameOf(item))
        .bindMenu([
          { value: this.words().moveUp, enabled: this.indexOf(item.id) > 0, action: (): void => this.nudge(item.id, -1) },
          { value: this.words().moveDown, enabled: this.indexOf(item.id) < this.items.length - 1,
            action: (): void => this.nudge(item.id, 1) },
        ]);
      }.width('100%').constraintSize({ minHeight: 50 });
    }.width('100%').backgroundColor(this.palette.raised)
    .borderRadius({
      topLeft: this.items[0]?.id === item.id ? 14 : 0, topRight: this.items[0]?.id === item.id ? 14 : 0,
      bottomLeft: this.items[this.items.length - 1]?.id === item.id ? 14 : 0,
      bottomRight: this.items[this.items.length - 1]?.id === item.id ? 14 : 0,
    });
  }

  @Builder
  private AddButtons() {
    Column() {
      if (this.available().length > 0) {
        Text(this.words().tapToAdd).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2)
          .padding({ left: 4, top: this.items.length ? 18 : 4, bottom: 8 });
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
          ForEach(this.available(), (item: RemoteDesktopShortcut) => {
            Row({ space: 7 }) {
              YuyuIcon({ icon: 'plus', iconSize: 18, tint: this.palette.control });
              Text(this.nameOf(item)).fontSize(15).fontColor(this.palette.ink).flexShrink(1);
              Text(this.symbolOf(item)).fontSize(14).fontColor(this.palette.ink2)
                .letterSpacing(0.4).wordBreak(WordBreak.BREAK_ALL).flexShrink(1);
            }.constraintSize({ minHeight: 44, minWidth: 44, maxWidth: '100%' })
            .padding({ left: 11, right: 14, top: 4, bottom: 4 }).borderRadius(12).backgroundColor(this.palette.raised)
            .accessibilityGroup(true).accessibilityText(desktopShortcutA11y(this.language, this.os, item))
            .accessibilityDescription(this.words().tapToAdd)
            .onClick((): void => this.append(item));
          }, (item: RemoteDesktopShortcut): string => item.id);
        }.width('100%');
      }
      Text(this.words().make).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
        .width('100%').constraintSize({ minHeight: 50 }).margin({ top: 16 }).textAlign(TextAlign.Center)
        .borderRadius(14).backgroundColor(this.palette.raised).onClick((): void => this.begin());
    }.width('100%').alignItems(HorizontalAlign.Start)
    .enabled(this.items.length < MAX_SHORTCUTS).opacity(this.items.length < MAX_SHORTCUTS ? 1 : 0.45);
  }

  @Builder
  private Editor() {
    List() {
      ForEach(this.items, (item: RemoteDesktopShortcut) => {
        ListItem() {
          this.ShortcutRow(item);
        }
      }, (item: RemoteDesktopShortcut): string => JSON.stringify(item))
        .onMove((from: number, to: number): void => this.move(from, to));
      ListItem() {
        this.AddButtons();
      }
    }.width('100%').layoutWeight(1).padding({ left: 16, right: 16, top: 4 })
    .contentEndOffset(this.bottom + 16).scrollBar(BarState.Off)
    .enabled(this.status === 'ready').opacity(this.status === 'ready' ? 1 : 0.45);
  }

  @Builder
  private Combo() {
    Flex({
      wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center,
      alignContent: FlexAlign.Center, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) },
    }) {
      ForEach(FACES, (face: ModifierFace) => {
        if (this.hasModifier(face.value)) {
          Text(this.os === 'mac' ? face.mac : face.windows)
            .fontSize(20).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
            .constraintSize({ minWidth: 48, minHeight: 48 }).padding({ left: 12, right: 12 })
            .textAlign(TextAlign.Center).borderRadius(11).backgroundColor(this.palette.selected)
            .accessibilityLevel('no');
        }
      }, (face: ModifierFace): string => face.value);
      TextInput({ text: this.keyText(this.code), placeholder: this.words().pressKey })
        .id(KEY_FIELD).enableAutoFill(false).enablePreviewText(false).enterKeyType(EnterKeyType.Done)
        .fontSize(this.code ? 20 : 14).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
        .placeholderColor(this.palette.ink3).textAlign(TextAlign.Center)
        .width(!this.code ? '110fp' : this.keyText(this.code).length === 1 ? '48fp' : '88fp')
        .height('48fp').constraintSize({ minWidth: 48, minHeight: 48, maxWidth: '100%' }).padding(0)
        .border({ style: BorderStyle.Dashed, color: this.palette.faint, width: this.code ? 0 : 1.5, radius: 11 })
        .backgroundColor(this.code ? this.palette.selected : Color.Transparent)
        .accessibilityText(this.words().pressKey).accessibilityDescription(this.keyText(this.code, true))
        .onAppear((): void => { this.getUIContext().getFocusController().requestFocus(KEY_FIELD); })
        .onWillInsert((value: InsertValue): boolean => {
          // Keep a single key when typing over an earlier choice, regardless of caret position.
          this.typeKey(value.insertValue);
          return false;
        })
        .onWillDelete((): boolean => {
          this.setKey('');
          return false;
        })
        .onChange((text: string): void => {
          // Some keyboards report the empty edit after a rejected insertion.
          // Deletion is handled above. A hardware key may skip onWillInsert.
          if (!text) return;
          const previous = this.keyText(this.code);
          if (text === previous) {
            if (this.automaticShift) this.typeKey(text);
          } else {
            this.typeKey(text.startsWith(previous) ? text.slice(previous.length) : text);
          }
        });
    }.width('100%').constraintSize({ minHeight: 92 }).padding(8)
    .backgroundColor(this.palette.raised).borderRadius(16);
  }

  @Builder
  private Modifiers() {
    Row({ space: 8 }) {
      ForEach(FACES, (face: ModifierFace) => {
        Column({ space: 1 }) {
          Text(this.os === 'mac' ? face.mac : face.windows).fontSize(18).fontWeight(FontWeight.Medium)
            .textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_ALL)
            .fontColor(this.hasModifier(face.value) ? Color.White : this.palette.ink);
          if (this.os === 'mac') {
            Text(face.caption).fontSize(11.5).textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_ALL)
              .fontColor(this.hasModifier(face.value) ? Color.White : this.palette.ink2);
          }
        }.layoutWeight(1).constraintSize({ minHeight: 56, minWidth: 44 }).padding(4)
        .justifyContent(FlexAlign.Center).borderRadius(13)
        .backgroundColor(this.hasModifier(face.value) ? this.palette.switchOn : this.palette.raised)
        .accessibilityGroup(true).accessibilitySelected(this.hasModifier(face.value))
        .accessibilityText(this.os === 'mac' ? face.caption : face.windows)
        .onClick((): void => this.toggle(face.value));
      }, (face: ModifierFace): string => face.value);
    }.width('100%').margin({ top: 10 });
  }

  @Builder
  private SpecialKeys() {
    Scroll() {
      Row({ space: 6 }) {
        ForEach(SPECIAL_KEYS, (key: string) => {
          Text(this.keyText(key)).fontSize(15).fontColor(this.code === key ? Color.White : this.palette.ink)
            .constraintSize({ minHeight: 44, minWidth: 46 }).padding({ left: 12, right: 12 })
            .textAlign(TextAlign.Center).borderRadius(11)
            .backgroundColor(this.code === key ? this.palette.switchOn : this.palette.raised)
            .accessibilityText(this.keyText(key, true)).accessibilitySelected(this.code === key)
            .onClick((): void => { this.setKey(this.code === key ? '' : key); });
        }, (key: string): string => key);
      }.padding({ left: 16, right: 16 });
    }.width('100%').margin({ top: 10 }).scrollable(ScrollDirection.Horizontal)
    .align(Alignment.Start).scrollBar(BarState.Off);
  }

  @Builder
  private Maker() {
    Scroll() {
      Column() {
        Column() {
          this.Combo();
          if (this.invalidKey) {
            Text(this.words().invalidKey).fontSize(14).fontColor(this.palette.danger).margin({ top: 8 });
          }
          this.Modifiers();
        }.width('100%').padding({ left: 16, right: 16 });
        this.SpecialKeys();
        Column({ space: 12 }) {
          Row({ space: 12 }) {
            Text(this.words().name).fontSize(16).fontColor(this.palette.ink2)
              .constraintSize({ minWidth: 48, maxWidth: '40%' });
            TextInput({ text: this.label, placeholder: this.words().optional })
              .layoutWeight(1).height('44fp').constraintSize({ minHeight: 44, minWidth: 44 }).padding(0)
              .enableAutoFill(false).enterKeyType(EnterKeyType.Done).maxLength(MAX_SHORTCUT_NAME)
              .fontSize(16).fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
              .backgroundColor(Color.Transparent).accessibilityText(this.words().name)
              .onChange((text: string): void => { this.label = text; });
          }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
          .borderRadius(14).backgroundColor(this.palette.raised);
          Text(this.words().tryOnComputer).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
            .width('100%').constraintSize({ minHeight: 50 }).textAlign(TextAlign.Center)
            .borderRadius(14).backgroundColor(this.palette.raised)
            .enabled(this.draft() !== undefined).opacity(this.draft() ? 1 : 0.45)
            .onClick((): void => {
              const item = this.draft();
              if (item) this.onTry(item);
            });
        }.width('100%').padding({ left: 16, right: 16, top: 12 });
      }.width('100%').padding({ top: 4, bottom: this.bottom + 16 });
    }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off);
  }

  build() {
    Column() {
      Column().width(36).height(5).borderRadius(3).backgroundColor(this.palette.lineStrong).margin({ top: 7 });
      this.Header();
      if (this.status === 'reading' || this.status === 'failed') {
        Stack() {
          if (this.status === 'reading') {
            TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 20 });
          } else {
            Text(this.words().failed).fontSize(16).fontColor(this.palette.control)
              .constraintSize({ minHeight: 44, minWidth: 44 }).textAlign(TextAlign.Center)
              .onClick((): void => this.onRetry());
          }
        }.width('100%').layoutWeight(1);
      } else if (this.making) {
        this.Maker();
      } else {
        this.Editor();
      }
    }.width('100%').height(Math.min(this.sheetHeight, this.making ? 800 : 752))
    .backgroundColor(this.palette.tray).borderRadius({ topLeft: 26, topRight: 26 }).clip(true)
    .hitTestBehavior(HitTestMode.BLOCK_HIERARCHY);
  }
}
