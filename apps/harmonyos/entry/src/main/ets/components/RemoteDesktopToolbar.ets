import { pasteboard } from '@kit.BasicServicesKit';
import { detectComputerHostOS, harmonyKeyCodeToW3C, RemoteDesktopStickyModifiers } from '@yuyu/kit';
import type { RemoteDesktopInputEvent, RemoteDesktopModifier, RemoteDesktopQuality } from '@yuyu/kit';
import {
  toolbarCommit, toolbarIsMac, toolbarKey, toolbarMacro, toolbarText, toolbarTouchMode,
} from '../state/RemoteDesktopToolbarInput';
import type { ToolbarMacro } from '../state/RemoteDesktopToolbarInput';
import type { ThemePalette } from '../theme/Palette';
import { remoteDesktopToolbarCopy, RemoteDesktopToolbarCopy } from '../yuyu/RemoteDesktopStrings';
import { showAppToast } from './ToastOverlay';
import { YuyuIcon } from './YuyuIcon';

// A builder's value arguments do not follow control, display or input mode changes.
@Component
struct DesktopActionPill {
  @Prop palette: ThemePalette;
  @Prop icon: string;
  @Prop label: string = '';
  @Prop active: boolean = false;

  build() {
    Row({ space: 5 }) {
      YuyuIcon({ icon: this.icon, iconSize: 16, tint: this.active ? this.palette.control : this.palette.ink });
      if (this.label.length > 0) {
        Text(this.label).fontSize(13).fontWeight(FontWeight.Medium).maxLines(1)
          .fontColor(this.active ? this.palette.control : this.palette.ink);
      }
    }
    .height(36).constraintSize({ minWidth: 38 }).justifyContent(FlexAlign.Center)
    .padding({ left: 7, right: 7 }).borderRadius(18)
    .backgroundColor(this.active ? this.palette.primaryBg : this.palette.card)
    .border({ width: 0.75, color: this.active ? this.palette.control : this.palette.line });
  }
}

@Component
export struct RemoteDesktopToolbar {
  @Prop palette: ThemePalette;
  @Prop isDark: boolean;
  @Prop language: string;
  @Prop platform: string;
  @Prop @Watch('resetInput') canControl: boolean;
  @Prop trackpad: boolean;
  @Prop canRotate: boolean;
  @Prop quality: RemoteDesktopQuality;
  @Prop @Watch('resetInput') displayIndex: number;
  @Prop displayCount: number;
  @Prop @Watch('imeChanged') imeOpen: boolean;
  sticky: RemoteDesktopStickyModifiers = new RemoteDesktopStickyModifiers();
  @Link @Watch('refreshModifiers') stickyRevision: number;
  onInput: (event: RemoteDesktopInputEvent) => void = () => {};
  onIme: (open: boolean) => void = () => {};
  onTrackpad: (enabled: boolean) => void = () => {};
  onQuality: (quality: RemoteDesktopQuality) => void = () => {};
  onDisplay: (index: number) => void = () => {};
  onMode: () => void = () => {};
  onRotate: () => void = () => {};
  onRelease: () => void = () => {};

  @State private collapsed: boolean = false;
  @State private shortcuts: boolean = false;
  @State private draft: string = '';
  @State private composing: boolean = false;
  @State private active: RemoteDesktopModifier[] = [];
  @State private locked: RemoteDesktopModifier[] = [];
  private pasteGeneration: number = 0;

  aboutToAppear(): void {
    this.refreshModifiers();
  }

  aboutToDisappear(): void {
    this.pasteGeneration++;
  }

  private copy(): RemoteDesktopToolbarCopy {
    return remoteDesktopToolbarCopy(this.language);
  }

  private resetInput(): void {
    this.pasteGeneration++;
    this.shortcuts = false;
    this.draft = '';
    this.composing = false;
    if (this.imeOpen) this.onIme(false);
  }

  private imeChanged(): void {
    this.composing = false;
    if (this.imeOpen) this.collapsed = false;
  }

  private refreshModifiers(): void {
    this.active = this.sticky.activeModifiers();
    this.locked = this.active.filter((mod: RemoteDesktopModifier): boolean => this.sticky.modeOf(mod) === 'locked');
  }

  private sendKey(code: string): void {
    if (!this.canControl) return;
    this.onInput(toolbarKey(code, this.sticky));
    this.stickyRevision++;
  }

  private submit(): void {
    if (!this.canControl || !this.imeOpen) return;
    const events = toolbarCommit(this.draft, this.composing, this.sticky);
    if (events.length === 0) return;
    this.draft = '';
    for (const event of events) this.onInput(event);
    this.stickyRevision++;
  }

  private pasteText(text: string): void {
    if (!this.canControl) return;
    const events = toolbarText(text);
    if (!events.length) showAppToast(this.copy().noText);
    for (const event of events) this.onInput(event);
  }

