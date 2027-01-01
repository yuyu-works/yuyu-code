import { pasteboard } from '@kit.BasicServicesKit';
import { desktopPaste } from '../state/DesktopPasteboard';
import { panelShortcuts, shortcutCanSend } from '@yuyu/kit';
import type {
  RdNode, RemoteDesktopInputEvent, RemoteDesktopQuality, RemoteDesktopShortcut, ShortcutOS,
} from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import {
  DESKTOP_PANEL_SIDE, DESKTOP_TILE_GAP, desktopTileWidth,
} from '../state/RemoteDesktopLayout';
import type { DesktopPaste, DesktopPasteReader } from '../state/RemoteDesktopViewer';
import type { ThemePalette } from '../theme/Palette';
import {
  desktopShortcutA11y, desktopShortcutName, desktopShortcutStrings,
} from '../yuyu/DesktopShortcutStrings';
import { desktopControlsStrings, desktopStrings } from '../yuyu/RemoteDesktopStrings';
import type { DesktopControlsStrings } from '../yuyu/RemoteDesktopStrings';
import { DesktopShortcutFace } from './DesktopShortcutFace';
import { showAppToast } from './ToastOverlay';
import { YuyuIcon } from './YuyuIcon';

export interface DesktopNodeRow {
  node: RdNode;
  name: string;
  detail: string;
  selected: boolean;
}

export interface DesktopFact {
  label: string;
  value: string;
}

const QUALITIES: RemoteDesktopQuality[] = ['smooth', 'auto', 'crisp', 'native'];
const PULL_TO_CLOSE: number = 56;
const SHORTCUT_GAP: number = 8;

@Component
struct DesktopTile {
  @Prop palette: ThemePalette;
  @Prop wide: number;
  @Prop icon: string;
  @Prop label: string;
  @Prop active: boolean = false;
  @Prop works: boolean = true;
  @Prop hint: string = '';
  @Prop leaves: boolean = false;
  onTap: () => void = () => {};

  private ink(): string {
    if (this.leaves) return this.palette.danger;
    return this.active ? this.palette.primaryInk : this.palette.ink;
  }

  private ground(): string {
    if (this.leaves) return this.palette.dangerTint;
    return this.active ? this.palette.primaryBg : this.palette.raised;
  }

  build() {
    Column({ space: 7 }) {
      if (this.icon === 'mic') {
        SymbolGlyph($r('sys.symbol.mic')).fontSize(26).fontColor([this.ink()]);
      } else {
        YuyuIcon({ icon: this.icon, iconSize: 26, tint: this.ink() });
      }
      Text(this.label).fontSize(12).maxFontScale(1.3).maxLines(2).textAlign(TextAlign.Center).fontColor(this.ink());
    }
    .width(this.wide).height(80).padding({ left: 3, right: 3 }).justifyContent(FlexAlign.Center)
    .borderRadius(16).backgroundColor(this.ground())
    .enabled(this.works)
    .stateStyles({ normal: { .opacity(1) }, pressed: { .opacity(0.6) }, disabled: { .opacity(0.4) } })
    .accessibilityGroup(true).accessibilityText(this.label).accessibilitySelected(this.active)
    .accessibilityDescription(this.hint)
    .onClick((): void => this.onTap());
  }
}

@Component
struct DesktopSegments {
  @Prop palette: ThemePalette;
  @Prop icons: string[] = [];
  @Prop labels: string[];
  @Prop chosen: number;
  onChoose: (index: number) => void = () => {};

  private ink(index: number): string {
    return this.chosen === index ? this.palette.primaryInk : this.palette.ink;
  }

