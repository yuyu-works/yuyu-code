import { harmonyKeyCodeToW3C, RemoteDesktopStickyModifiers } from '@yuyu/kit';
import type { RemoteDesktopInputEvent, RemoteDesktopModifier } from '@yuyu/kit';
import { DesktopBackspace, DesktopKeyRepeat, desktopKeyRepeats } from '../state/RemoteDesktopKeyboard';
import { DESKTOP_KEY_ROW, desktopKeyStep, desktopTextScale } from '../state/RemoteDesktopLayout';
import {
  toolbarCommit, toolbarIsMac, toolbarKey, toolbarModifier, toolbarText,
} from '../state/RemoteDesktopToolbarInput';
import { DesktopTyping } from '../state/RemoteDesktopTyping';
import type { ThemePalette } from '../theme/Palette';
import { desktopControlsStrings } from '../yuyu/RemoteDesktopStrings';
import type { DesktopControlsStrings } from '../yuyu/RemoteDesktopStrings';
import { YuyuIcon } from './YuyuIcon';

const FIELD: string = 'remote-desktop-ime-';
const HIDE_WIDTH: number = 58;
const KEY_SPACE: number = 6;

// The keys a phone's keyboard does not have, above it. What it types goes straight to the computer.
@Component
export struct RemoteDesktopKeyRow {
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop platform: string;
  @Prop canControl: boolean;
  @Prop wide: number;
  @Prop side: number;
  // Below the row, when no system keyboard is there.
  @Prop bottom: number;
  sticky: RemoteDesktopStickyModifiers = new RemoteDesktopStickyModifiers();
  @Link @Watch('refreshModifiers') stickyRevision: number;
  onInput: (event: RemoteDesktopInputEvent, repeated?: boolean) => void = () => {};
  onClose: () => void = () => {};
  onPasteKey?: (event: KeyEvent) => boolean;
  // Runs before a key takes the modifiers that were tapped once.
  onBeforeKey: () => void = (): void => {};
  @State private typed: string[] = ['', ''];
  @State private word: string = '';
  @State private active: RemoteDesktopModifier[] = [];
  @State private locked: RemoteDesktopModifier[] = [];
  private editing: boolean = false;
  private longPressed: boolean = false;
  private repeat: DesktopKeyRepeat = new DesktopKeyRepeat();
  private typing: DesktopTyping = new DesktopTyping();
  private backspace: DesktopBackspace = new DesktopBackspace();
  private endedWord: boolean = false;

  aboutToAppear(): void {
    this.refreshModifiers();
  }

  aboutToDisappear(): void {
    this.repeat.stop();
    this.backspace.clear();
  }

  private copy(): DesktopControlsStrings { return desktopControlsStrings(this.language); }

  private refreshModifiers(): void {
    this.active = this.sticky.activeModifiers();
    this.locked = this.active.filter((mod: RemoteDesktopModifier): boolean => this.sticky.modeOf(mod) === 'locked');
  }

  private send(events: RemoteDesktopInputEvent[]): void {
    for (const event of events) this.onInput(event);
    this.stickyRevision++;
  }

  private sendKey(code: string): void {
    if (!this.canControl) return;
    this.onBeforeKey();
    this.send([toolbarKey(code, this.sticky)]);
  }

  private commit(text: string): void {
    if (!this.canControl || text.length === 0) return;
    this.onBeforeKey();
    this.send(toolbarCommit(text, false, this.sticky));
  }

  private focus(): void {
    this.getUIContext().getFocusController().requestFocus(FIELD + this.typing.field);
  }

  private read(field: number, text: string, word: string): void {
    if (text.length > 0) {
      // Only a change of state empties the field.
      this.typed[field] = text;
      this.typed[field] = '';
    }
    this.commit(this.typing.read(field, text, word));
    this.word = this.typing.word;
  }

  // Whether the key went to a word that is still being put together.
  private endWord(code: string): boolean {
    const text = this.typing.end(code);
    if (text === undefined) return false;
    this.word = '';
    this.focus();
    this.commit(text);
    return true;
  }

  private press(code: string): void {
    if (!this.endWord(code)) this.sendKey(code);
  }

  // Backspace from either keyboard. Held on an unfinished word, it does not go on to delete on the computer.
  private erase(from: 'key' | 'delete'): void {
    if (this.endedWord || !this.backspace.take(from)) return;
    if (this.endWord('Backspace')) this.endedWord = from === 'key';
    else this.sendKey('Backspace');
  }

