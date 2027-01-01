import { LengthMetrics } from '@kit.ArkUI';
import {
  MAX_SHORTCUT_NAME, canonicalModifiers, cleanShortcutName, harmonyKeyCodeToW3C,
  hasDuplicateShortcutKey, isPresetFor, isShortcutCode, isValidCustomKey, newShortcutId,
  sameShortcutKey, shortcutKey,
} from '@yuyu/kit';
import type { RemoteDesktopModifier, RemoteDesktopShortcut, ShortcutDraft, ShortcutKey, ShortcutOS } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import {
  desktopShortcutRecognizedName, desktopShortcutStrings,
} from '../yuyu/DesktopShortcutStrings';
import type { DesktopShortcutStrings } from '../yuyu/DesktopShortcutStrings';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

const EDITOR_FOCUS_ID: string = 'desktop-shortcut-editor';

interface ModifierOption {
  value: RemoteDesktopModifier;
  caption: string;
}

const MAC_MODS: ModifierOption[] = [
  { value: 'meta', caption: 'Command' },
  { value: 'alt', caption: 'Option' },
  { value: 'ctrl', caption: 'Control' },
  { value: 'shift', caption: 'Shift' },
];

const WIN_MODS: ModifierOption[] = [
  { value: 'meta', caption: 'Win' },
  { value: 'alt', caption: 'Alt' },
  { value: 'ctrl', caption: 'Ctrl' },
  { value: 'shift', caption: 'Shift' },
];

const ROW_DIGITS: string[] = [
  'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
];
const ROW_TOP: string[] = [
  'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP',
];
const ROW_MID: string[] = [
  'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL',
];
const ROW_BOT: string[] = [
  'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM',
];