  build() {
    Row() {
      ForEach(this.labels, (label: string, index: number) => {
        // The finger gets the whole height. Only the mark keeps a margin.
        Column() {
          Row({ space: 6 }) {
            if (index < this.icons.length) {
              YuyuIcon({ icon: this.icons[index], iconSize: 19, tint: this.ink(index) });
            }
            Text(label).fontSize(14).maxFontScale(1.3).maxLines(1).fontWeight(FontWeight.Medium)
              .fontColor(this.ink(index));
          }
          .width('100%').height('100%').justifyContent(FlexAlign.Center).borderRadius(10)
          .backgroundColor(this.chosen === index ? this.palette.primaryBg : Color.Transparent);
        }
        .layoutWeight(1).height('100%').padding(3)
        .accessibilityGroup(true).accessibilityText(label).accessibilitySelected(this.chosen === index)
        .onClick((): void => { if (this.chosen !== index) this.onChoose(index); });
      }, (label: string, index: number): string => index.toString() + label);
    }.width('100%').height(48).borderRadius(13).backgroundColor(this.palette.raised);
  }
}

@Component
export struct RemoteDesktopPanel {
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop shortcutOS: ShortcutOS = 'windows';
  @Prop shortcuts: RemoteDesktopShortcut[] = [];
  @Prop canManageShortcuts: boolean = false;
  @Prop supportsLiteral: boolean = false;
  @Prop aside: boolean;
  @Prop room: number;
  @Prop bottom: number;
  @Prop motion: number;
  @Prop computer: string;
  @Prop connection: string;
  @Prop facts: DesktopFact[];
  @Prop live: boolean;
  // Who else controls the computer.
  @Prop holder: string;
  @Prop control: boolean;
  @Prop privacyVisible: boolean = false;
  @Prop privacySelected: boolean = false;
  @Prop privacyEnabled: boolean = false;
  @Prop removalRestricted: boolean = false;
  onPrivacy: () => void = () => {};
  @Prop pointer: boolean;
  @Prop pointerSpeed: number;
  @Prop buttons: boolean;
  @Prop showsLatency: boolean;
  @Prop poor: boolean;
  @Prop quality: RemoteDesktopQuality | undefined;
  @Prop zoomed: boolean;
  @Prop canRotate: boolean;
  @Prop canSwitch: boolean;
  @Prop canSpeak: boolean = false;
  onVoice: () => void = () => {};
  @Prop canListen: boolean = false;
  @Prop listening: boolean = false;
  onSound: () => void = () => {};
  @Prop canMuteThere: boolean = false;
  @Prop mutedThere: boolean = false;
  onMuteThere: () => void = () => {};
  @Prop nodes: DesktopNodeRow[] = [];
  @Prop automatic: boolean = false;
  onNode: (node?: RdNode) => void = () => {};
  onPaste: (read: DesktopPasteReader) => void = () => {};
  @Prop canPasteImage: boolean = false;
  onInput: (event: RemoteDesktopInputEvent) => void = () => {};
  onShortcut: (item: RemoteDesktopShortcut) => void = () => {};
  onManageShortcuts: () => void = () => {};
  onLeave: () => void = () => {};
  onRotate: () => void = () => {};
  // Also asks for control, and takes it from someone else.
  onControl: () => void = () => {};
  onSwitch: () => void = () => {};
  onFit: () => void = () => {};
  onPointer: (pointer: boolean) => void = () => {};
  onPointerSpeed: (speed: number) => void = () => {};
  onButtons: (shown: boolean) => void = () => {};
  onLatency: (shown: boolean) => void = () => {};
  onQuality: (quality: RemoteDesktopQuality) => void = () => {};
  onRelease: () => void = () => {};
  onClose: () => void = () => {};
  @StorageProp(SYSTEM_FONT_SCALE_KEY) textScale: number = 1;
  @State private details: boolean = false;
  @State private showNodes: boolean = false;
  @State private pull: number = 0;
  private pulling: boolean = false;
  // A finger holds the slider, which goes the same way as the panel does.
  private sliding: boolean = false;
  private open: boolean = true;
  private page: Scroller = new Scroller();
  private tiles: Scroller = new Scroller();
  private shortcutScroller: Scroller = new Scroller();

  aboutToDisappear(): void {
    this.open = false;
  }