  private released(): void {
    this.endedWord = false;
    this.backspace.clear();
  }

  private hold(code: string): void {
    this.longPressed = true;
    if (this.endWord(code)) return;
    if (!desktopKeyRepeats(code)) {
      this.sendKey(code);
      return;
    }
    if (!this.canControl) return;
    this.onBeforeKey();
    // A one-shot modifier stays on for as long as the key is held.
    const event = toolbarKey(code, this.sticky);
    this.stickyRevision++;
    this.repeat.start((repeated: boolean): void => {
      if (this.canControl) this.onInput(event, repeated);
      else this.repeat.stop();
    });
  }

  private modifiers(): RemoteDesktopModifier[] {
    return toolbarIsMac(this.platform) ? ['meta', 'alt', 'ctrl', 'shift'] : ['ctrl', 'alt', 'shift', 'meta'];
  }

  private modifierState(mod: RemoteDesktopModifier): string {
    if (this.locked.includes(mod)) return this.copy().locked;
    return this.active.includes(mod) ? this.copy().active : '';
  }

  private step(): number { return desktopKeyStep(this.wide - 2 * this.side - HIDE_WIDTH - 2); }

  private ink(mod: RemoteDesktopModifier): string {
    return this.active.includes(mod) ? this.palette.primaryInk : this.palette.ink;
  }

  // The finger gets the space around a key too, so that neighboring keys touch.
  @Builder
  private Modifier(mod: RemoteDesktopModifier) {
    Stack() {
      Column()
        .width(this.step() - KEY_SPACE).height(44).borderRadius(10)
        .backgroundColor(this.active.includes(mod) ? this.palette.primaryBg : this.palette.raised)
        .border({
          width: this.locked.includes(mod) ? 1.5 : 0,
          color: this.locked.includes(mod) ? this.palette.control : Color.Transparent,
        });
      if (toolbarIsMac(this.platform)) {
        YuyuIcon({ icon: 'mac-' + mod, iconSize: 21, tint: this.ink(mod) });
      } else {
        Text(toolbarModifier(this.platform, mod)).fontSize(15).maxFontScale(1.3).maxLines(1)
          .fontWeight(FontWeight.Medium).fontColor(this.ink(mod));
      }
      if (this.locked.includes(mod)) {
        Column().width(14).height(3).borderRadius(2).backgroundColor(this.palette.control).translate({ y: 15 });
      }
    }
    .width(this.step()).height(DESKTOP_KEY_ROW)
    .accessibilityGroup(true).accessibilityText(toolbarModifier(this.platform, mod) + ' ' + this.modifierState(mod))
    .accessibilityDescription(this.copy().modifierHint)
    .onClick((): void => {
      if (!this.canControl) return;
      this.onBeforeKey();
      this.sticky.tap(mod, Date.now());
      this.stickyRevision++;
    });
  }

  @Builder
  private Key(code: string, label: string, name: string) {
    Stack() {
      Text(label).fontSize(label.length > 1 ? 14 : 18).maxLines(1).fontWeight(FontWeight.Medium)
        .maxFontScale(label.length > 1 ? desktopTextScale(this.step() - KEY_SPACE, 14, 2.9) : 1.3)
        .fontColor(this.palette.ink).width(this.step() - KEY_SPACE).height(44).textAlign(TextAlign.Center)
        .borderRadius(10).backgroundColor(this.palette.raised);
    }
    .width(this.step()).height(DESKTOP_KEY_ROW)
    .stateStyles({ normal: { .opacity(1) }, pressed: { .opacity(0.55) } })
    .accessibilityGroup(true).accessibilityText(name)
    .onTouch((event: TouchEvent): void => { if (event.type === TouchType.Down) this.longPressed = false; })
    .onClick((): void => { if (!this.longPressed) this.press(code); })
    .gesture(
      LongPressGesture({ fingers: 1, repeat: false, duration: 400 })
        .onAction((): void => this.hold(code))
        .onActionEnd((): void => this.repeat.stop())
        .onActionCancel((): void => this.repeat.stop())
    );
  }

  @Builder
  private Gap() {
    Divider().vertical(true).height(22).color(this.palette.lineStrong).margin({ left: 4, right: 4 });
  }