  // Only called by the system PasteButton after a successful user gesture.
  private async pasteFromPhone(): Promise<void> {
    if (!this.canControl || !this.shortcuts) return;
    const generation = ++this.pasteGeneration;
    const revision = this.stickyRevision;
    this.shortcuts = false;
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      if (generation !== this.pasteGeneration || revision !== this.stickyRevision || !this.canControl) return;
      this.pasteText(data.hasType(pasteboard.MIMETYPE_TEXT_PLAIN) ? data.getPrimaryText() : '');
    } catch {
      if (generation === this.pasteGeneration) showAppToast(this.copy().pasteFailed);
    }
  }

  private qualityName(quality: RemoteDesktopQuality): string {
    switch (quality) {
      case 'smooth': return this.copy().smooth;
      case 'crisp': return this.copy().crisp;
      case 'native': return this.copy().native;
      default: return this.copy().auto;
    }
  }

  private displays(): number[] {
    const indexes: number[] = [];
    for (let i = 0; i < Math.min(this.displayCount, 16); i++) indexes.push(i);
    return indexes;
  }

  private modifierLabel(mod: RemoteDesktopModifier): string {
    const mac = toolbarIsMac(this.platform);
    switch (mod) {
      case 'meta': return mac ? '⌘' : detectComputerHostOS(this.platform) === 'windows' ? 'Win' : 'Super';
      case 'alt': return mac ? '⌥' : 'Alt';
      case 'ctrl': return mac ? '⌃' : 'Ctrl';
      default: return '⇧';
    }
  }

  @Builder
  private Modifier(mod: RemoteDesktopModifier) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Text(this.modifierLabel(mod))
        .fontSize(14).fontWeight(FontWeight.Medium).textAlign(TextAlign.Center)
        .fontColor(this.locked.includes(mod) ? this.palette.primaryInk : this.active.includes(mod) ?
          this.palette.control : this.palette.ink)
        .height(36).constraintSize({ minWidth: 40 }).padding({ left: 9, right: 9 })
        .backgroundColor(this.active.includes(mod) ? this.palette.primaryBg : this.palette.card)
        .border({ width: this.locked.includes(mod) ? 1.5 : 0.75,
          color: this.active.includes(mod) ? this.palette.control : this.palette.line })
        .borderRadius(9);
      if (this.locked.includes(mod)) {
        Column().width(5).height(5).borderRadius(3).backgroundColor(this.palette.control)
          .margin({ top: 5, right: 5 });
      }
    }
    .accessibilityText(mod + ' ' + (this.locked.includes(mod) ? this.copy().locked :
      this.active.includes(mod) ? this.copy().active : ''))
    .accessibilityDescription(this.copy().modifierHint)
    .onClick((): void => {
      if (!this.canControl) return;
      this.sticky.tap(mod, Date.now());
      this.stickyRevision++;
    });
  }

  @Builder
  private Key(code: string, glyph: string) {
    Text(glyph)
      .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
      .height(36).constraintSize({ minWidth: 38 }).padding({ left: 8, right: 8 })
      .textAlign(TextAlign.Center).backgroundColor(this.palette.card)
      .border({ width: 0.75, color: this.palette.line }).borderRadius(9)
      .accessibilityText(code === 'Backspace' ? this.copy().backspace : code === 'Enter' ? this.copy().enter : code)
      .onClick((): void => this.sendKey(code));
  }

  @Builder
  private Keys() {
    Scroll() {
      Row({ space: 6 }) {
        if (toolbarIsMac(this.platform)) {
          this.Modifier('meta');
          this.Modifier('alt');
          this.Modifier('ctrl');
          this.Modifier('shift');
        } else {
          this.Modifier('ctrl');
          this.Modifier('alt');
          this.Modifier('shift');
          this.Modifier('meta');
        }
        Divider().vertical(true).height(20).color(this.palette.lineStrong);
        this.Key('Escape', 'Esc');
        this.Key('Tab', 'Tab');
        this.Key('Enter', '↵');
        this.Key('Backspace', '⌫');
        Divider().vertical(true).height(20).color(this.palette.lineStrong);
        this.Key('ArrowLeft', '←');
        this.Key('ArrowUp', '↑');
        this.Key('ArrowDown', '↓');
        this.Key('ArrowRight', '→');
        this.Key('Delete', 'Del');
        this.Key('Home', 'Home');
        this.Key('End', 'End');
        this.Key('PageUp', 'PgUp');
        this.Key('PageDown', 'PgDn');
      }
    }
    .width('100%').height(36).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off);
  }

  @Builder
  private Macro(code: ToolbarMacro, label: string, chord: string) {
    Row({ space: 12 }) {
      Text(label).layoutWeight(1).fontSize(14).fontColor(this.palette.ink);
      Text(chord).fontSize(13).fontColor(this.palette.ink2);
    }
    .width('100%').height(40)
    .onClick((): void => {
      this.shortcuts = false;
      if (this.canControl) this.onInput(toolbarMacro(this.platform, code));
    });
  }

  @Builder
  private ShortcutMenu() {
    Scroll() {
      Column() {
        this.Macro('KeyC', this.copy().copy, toolbarIsMac(this.platform) ? '⌘C' : 'Ctrl+C');
        this.Macro('KeyV', this.copy().paste, toolbarIsMac(this.platform) ? '⌘V' : 'Ctrl+V');
        this.Macro('KeyZ', this.copy().undo, toolbarIsMac(this.platform) ? '⌘Z' : 'Ctrl+Z');
        this.Macro('Tab', this.copy().switchApp, toolbarIsMac(this.platform) ? '⌘Tab' : 'Alt+Tab');
        Text(this.copy().release)
          .width('100%').height(40).fontSize(14).fontColor(this.palette.ink)
          .onClick((): void => {
            this.shortcuts = false;
            this.onRelease();
          });
        Divider().color(this.palette.line);
        Row({ space: 8 }) {
          Text(this.copy().pastePhone).fontSize(13).fontColor(this.palette.ink2).layoutWeight(1);
          PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
            .fontSize(14).fontColor(this.palette.primaryInk).backgroundColor(this.palette.primaryBg)
            .padding({ left: 12, right: 12, top: 8, bottom: 8 }).borderRadius(10)
            .onClick((_event: ClickEvent, result: PasteButtonOnClickResult): void => {
              if (result === PasteButtonOnClickResult.SUCCESS) void this.pasteFromPhone();
            });
        }
        .width('100%').padding({ top: 10, bottom: 6 });
      }
      .width('100%').padding({ left: 16, right: 16, top: 4, bottom: 6 });
    }
    .width(264).constraintSize({ maxWidth: '90%', maxHeight: 280 })
    .backgroundColor(this.palette.raised).borderRadius(16).clip(true);
  }

  @Builder
  private QualityOption(quality: RemoteDesktopQuality) {
    MenuItem({ content: this.qualityName(quality) })
      .selected(this.quality === quality).selectIcon(true)
      .onClick((): void => this.onQuality(quality));
  }

  @Builder
  private QualityMenu() {
    Menu() {
      this.QualityOption('smooth');
      this.QualityOption('auto');
      this.QualityOption('crisp');
      this.QualityOption('native');
    }
  }

  @Builder
  private DisplayMenu() {
    Menu() {
      ForEach(this.displays(), (index: number) => {
        MenuItem({ content: this.copy().display + ' ' + (index + 1).toString() })
          .selected(this.displayIndex === index).selectIcon(true)
          .onClick((): void => {
            if (index === this.displayIndex || index >= this.displayCount) return;
            this.onDisplay(index);
          });
      }, (index: number): string => index.toString());
    }
  }

  @Builder
  private Actions() {
    Row({ space: 6 }) {
      Scroll() {
        Row({ space: 6 }) {
          if (this.canControl) {
            Row() {
              DesktopActionPill({
                palette: this.palette, icon: 'keyboard', label: this.copy().keyboard, active: this.imeOpen,
              });
            }
            .onClick((): void => this.onIme(!this.imeOpen));
            Row() {
              DesktopActionPill({
                palette: this.palette, icon: 'key', label: this.copy().shortcuts, active: this.shortcuts,
              });
            }
            .onClick((): void => { this.shortcuts = !this.shortcuts; })
            .bindPopup(this.shortcuts, {
              builder: this.ShortcutMenu, placement: Placement.Top, targetSpace: 8, enableArrow: false,
              mask: false, autoCancel: true, popupColor: Color.Transparent,
              onStateChange: (event): void => { if (!event.isVisible) this.shortcuts = false; },
            });
            Row() {
              DesktopActionPill({
                palette: this.palette, icon: this.trackpad ? 'tablet' : 'hand',
                label: this.trackpad ? this.copy().trackpad : this.copy().direct,
              });
            }
            .onClick((): void => {
              this.onRelease();
              this.onTrackpad(toolbarTouchMode(this.trackpad, this.canControl));
            });
          }
          Row() {
            DesktopActionPill({ palette: this.palette, icon: 'sliders', label: this.qualityName(this.quality) });
          }
          .accessibilityDescription(this.copy().quality).bindMenu(this.QualityMenu);
          if (this.displayCount > 1) {
            Row() {
              DesktopActionPill({
                palette: this.palette, icon: 'computer',
                label: this.copy().display + ' ' + (this.displayIndex + 1).toString() + '/' +
                  this.displayCount.toString(),
              });
            }
            .bindMenu(this.DisplayMenu);
          }
        }
      }
      .layoutWeight(1).height(36).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off);
      Row() {
        DesktopActionPill({
          palette: this.palette, icon: 'lock',
          label: this.canControl ? '' : this.copy().readOnly, active: !this.canControl,
        });
      }
      .accessibilityText(this.canControl ? this.copy().lock : this.copy().readOnly)
      .onClick((): void => {
        this.resetInput();
        this.onMode();
      });
      if (this.canRotate) {
        Row() { DesktopActionPill({ palette: this.palette, icon: 'screen-rotate' }); }
          .accessibilityText(this.copy().rotate)
          .onClick((): void => this.onRotate());
      }
      Row() { DesktopActionPill({ palette: this.palette, icon: 'chevron-down' }); }
        .accessibilityText(this.copy().collapse)
        .onClick((): void => {
          this.shortcuts = false;
          if (this.imeOpen) this.onIme(false);
          this.collapsed = true;
        });
    }
    .width('100%');
  }

  @Builder
  private InputBar() {
    Row({ space: 6 }) {
      TextInput({ text: this.draft, placeholder: this.copy().placeholder })
        .id('remote-desktop-ime').layoutWeight(1).height(40).fontSize(15)
        .fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
        .backgroundColor(this.palette.card).borderRadius(14).caretColor(this.palette.control)
        .enterKeyType(EnterKeyType.Send).enablePreviewText(true)
        .onAppear((): void => { this.getUIContext().getFocusController().requestFocus('remote-desktop-ime'); })
        .onChange((text: string, preview?: PreviewText): void => {
          this.composing = (preview?.value.length ?? 0) > 0;
          this.draft = text;
        })
        .onSubmit((_key: EnterKeyType, event: SubmitEvent): void => {
          event.keepEditableState();
          this.submit();
        })
        .onWillDelete((value: DeleteValue): boolean => {
          if (this.composing || this.draft.length > 0 || value.direction !== TextDeleteDirection.BACKWARD) return true;
          this.sendKey('Backspace');
          return false;
        })
        .onKeyEvent((event: KeyEvent): boolean => {
          if (this.composing || this.draft.length > 0 || harmonyKeyCodeToW3C(event.keyCode) !== 'Backspace') return false;
          if (event.type === KeyType.Down) this.sendKey('Backspace');
          return true;
        })
        .onPaste((text: string, event: PasteEvent): void => {
          if (!event.preventDefault) return;
          event.preventDefault();
          if (this.imeOpen) this.pasteText(text);
        });
      Row() { DesktopActionPill({ palette: this.palette, icon: 'send-up', active: true }); }
        .accessibilityText(this.draft ? this.copy().send : this.copy().enter)
        .enabled(!this.composing).onClick((): void => this.submit());
      Row() { DesktopActionPill({ palette: this.palette, icon: 'close' }); }
        .accessibilityText(this.copy().closeKeyboard).onClick((): void => this.onIme(false));
    }
    .width('100%');
  }

  @Builder
  private Capsule() {
    Row({ space: 6 }) {
      if (this.canControl) {
        ForEach(this.active, (mod: RemoteDesktopModifier) => {
          Text(this.modifierLabel(mod)).fontSize(12).fontColor(this.palette.control);
        }, (mod: RemoteDesktopModifier): string => mod);
      }
      YuyuIcon({ icon: this.canControl ? 'keyboard' : 'lock', iconSize: 17, tint: this.palette.ink });
      Text(this.copy().controls).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
      YuyuIcon({ icon: 'chevron-up', iconSize: 14, tint: this.palette.ink2 });
    }
    .height(42).padding({ left: 14, right: 14 })
    .onClick((): void => { this.collapsed = false; });
  }

  build() {
    Row() {
      Column({ space: 8 }) {
        if (this.collapsed) {
          this.Capsule();
        } else {
          if (this.canControl && this.imeOpen) {
            this.InputBar();
          }
          if (this.canControl) {
            this.Keys();
          }
          this.Actions();
        }
      }
      .width(this.collapsed ? 'auto' : '100%').constraintSize({ maxWidth: 680 })
      .padding(this.collapsed ? 0 : 10).borderRadius(this.collapsed ? 21 : 20)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE, inactiveColor: this.palette.card,
      })
      .backgroundColor('#DE' + this.palette.raised.slice(-6))
      .border({ width: 0.75, color: this.palette.lineStrong })
      .hitTestBehavior(HitTestMode.BLOCK_HIERARCHY)
      .shadow({ radius: 16, color: '#40000000', offsetY: 4 });
    }
    .width('100%').padding({ left: 12, right: 12 })
    .justifyContent(this.collapsed ? FlexAlign.End : FlexAlign.Center)
    .hitTestBehavior(HitTestMode.None);
  }
}