  private copy(): DesktopControlsStrings { return desktopControlsStrings(this.language); }

  private qualities(): string[] {
    const copy = this.copy();
    return [copy.smooth, copy.auto, copy.crisp, copy.native];
  }

  private shortcutRowItems(): RemoteDesktopShortcut[] {
    return panelShortcuts(this.shortcuts, this.shortcutOS);
  }

  private tileWidth(): number {
    let count = 1;
    if (this.canRotate) count++;
    if (this.live) count++;
    if (this.canSwitch) count++;
    if (this.privacyVisible) count++;
    if (this.live && this.control && this.canSpeak) count++;
    if (this.live && this.canListen) count++;
    if (this.live && this.canMuteThere) count++;
    if (this.live && this.nodes.length > 0) count++;
    if (this.zoomed) count++;
    return desktopTileWidth(this.room, count, this.textScale);
  }

  // Only called by the system PasteButton, after a tap on it.
  private async readPaste(active: () => boolean): Promise<DesktopPaste | undefined> {
    try {
      if (this.canPasteImage) {
        return await desktopPaste((): boolean => active() && this.open && this.control, false);
      }
      const data = await pasteboard.getSystemPasteboard().getData();
      if (!active() || !this.open || !this.control || !this.live) return undefined;
      const text = data.hasType(pasteboard.MIMETYPE_TEXT_PLAIN) ? data.getPrimaryText() : '';
      if (!text) {
        showAppToast(this.copy().noText);
        return undefined;
      }
      return { text, shareable: data.getProperty().shareOption === pasteboard.ShareOption.CROSSDEVICE };
    } catch {
      if (active() && this.open) showAppToast(this.canPasteImage ? this.copy().pasteUnavailable : this.copy().pasteFailed);
      return undefined;
    }
  }

  private pasteResult(result: PasteButtonOnClickResult): void {
    if (!this.open || !this.live || !this.control) return;
    if (result === PasteButtonOnClickResult.SUCCESS) {
      this.onPaste((active: () => boolean): Promise<DesktopPaste | undefined> => this.readPaste(active));
    } else if (this.canPasteImage) showAppToast(this.copy().pasteDenied);
  }

  private horizontalOffset(scroller: Scroller): number {
    try {
      return scroller.currentOffset()?.xOffset ?? 0;
    } catch {
      return 0;
    }
  }

  // Pulls the panel back to where it came from, once what is in it cannot scroll that way.
  private letGo(speed: number): void {
    if (!this.pulling) return;
    this.pulling = false;
    if (this.pull > PULL_TO_CLOSE || (this.pull > 0 && speed > 600)) {
      this.onClose();
      return;
    }
    this.getUIContext().animateTo({ duration: this.motion, curve: Curve.EaseOut }, (): void => { this.pull = 0; });
  }

  @Builder
  private Heading(label: string) {
    Text(label).fontSize(12).maxFontScale(1.3).fontColor(this.palette.ink3).width('100%')
      .padding({ left: 4, top: 18, bottom: 8 });
  }