const FN_ROWS: string[][] = [
  ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'],
  ['F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
  ['F13', 'F14', 'F15', 'F16', 'F17', 'F18'],
  ['F19', 'F20', 'F21', 'F22', 'F23', 'F24'],
];

const OTHER_KEYS: string[] = [
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'Tab', 'Escape', 'Enter', 'Backspace', 'Delete',
  'Home', 'End', 'PageUp', 'PageDown',
  'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash',
  'Semicolon', 'Quote', 'Comma', 'Period', 'Slash',
];

const PUNCTUATION_FACE = new Map<string, string>([
  ['Backquote', '\u0060'], ['Minus', '-'], ['Equal', '='], ['BracketLeft', '['],
  ['BracketRight', ']'], ['Backslash', '\\'], ['Semicolon', ';'], ['Quote', "'"],
  ['Comma', ','], ['Period', '.'], ['Slash', '/'],
]);

function keyTabOf(code: string): number {
  if (!code || /^(Key[A-Z]|Digit[0-9])$/.test(code)) return 0;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return 1;
  return 2;
}

function physicalModifier(event: KeyEvent, name: string): boolean {
  try {
    return event.getModifierKeyState !== undefined && event.getModifierKeyState([name]);
  } catch {
    return false;
  }
}

@Component
export struct DesktopShortcutEditor {
  @Prop language: string;
  @Prop os: ShortcutOS;
  @Prop stored: RemoteDesktopShortcut[];
  @Prop targetId: string = '';
  @Prop initialCode: string = '';
  @Prop initialModifiers: RemoteDesktopModifier[] = [];
  @Prop initialName: string = '';
  @Prop initialHand: boolean = true;
  @Prop initialNameEdited: boolean = false;
  @Prop bottom: number;
  @Prop palette: ThemePalette;
  @Prop status: string = 'ready';
  onRetry: () => void = () => {};
  onCancel: () => void = () => {};
  onSave: (draft: ShortcutDraft) => void = () => {};
  onDelete: () => void = () => {};

  @State private code: string = '';
  @State private modifiers: RemoteDesktopModifier[] = [];
  @State private label: string = '';
  @State private atHand: boolean = true;
  @State private tab: number = 0;
  @State private nameEdited: boolean = false;
  private draftId: string = '';
  private nameFocused: boolean = false;
  private settingLabel: boolean = false;
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.draftId = this.targetId && !isPresetFor(this.targetId, this.os) ? this.targetId : newShortcutId();
    if (this.initialCode === 'MetaLeft' && this.initialModifiers.length === 0) {
      this.code = '';
      this.modifiers = ['meta'];
    } else {
      this.code = this.initialCode;
      this.modifiers = canonicalModifiers(this.initialModifiers, this.os);
    }
    this.label = this.initialName;
    this.atHand = this.initialHand;
    this.nameEdited = this.initialNameEdited;
    this.tab = keyTabOf(this.code);
  }

  aboutToDisappear(): void {
    this.active = false;
  }

  private isBusy(): boolean {
    return this.status !== 'ready';
  }

  private focusEditor(): void {
    if (!this.active) return;
    try {
      this.getUIContext().getFocusController().requestFocus(EDITOR_FOCUS_ID);
    } catch {
      // Ignore focus errors when the sheet is closing or detached.
    }
  }

  private words(): DesktopShortcutStrings {
    return desktopShortcutStrings(this.language);
  }

  private isEditing(): boolean {
    return this.targetId.length > 0;
  }

  private modOptions(): ModifierOption[] {
    return this.os === 'mac' ? MAC_MODS : WIN_MODS;
  }

  private modText(mod: RemoteDesktopModifier): string {
    if (this.os === 'mac') {
      if (mod === 'meta') return '⌘';
      if (mod === 'alt') return '⌥';
      if (mod === 'ctrl') return '⌃';
      return '⇧';
    }
    if (mod === 'meta') return 'Win';
    if (mod === 'alt') return 'Alt';
    if (mod === 'ctrl') return 'Ctrl';
    return 'Shift';
  }

  private keyFace(code: string, spoken: boolean = false): string {
    switch (code) {
      case 'MetaLeft': return this.os === 'mac' ? '⌘' : 'Win';
      case 'Space': return this.words().space;
      case 'Escape': return 'Esc';
      case 'Tab': return 'Tab';
      case 'Enter': return this.words().enter;
      case 'Backspace': return this.words().backspace;
      case 'Delete': return this.words().deleteKey;
      case 'ArrowUp': return spoken ? this.words().up : '↑';
      case 'ArrowDown': return spoken ? this.words().down : '↓';
      case 'ArrowLeft': return spoken ? this.words().left : '←';
      case 'ArrowRight': return spoken ? this.words().right : '→';
      case 'PageUp': return spoken ? 'Page Up' : 'PgUp';
      case 'PageDown': return spoken ? 'Page Down' : 'PgDn';
      default: {
        const punct = PUNCTUATION_FACE.get(code);
        if (punct !== undefined) return punct;
        return code.replace(/^(Key|Digit)/, '');
      }
    }
  }

  private setLabelQuietly(value: string): void {
    this.settingLabel = true;
    this.label = value;
    this.settingLabel = false;
  }

  private currentKey(): ShortcutKey | undefined {
    if (this.code) {
      return { code: this.code, modifiers: canonicalModifiers(this.modifiers, this.os) };
    }
    if (this.os === 'windows' && this.modifiers.length === 1 && this.modifiers[0] === 'meta') {
      return { code: 'MetaLeft', modifiers: [] };
    }
    return undefined;
  }

  private previewModifiers(): RemoteDesktopModifier[] {
    const current = this.currentKey();
    if (current) return canonicalModifiers(current.modifiers, this.os);
    return canonicalModifiers(this.modifiers, this.os);
  }

  private previewCode(): string {
    const current = this.currentKey();
    return current ? current.code : this.code;
  }

  private syncAutoName(): void {
    if (this.nameEdited) return;
    const current = this.currentKey();
    if (!current) {
      this.setLabelQuietly('');
      return;
    }
    const recognized = desktopShortcutRecognizedName(this.language, this.os, current);
    this.setLabelQuietly(recognized ?? '');
  }

  private toggleModifier(mod: RemoteDesktopModifier): void {
    if (this.nameFocused) this.focusEditor();
    const next = this.modifiers.includes(mod)
      ? this.modifiers.filter((item: RemoteDesktopModifier): boolean => item !== mod)
      : this.modifiers.concat([mod]);
    this.modifiers = canonicalModifiers(next, this.os);
    this.syncAutoName();
  }

  private chooseKey(code: string): void {
    if (this.nameFocused) this.focusEditor();
    this.code = this.code === code ? '' : code;
    this.syncAutoName();
  }

  private unchangedPresetKey(): boolean {
    const current = this.currentKey();
    if (!this.targetId || !isPresetFor(this.targetId, this.os) || !current) return false;
    return sameShortcutKey(shortcutKey({ id: this.targetId }, this.os), current);
  }

  private isDuplicate(): boolean {
    const current = this.currentKey();
    if (!current) return false;
    if (this.unchangedPresetKey()) return false;
    const allowRestore = !this.isEditing() && !this.nameEdited && this.atHand;
    return hasDuplicateShortcutKey(
      this.stored, this.os, current, this.targetId || undefined, allowRestore,
    );
  }

  private canSave(): boolean {
    const current = this.currentKey();
    if (this.isBusy() || !current) return false;
    if (!cleanShortcutName(this.label).ok) return false;
    if (this.isDuplicate()) return false;
    if (this.unchangedPresetKey() && !this.nameEdited) return true;
    return isValidCustomKey(current, this.os);
  }

  private submit(): void {
    const current = this.currentKey();
    if (!this.canSave() || !current) return;
    this.onSave({
      id: this.draftId,
      key: current,
      name: this.label,
      hand: this.atHand,
      nameEdited: this.nameEdited,
    });
  }

  private handleHardwareKey(event: KeyEvent): boolean {
    if (this.nameFocused || this.isBusy() || event.type !== KeyType.Down) return false;
    const mapped = harmonyKeyCodeToW3C(event.keyCode);
    if (!mapped) return false;
    const held: RemoteDesktopModifier[] = [];
    if (physicalModifier(event, 'Ctrl')) held.push('ctrl');
    if (physicalModifier(event, 'Alt')) held.push('alt');
    if (physicalModifier(event, 'Shift')) held.push('shift');
    if (event.metaKey === 1) held.push('meta');
    if (this.os === 'windows' && mapped === 'MetaLeft' &&
      held.every((mod: RemoteDesktopModifier): boolean => mod === 'meta')) {
      this.modifiers = ['meta'];
      this.code = '';
      this.tab = 0;
      this.syncAutoName();
      return true;
    }
    if (!isShortcutCode(mapped)) return false;
    this.modifiers = canonicalModifiers(held, this.os);
    this.code = mapped;
    this.tab = keyTabOf(mapped);
    this.syncAutoName();
    return true;
  }

  @Builder
  private Header() {
    Row() {
      Text(this.words().cancel)
        .width('24%').constraintSize({ minHeight: 44, minWidth: 48 }).padding({ left: 12 })
        .fontSize(16).fontColor(this.palette.control).textAlign(TextAlign.Start)
        .onClick((): void => this.onCancel());
      Row({ space: 8 }) {
        Text(this.isEditing() ? this.words().title : this.words().addTitle)
          .fontSize(17).fontWeight(FontWeight.Bold).textAlign(TextAlign.Center)
          .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);
        if (this.status === 'reading' || this.status === 'saving') {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 16 });
        }
      }.layoutWeight(1).justifyContent(FlexAlign.Center);
      Text(this.words().save)
        .width('24%').constraintSize({ minHeight: 44, minWidth: 48 }).padding({ right: 12 })
        .fontSize(16).fontWeight(FontWeight.Bold).textAlign(TextAlign.End)
        .fontColor(this.canSave() ? this.palette.control : this.palette.disabled)
        .enabled(this.canSave())
        .onClick((): void => this.submit());
    }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 4, right: 4 });
  }

  @Builder
  private Preview() {
    Column({ space: 6 }) {
      Flex({
        wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center,
        alignContent: FlexAlign.Center, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) },
      }) {
        if (!this.previewCode() && this.previewModifiers().length === 0) {
          Text(this.words().pickKey).fontSize(14).fontColor(this.palette.ink3);
        } else {
          ForEach(this.previewModifiers(), (mod: RemoteDesktopModifier) => {
            Stack() {
              if (this.os === 'mac') {
                YuyuIcon({ icon: 'mac-' + mod, iconSize: 26, tint: this.palette.ink });
              } else {
                Text(this.modText(mod)).fontSize(20).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
              }
            }
            .constraintSize({ minWidth: 56, minHeight: 56 }).padding({ left: 12, right: 12 })
            .borderRadius(12).backgroundColor(this.palette.raised)
            .border({ width: 0.75, color: this.palette.lineStrong })
            .accessibilityLevel('no');
          }, (mod: RemoteDesktopModifier): string => mod);
          if (this.previewCode()) {
            Stack() {
              Text(this.keyFace(this.previewCode())).fontSize(24).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
            }
            .constraintSize({ minWidth: 56, minHeight: 56 }).padding({ left: 12, right: 12 })
            .borderRadius(12).backgroundColor(this.palette.raised)
            .border({ width: 0.75, color: this.palette.lineStrong })
            .accessibilityLevel('no');
          }
        }
      }
      .width('100%').constraintSize({ minHeight: 104 }).padding(12)
      .borderRadius(16).backgroundColor(this.palette.hover)
      .border({ width: 0.75, color: this.palette.lineSubtle });
      if (this.isDuplicate()) {
        Text(this.words().duplicate).fontSize(13).fontColor(this.palette.danger).width('100%').padding({ left: 4 });
      }
    }
    .width('100%')
    .id(EDITOR_FOCUS_ID)
    .focusable(true)
    .focusOnTouch(true)
    .onAppear((): void => this.focusEditor());
  }

  @Builder
  private Modifiers() {
    Text(this.words().hold).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2)
      .width('100%').padding({ left: 4, top: 12, bottom: 8 });
    Row({ space: 8 }) {
      ForEach(this.modOptions(), (option: ModifierOption) => {
        Column({ space: 3 }) {
          if (this.os === 'mac') {
            YuyuIcon({
              icon: 'mac-' + option.value, iconSize: 20,
              tint: this.modifiers.includes(option.value) ? this.palette.onFill : this.palette.ink,
            });
            Text(option.caption).fontSize(11.5).maxFontScale(1.3).textAlign(TextAlign.Center)
              .fontColor(this.modifiers.includes(option.value) ? this.palette.onFill : this.palette.ink2)
              .fontWeight(this.modifiers.includes(option.value) ? FontWeight.Bold : FontWeight.Normal);
          } else {
            Text(option.caption).fontSize(15).maxFontScale(1.3).textAlign(TextAlign.Center)
              .fontColor(this.modifiers.includes(option.value) ? this.palette.onFill : this.palette.ink)
              .fontWeight(FontWeight.Medium);
          }
        }
        .layoutWeight(1).constraintSize({ minHeight: 56, minWidth: 44 }).padding(4)
        .justifyContent(FlexAlign.Center).borderRadius(12)
        .backgroundColor(this.modifiers.includes(option.value) ? this.palette.switchOn : this.palette.raised)
        .accessibilityGroup(true).accessibilitySelected(this.modifiers.includes(option.value))
        .accessibilityText(option.caption)
        .onClick((): void => this.toggleModifier(option.value));
      }, (option: ModifierOption): string => this.os + option.value);
    }.width('100%');
  }

  @Builder
  private KeyTab(index: number, label: string) {
    Column() {
      Text(label)
        .fontSize(13.5).minFontSize(9).maxFontSize(13.5).maxFontScale(1.25)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .fontWeight(this.tab === index ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.tab === index ? this.palette.ink : this.palette.ink2)
        .width('100%').height('100%').padding({ left: 4, right: 4 }).textAlign(TextAlign.Center)
        .borderRadius(11)
        .backgroundColor(this.tab === index ? this.palette.raised : Color.Transparent);
    }
    .layoutWeight(1).height('100%').padding(3)
    .accessibilityGroup(true).accessibilityText(label).accessibilitySelected(this.tab === index)
    .onClick((): void => { this.tab = index; });
  }

  @Builder
  private KeyCap(code: string, flex: boolean) {
    Text(this.keyFace(code))
      .fontSize(flex ? 18 : 15).maxFontScale(1.3).fontWeight(this.code === code ? FontWeight.Bold : FontWeight.Medium)
      .fontColor(this.code === code ? this.palette.onFill : this.palette.ink)
      .textAlign(TextAlign.Center)
      .layoutWeight(flex ? 1 : 0)
      .constraintSize({ minHeight: 44, minWidth: flex ? 28 : 44 })
      .padding(flex ? { left: 2, right: 2 } : { left: 12, right: 12 })
      .borderRadius(8)
      .backgroundColor(this.code === code ? this.palette.switchOn : this.palette.raised)
      .accessibilityText(this.keyFace(code, true))
      .accessibilitySelected(this.code === code)
      .onClick((): void => this.chooseKey(code));
  }

  @Builder
  private LettersGrid() {
    Column({ space: 8 }) {
      Row({ space: 5 }) {
        ForEach(ROW_DIGITS, (code: string) => { this.KeyCap(code, true); }, (code: string): string => code);
      }.width('100%');
      Row({ space: 5 }) {
        ForEach(ROW_TOP, (code: string) => { this.KeyCap(code, true); }, (code: string): string => code);
      }.width('100%');
      Row({ space: 5 }) {
        ForEach(ROW_MID, (code: string) => { this.KeyCap(code, true); }, (code: string): string => code);
      }.width('90%');
      Row({ space: 5 }) {
        ForEach(ROW_BOT, (code: string) => { this.KeyCap(code, true); }, (code: string): string => code);
      }.width('70%');
    }.width('100%').alignItems(HorizontalAlign.Center).margin({ top: 10 });
  }

  @Builder
  private FunctionGrid() {
    Column({ space: 8 }) {
      ForEach(FN_ROWS, (row: string[], rowIndex: number) => {
        Row({ space: 6 }) {
          ForEach(row, (code: string) => { this.KeyCap(code, true); }, (code: string): string => code);
        }.width('100%');
      }, (_row: string[], rowIndex: number): string => rowIndex.toString());
    }.width('100%').margin({ top: 10 });
  }

  @Builder
  private OtherGrid() {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(8) } }) {
      ForEach(OTHER_KEYS, (code: string) => {
        this.KeyCap(code, false);
      }, (code: string): string => code);
    }.width('100%').margin({ top: 10 });
  }

  build() {
    Column() {
      this.Header();
      if (this.status === 'failed') {
        Text(this.words().failed)
          .width('100%').constraintSize({ minHeight: 44 }).padding({ left: 16, right: 16 })
          .fontSize(15).fontColor(this.palette.control).textAlign(TextAlign.Center)
          .onClick((): void => this.onRetry());
      }
      Scroll() {
        Column() {
          this.Preview();
          this.Modifiers();
          Text(this.words().thenPress).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2)
            .width('100%').padding({ left: 4, top: 14, bottom: 8 });
          Row() {
            this.KeyTab(0, this.words().lettersAndNumbers);
            this.KeyTab(1, this.words().functionKeys);
            this.KeyTab(2, this.words().otherKeys);
          }.width('100%').height(48).borderRadius(14).backgroundColor(this.palette.hover);
          if (this.tab === 0) {
            this.LettersGrid();
          } else if (this.tab === 1) {
            this.FunctionGrid();
          } else {
            this.OtherGrid();
          }
          Row({ space: 14 }) {
            Text(this.words().name).fontSize(15).fontColor(this.palette.ink2)
              .constraintSize({ minWidth: 44, maxWidth: '35%' });
            TextInput({ text: this.label })
              .layoutWeight(1).constraintSize({ minHeight: 44, minWidth: 44 }).padding(0)
              .enableAutoFill(false).enterKeyType(EnterKeyType.Done).maxLength(MAX_SHORTCUT_NAME)
              .fontSize(16).fontColor(this.palette.ink).backgroundColor(Color.Transparent)
              .accessibilityText(this.words().name)
              .onFocus((): void => { this.nameFocused = true; })
              .onBlur((): void => {
                this.nameFocused = false;
                this.focusEditor();
              })
              .onSubmit((): void => this.focusEditor())
              .onChange((text: string): void => {
                if (this.settingLabel) return;
                if (text !== this.label) {
                  this.label = text;
                  this.nameEdited = true;
                }
              });
          }
          .width('100%').constraintSize({ minHeight: 52 }).margin({ top: 14 }).padding({ left: 14, right: 14 })
          .borderRadius(14).backgroundColor(this.palette.raised);
          Row() {
            Text(this.words().keepAtHand).layoutWeight(1).fontSize(15).maxFontScale(1.4).fontColor(this.palette.ink);
            Toggle({ type: ToggleType.Switch, isOn: this.atHand })
              .selectedColor(this.palette.switchOn).hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
          }
          .width('100%').constraintSize({ minHeight: 52 }).margin({ top: 10 }).padding({ left: 14, right: 10 })
          .borderRadius(14).backgroundColor(this.palette.raised)
          .accessibilityGroup(true).accessibilityText(this.words().keepAtHand).accessibilityChecked(this.atHand)
          .onClick((): void => { this.atHand = !this.atHand; });
          if (this.isEditing()) {
            Text(this.words().remove)
              .width('100%').constraintSize({ minHeight: 52 }).margin({ top: 14 })
              .fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.palette.danger)
              .textAlign(TextAlign.Center).borderRadius(14).backgroundColor(this.palette.dangerTint)
              .enabled(!this.isBusy()).opacity(this.isBusy() ? 0.45 : 1)
              .onClick((): void => this.onDelete());
          }
        }.width('100%').padding({ left: 16, right: 16, top: 4, bottom: this.bottom + 16 });
      }
      .width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
      .enabled(!this.isBusy()).opacity(this.isBusy() ? 0.55 : 1);
    }
    .width('100%').height('100%')
    .onKeyEvent((event: KeyEvent): boolean => this.handleHardwareKey(event));
  }
}