  // Keeps nothing: every key and every committed word is sent and dropped.
  @Builder
  private Field(field: number) {
    TextInput({ text: this.typed[field] })
      .id(FIELD + field).width(1).height(1).padding(0).opacity(0).accessibilityLevel('no')
      .enterKeyType(EnterKeyType.Send)
      .onAppear((): void => { if (field === this.typing.field) this.focus(); })
      .onWillInsert((value: InsertValue): boolean => {
        // A mark that ends a word goes in behind it, since the word itself is heard of only afterwards.
        if (this.typing.word.length > 0) return true;
        this.commit(value.insertValue);
        return false;
      })
      // An external keyboard types without asking first, and so does one that told of the word before.
      .onChange((text: string, word?: PreviewText): void => {
        this.read(field, text, word === undefined ? '' : word.value);
      })
      .onSubmit((_key: EnterKeyType, event: SubmitEvent): void => {
        event.keepEditableState();
        this.sendKey('Enter');
      })
      .onWillDelete((value: DeleteValue): boolean => {
        if (value.direction === TextDeleteDirection.BACKWARD) this.erase('delete');
        else this.sendKey('Delete');
        return false;
      })
      .onKeyEvent((event: KeyEvent): boolean => {
        if (this.onPasteKey?.(event)) return true;
        if (harmonyKeyCodeToW3C(event.keyCode) !== 'Backspace') return false;
        if (event.type === KeyType.Down) this.erase('key');
        else if (event.type === KeyType.Up) this.released();
        return true;
      })
      .onPaste((text: string, event: PasteEvent): void => {
        if (!event.preventDefault) return;
        event.preventDefault();
        if (this.canControl) this.send(toolbarText(text));
      })
      .onEditChange((editing: boolean): void => {
        if (field !== this.typing.field) return;
        if (!editing && this.editing) {
          this.typing.leave();
          this.onClose();
        }
        this.editing = editing;
      });
  }

  build() {
    Column() {
      if (this.word.length > 0) {
        Text(this.word).fontSize(17).maxFontScale(1.3).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.START)
          .constraintSize({ maxWidth: this.wide - 2 * this.side - 16 })
          .padding({ left: 14, right: 14, top: 7, bottom: 7 }).borderRadius(12).backgroundColor(this.palette.raised)
          .border({ width: 0.75, color: this.palette.lineStrong }).hitTestBehavior(HitTestMode.None)
          .position({ x: this.side + 8, y: -8 }).markAnchor({ y: '100%' });
      }
      Row() {
        this.Field(0);
        this.Field(1);
        Scroll() {
          Row() {
            ForEach(this.modifiers(), (mod: RemoteDesktopModifier) => {
              this.Modifier(mod);
            }, (mod: RemoteDesktopModifier): string => mod);
            this.Gap();
            this.Key('Escape', 'Esc', 'Esc');
            this.Key('Tab', 'Tab', 'Tab');
            this.Key('Enter', '↵', this.copy().enter);
            this.Key('Backspace', '⌫', this.copy().backspace);
            this.Gap();
            this.Key('ArrowLeft', '←', '←');
            this.Key('ArrowUp', '↑', '↑');
            this.Key('ArrowDown', '↓', '↓');
            this.Key('ArrowRight', '→', '→');
            this.Gap();
            this.Key('Delete', 'Del', 'Delete');
            this.Key('Home', 'Home', 'Home');
            this.Key('End', 'End', 'End');
            this.Key('PageUp', 'PgUp', 'Page Up');
            this.Key('PageDown', 'PgDn', 'Page Down');
          }.height(DESKTOP_KEY_ROW);
        }
        .layoutWeight(1).height(DESKTOP_KEY_ROW).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off);
        Divider().vertical(true).height(DESKTOP_KEY_ROW).color(this.palette.line);
        Column() {
          YuyuIcon({ icon: 'keyboard', iconSize: 22, tint: this.palette.ink });
          YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink });
        }
        .width(HIDE_WIDTH).height(DESKTOP_KEY_ROW).justifyContent(FlexAlign.Center)
        .stateStyles({ normal: { .opacity(1) }, pressed: { .opacity(0.55) } })
        .accessibilityGroup(true).accessibilityText(this.copy().hide)
        .onClick((): void => this.onClose());
      }.width('100%').height(DESKTOP_KEY_ROW).padding({ left: this.side, right: this.side });
    }
    .width('100%').padding({ bottom: this.bottom }).backgroundColor(this.palette.tray)
    .hitTestBehavior(HitTestMode.BLOCK_HIERARCHY);
  }
}