  @Builder
  private Status() {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Text(this.holder || this.computer).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
          .maxFontScale(1.3).maxLines(this.holder ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.connection)
          .fontSize(11.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.live && !this.poor ? this.palette.success : this.palette.warning)
          .padding({ left: 7, right: 7, top: 1.5, bottom: 1.5 })
          .backgroundColor(this.live && !this.poor ? this.palette.successTint : this.palette.warningTint)
          .borderRadius(999)
          .maxFontScale(1.3).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      if (this.facts.length > 0) {
        YuyuIcon({ icon: this.details ? 'chevron-up' : 'chevron-down', iconSize: 18, tint: this.palette.ink2 });
      }
    }
    .layoutWeight(1).constraintSize({ minHeight: 48 })
    .accessibilityGroup(true).accessibilityDescription(desktopStrings(this.language).stats)
    .onClick((): void => { this.details = !this.details; });
  }

  @Builder
  private Facts() {
    Column({ space: 8 }) {
      ForEach(this.facts, (fact: DesktopFact) => {
        Row() {
          Text(fact.label).fontSize(13).maxFontScale(1.3).fontColor(this.palette.ink2);
          Blank();
          Text(fact.value).fontSize(13).maxFontScale(1.3).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
        }.width('100%').accessibilityGroup(true);
      }, (fact: DesktopFact): string => fact.label + fact.value);
    }.width('100%').padding(14).margin({ top: 4, bottom: 4 }).borderRadius(13).backgroundColor(this.palette.raised);
  }

  @Builder
  private Tiles() {
    Scroll(this.tiles) {
      Row({ space: DESKTOP_TILE_GAP }) {
        DesktopTile({
          palette: this.palette, wide: this.tileWidth(), icon: 'logout', label: this.copy().disconnect, leaves: true,
          onTap: (): void => this.onLeave(),
        });
        if (this.canRotate) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'screen-rotate', label: this.copy().rotate,
            onTap: (): void => this.onRotate(),
          });
        }
        if (this.live) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'eye', label: this.copy().viewOnly,
            active: !this.control, onTap: (): void => this.onControl(),
          });
        }
        if (this.privacyVisible) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'privacy-screen', label: this.copy().privacyScreen,
            hint: this.removalRestricted ? this.copy().privacyScreenRestricted : '',
            active: this.privacySelected, works: this.privacyEnabled, onTap: (): void => this.onPrivacy(),
          });
        }
        if (this.live && this.control && this.canSpeak) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'mic', label: this.copy().voice,
            onTap: (): void => this.onVoice(),
          });
        }
        if (this.live && this.canListen) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'volume', label: this.copy().sound,
            active: this.listening, onTap: (): void => this.onSound(),
          });
        }
        if (this.live && this.canMuteThere) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'volume-off', label: this.copy().muteRemote,
            active: this.mutedThere, onTap: (): void => this.onMuteThere(),
          });
        }
        if (this.canSwitch) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'switch-display', label: this.copy().display,
            onTap: (): void => this.onSwitch(),
          });
        }
        if (this.live && this.nodes.length > 0) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'relay', label: desktopStrings(this.language).switchNode,
            active: this.showNodes, onTap: (): void => { this.showNodes = !this.showNodes; },
          });
        }
        if (this.zoomed) {
          DesktopTile({
            palette: this.palette, wide: this.tileWidth(), icon: 'fit-screen', label: this.copy().fit,
            onTap: (): void => this.onFit(),
          });
        }
      }.padding({ left: DESKTOP_PANEL_SIDE, right: DESKTOP_PANEL_SIDE });
    }
    .width('100%').align(Alignment.Start).margin({ top: 8 })
    .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off);
  }

  @Builder
  private Nodes() {
    Column() {
      Row({ space: 10 }) {
        Text(desktopStrings(this.language).automatic).layoutWeight(1).fontSize(15).fontColor(this.palette.ink);
        if (this.automatic) {
          YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.control });
        }
      }.width('100%').constraintSize({ minHeight: 48 }).padding({ left: 14, right: 14 })
        .accessibilityGroup(true).accessibilitySelected(this.automatic)
        .onClick((): void => this.onNode());
      ForEach(this.nodes, (row: DesktopNodeRow) => {
        Divider().color(this.palette.line);
        Row({ space: 10 }) {
          Column({ space: 3 }) {
            Text(row.name).fontSize(15).fontColor(this.palette.ink).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(row.detail).fontSize(13).fontColor(this.palette.ink2);
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
          if (row.selected) {
            YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.control });
          }
        }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 14, right: 14, top: 6, bottom: 6 })
          .accessibilityGroup(true).accessibilitySelected(row.selected)
          .onClick((): void => this.onNode(row.node));
      }, (row: DesktopNodeRow): string => JSON.stringify(row));
    }.width('100%').margin({ top: 8 }).borderRadius(13).backgroundColor(this.palette.raised);
  }

  @Builder
  private ShortcutsSection() {
    Column() {
      Row() {
        Text(this.copy().shortcuts).fontSize(12.5).maxFontScale(1.3).fontColor(this.palette.ink3)
          .layoutWeight(1).padding({ left: 2 });
        if (this.canManageShortcuts) {
          Text(desktopShortcutStrings(this.language).manage)
            .fontSize(13.5).maxFontScale(1.3).fontWeight(FontWeight.Medium).fontColor(this.palette.control)
            .constraintSize({ minHeight: 44, minWidth: 44 }).padding({ left: 8, right: 2 })
            .textAlign(TextAlign.End)
            .onClick((): void => this.onManageShortcuts());
        }
      }.width('100%').padding({ left: DESKTOP_PANEL_SIDE, right: DESKTOP_PANEL_SIDE, top: 6, bottom: 2 });
      Scroll(this.shortcutScroller) {
        Row({ space: SHORTCUT_GAP }) {
          ForEach(this.shortcutRowItems(), (item: RemoteDesktopShortcut) => {
            if (item.id === 'paste' && this.canPasteImage) {
              PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
                .constraintSize({ minWidth: 81, minHeight: 48 }).height(48).padding({ left: 13, right: 13 })
                .fontSize(13.5).maxFontScale(1.3).fontColor(this.palette.ink)
                .borderRadius(12).backgroundColor(this.palette.raised)
                .onClick((_event: ClickEvent, result: PasteButtonOnClickResult): void => {
                  this.pasteResult(result);
                });
            } else if (item.key !== undefined && !item.name) {
              Stack() {
                DesktopShortcutFace({
                  language: this.language,
                  os: this.shortcutOS,
                  item: item,
                  iconSize: 16,
                  gap: 3,
                  fontSize: 13.5,
                  maxFontScale: 1.4,
                  fontWeight: FontWeight.Medium,
                  tint: this.palette.ink,
                });
              }
              .constraintSize({ minWidth: 81, minHeight: 48 }).height(48).padding({ left: 13, right: 13 })
              .borderRadius(12).backgroundColor(this.palette.raised)
              .enabled(shortcutCanSend(item, this.shortcutOS, this.supportsLiteral))
              .opacity(shortcutCanSend(item, this.shortcutOS, this.supportsLiteral) ? 1 : 0.4)
              .stateStyles({ normal: { .opacity(1) }, pressed: { .opacity(0.6) }, disabled: { .opacity(0.4) } })
              .accessibilityGroup(true).accessibilityText(desktopShortcutA11y(this.language, this.shortcutOS, item))
              .onClick((): void => {
                if (shortcutCanSend(item, this.shortcutOS, this.supportsLiteral)) this.onShortcut(item);
              });
            } else {
              Text(desktopShortcutName(this.language, this.shortcutOS, item))
                .constraintSize({ minWidth: 81, minHeight: 48 }).height(48).padding({ left: 13, right: 13 })
                .fontSize(13.5).maxFontScale(1.4).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
                .textAlign(TextAlign.Center).borderRadius(12).backgroundColor(this.palette.raised)
                .enabled(shortcutCanSend(item, this.shortcutOS, this.supportsLiteral))
                .opacity(shortcutCanSend(item, this.shortcutOS, this.supportsLiteral) ? 1 : 0.4)
                .stateStyles({ normal: { .opacity(1) }, pressed: { .opacity(0.6) }, disabled: { .opacity(0.4) } })
                .accessibilityText(desktopShortcutA11y(this.language, this.shortcutOS, item))
                .onClick((): void => {
                  if (shortcutCanSend(item, this.shortcutOS, this.supportsLiteral)) this.onShortcut(item);
                });
            }
          }, (item: RemoteDesktopShortcut): string =>
            this.language + this.shortcutOS + this.canPasteImage + this.supportsLiteral + JSON.stringify(item));
        }.padding({ left: DESKTOP_PANEL_SIDE, right: DESKTOP_PANEL_SIDE });
      }
      .width('100%').align(Alignment.Start)
      .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off);
    }.width('100%').margin({ top: 6 });
  }

  @Builder
  private Actions() {
    Column() {
      Row({ space: 10 }) {
        Text(this.canPasteImage ? this.copy().pastePhoneContent : this.copy().pastePhone)
          .layoutWeight(1).fontSize(14).maxFontScale(1.3).fontColor(this.palette.ink);
        PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
          .fontSize(14).maxFontScale(1.3).fontColor(this.palette.primaryInk).backgroundColor(this.palette.primaryBg)
          .constraintSize({ minHeight: 48 }).padding({ left: 16, right: 16 }).borderRadius(13)
          .onClick((_event: ClickEvent, result: PasteButtonOnClickResult): void => {
            this.pasteResult(result);
          });
      }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 14, right: 2 });
      Divider().color(this.palette.line);
      Text(this.copy().release).width('100%').constraintSize({ minHeight: 52 }).padding({ left: 14, right: 14 })
        .fontSize(14).maxFontScale(1.3).fontColor(this.palette.ink)
        .stateStyles({ normal: { .opacity(1) }, pressed: { .opacity(0.6) } })
        .onClick((): void => {
          this.onRelease();
          showAppToast(this.copy().released);
        });
    }.width('100%').margin({ top: 12 }).borderRadius(13).backgroundColor(this.palette.raised);
  }

  @Builder
  private ModeOptions() {
    Row({ space: 10 }) {
      Text(this.copy().pointerSpeed).fontSize(14).maxFontScale(1.3).fontColor(this.palette.ink)
        .accessibilityLevel('no');
      Slider({ value: this.pointerSpeed, min: 0.5, max: 2, step: 0.25 })
        // A finger that comes down here to scroll the panel must not set the speed.
        .layoutWeight(1).height(48).sliderInteractionMode(SliderInteraction.SLIDE_AND_CLICK_UP)
        .selectedColor(this.palette.switchOn).trackColor(this.palette.lineStrong).blockColor(Color.White)
        .accessibilityText(this.copy().pointerSpeed + ' ' + this.pointerSpeed + '×')
        .onTouch((event: TouchEvent): void => {
          this.sliding = event.type === TouchType.Down || event.type === TouchType.Move;
        })
        .onChange((speed: number): void => this.onPointerSpeed(Math.round(speed * 4) / 4));
      Text(this.pointerSpeed + '×').fontSize(13).maxFontScale(1.3).fontColor(this.palette.ink2)
        .constraintSize({ minWidth: 36 * Math.min(1.3, this.textScale) }).textAlign(TextAlign.End)
        .accessibilityLevel('no');
    }
    .width('100%').height(52).margin({ top: 10 }).padding({ left: 14, right: 14 })
    .borderRadius(13).backgroundColor(this.palette.raised)
    .enabled(this.pointer).opacity(this.pointer ? 1 : 0.45);
    Row() {
      Text(this.copy().buttons).layoutWeight(1).fontSize(14).maxFontScale(1.3).fontColor(this.palette.ink);
      Toggle({ type: ToggleType.Switch, isOn: this.buttons })
        .selectedColor(this.palette.switchOn).hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
    }
    .width('100%').height(52).margin({ top: 8 }).padding({ left: 14, right: 10 })
    .borderRadius(13).backgroundColor(this.palette.raised)
    .accessibilityGroup(true).accessibilityText(this.copy().buttons).accessibilityChecked(this.buttons)
    .onClick((): void => this.onButtons(!this.buttons));
    Row() {
      Text(this.copy().showLatency).layoutWeight(1).fontSize(14).maxFontScale(1.3).fontColor(this.palette.ink);
      Toggle({ type: ToggleType.Switch, isOn: this.showsLatency })
        .selectedColor(this.palette.switchOn).hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
    }
    .width('100%').height(52).margin({ top: 8 }).padding({ left: 14, right: 10 })
    .borderRadius(13).backgroundColor(this.palette.raised)
    .accessibilityGroup(true).accessibilityText(this.copy().showLatency).accessibilityChecked(this.showsLatency)
    .onClick((): void => this.onLatency(!this.showsLatency));
  }

  build() {
    Column() {
      if (!this.aside) {
        Column().width(36).height(4).borderRadius(2).backgroundColor(this.palette.lineStrong)
          .margin({ top: 8, bottom: 2 });
      }
      Scroll(this.page) {
        Column() {
          Column() {
            Row({ space: 10 }) {
              this.Status();
              if (this.holder) {
                Text(desktopStrings(this.language).takeOver).height(48).padding({ left: 16, right: 16 })
                  .fontSize(14).maxFontScale(1.3).maxLines(1).fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk).borderRadius(13).backgroundColor(this.palette.primaryBg)
                  .onClick((): void => this.onControl());
              }
            }.width('100%');
            if (this.details && this.facts.length > 0) {
              this.Facts();
            }
          }.width('100%').padding({ left: DESKTOP_PANEL_SIDE, right: DESKTOP_PANEL_SIDE });
          this.Tiles();
          Column() {
            if (this.removalRestricted) {
              Text(this.copy().privacyScreenRestricted).fontSize(13).maxFontScale(1.3).fontColor(this.palette.ink2)
                .width('100%').margin({ top: 8 });
            }
            if (this.live && this.showNodes && this.nodes.length > 0) {
              this.Nodes();
            }
            Column() {
              DesktopSegments({
                palette: this.palette, icons: ['touch', 'pointer'], labels: [this.copy().touch, this.copy().pointer],
                chosen: this.pointer ? 1 : 0, onChoose: (index: number): void => this.onPointer(index === 1),
              });
            }.width('100%').margin({ top: 14 });
          }.width('100%').padding({ left: DESKTOP_PANEL_SIDE, right: DESKTOP_PANEL_SIDE });
          if (this.control) {
            this.ShortcutsSection();
          }
          Column() {
            this.ModeOptions();
            if (this.control) {
              this.Actions();
            }
            if (this.live) {
              this.Heading(this.copy().quality);
              DesktopSegments({
                palette: this.palette, labels: this.qualities(), chosen: this.quality === undefined ? -1 : QUALITIES.indexOf(this.quality),
                onChoose: (index: number): void => this.onQuality(QUALITIES[index]),
              });
            }
          }.width('100%').padding({ left: DESKTOP_PANEL_SIDE, right: DESKTOP_PANEL_SIDE });
        }.width('100%').padding({ top: this.aside ? 12 : 4, bottom: this.bottom + 16 });
      }
      .width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off).edgeEffect(EdgeEffect.None);
    }
    .width('100%').height('100%').backgroundColor(this.palette.card)
    .borderRadius(this.aside ? { topLeft: 20, bottomLeft: 20 } : { topLeft: 20, topRight: 20 }).clip(true)
    .translate(this.aside ? { x: this.pull } : { y: this.pull })
    .hitTestBehavior(HitTestMode.BLOCK_HIERARCHY)
    .parallelGesture(
      PanGesture({ fingers: 1, direction: this.aside ? PanDirection.Right : PanDirection.Down, distance: 8 })
        .onActionStart((): void => {
          const atStart = this.aside
            ? this.horizontalOffset(this.tiles) <= 0 && (!this.control || this.horizontalOffset(this.shortcutScroller) <= 0)
            : this.page.currentOffset().yOffset <= 0;
          this.pulling = !this.sliding && atStart;
        })
        .onActionUpdate((event: GestureEvent): void => {
          if (this.pulling) this.pull = Math.max(0, this.aside ? event.offsetX : event.offsetY);
        })
        .onActionEnd((event: GestureEvent): void => this.letGo(this.aside ? event.velocityX : event.velocityY))
        .onActionCancel((): void => this.letGo(0))
    );
  }
}
