// A local gallery for the debug demo route. It shares the app's back stack and stays under its lock.

import { IOS_PARITY_UI } from '@yuyu/kit';
import { Drawer, DrawerBar } from '../../components/Drawer';
import { GlassButton, GlassGroup, GlassGroupIcon, TitlePill } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { SoftSwitch } from '../../components/SoftSwitch';
import { backSteps } from '../../state/BackSteps';
import { answerColors } from '../../theme/AnswerColors';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { scaledFont } from '../../theme/Typography';
import { partsWords } from '../YuyuParityText';
import type { PartsWords } from '../YuyuParityText';

type Sample = 'down' | 'end' | 'long' | 'nested' | 'up' | 'drawer';

@Component
export struct YuyuPartsGallery {
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onLeave: () => void = () => {};

  @State private side: 'left' | 'right' = 'left';
  @State private drawerOpen: boolean = false;
  @State private pulledUp: boolean = false;
  @State private menuOpen: boolean = false;
  @State private drawing: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  @State private selected: string = '';
  @State private extra: boolean = false;
  @State private normalOn: boolean = true;
  @State private smallOn: boolean = false;
  private sample: Sample = 'down';
  private step: number = 0;

  aboutToAppear(): void {
    if (IOS_PARITY_UI && this.step === 0) this.step = backSteps.open(this.onLeave, true, true);
  }

  aboutToDisappear(): void {
    backSteps.close(this.step);
    this.step = 0;
  }

  private words(): PartsWords {
    return partsWords(this.language);
  }

  private showDrawer(side: 'left' | 'right'): void {
    this.side = side;
    this.drawerOpen = true;
  }

  private showMenu(sample: Sample): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const host = utils.getRectangleById('parts-stage');
    const button = utils.getRectangleById('parts-' + sample);
    if (!host.size.width || !host.size.height || !button.size.width || !button.size.height) return;
    this.sample = sample;
    this.anchor = {
      id: sample,
      x: ui.px2vp(button.windowOffset.x - host.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - host.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(host.size.width), hostHeight: ui.px2vp(host.size.height),
      prefer: sample === 'up' ? 'up' : 'down', end: sample === 'end', plus: sample === 'up',
    };
    this.menuOpen = true;
  }

  private choice(name: string, icon: string): PopEntry {
    return PopEntry.row(name, icon, (): void => { this.selected = name; });
  }

  private items(): PopEntry[] {
    const w = this.words();
    if (this.sample === 'long') {
      const rows: PopEntry[] = [];
      for (let i = 1; i <= 36; i++) rows.push(this.choice(w.option + ' ' + i, 'list'));
      return rows;
    }
    const choices = [this.choice(w.recent, 'list'), this.choice(w.star, 'star')];
    const more = PopEntry.further(w.choices, 'library', '', choices);
    if (this.sample === 'nested' || this.sample === 'drawer') {
      const rows = [more, PopEntry.row(w.showMore, 'unfold-more', (): void => {
        this.extra = !this.extra;
      }).staying().checked(this.extra)];
      if (this.extra) rows.push(this.choice(w.archive, 'archive-box').dangerous());
      return rows;
    }
    const actions = PopEntry.actions([
      this.choice(w.pictures, 'library'), this.choice(w.camera, 'camera'), this.choice(w.file, 'folder'),
    ]);
    return [actions, PopEntry.line(), PopEntry.head(w.choices), this.choice(w.pin, 'pin'), this.choice(w.copy, 'copy'), more];
  }

  @Builder
  private Header() {
    Row({ space: 12 }) {
      GlassButton({
        icon: 'back', label: this.words().back, palette: this.palette, isDark: this.isDark, onTap: this.onLeave,
      });
      Text(this.words().title)
        .fontSize(scaledFont(TypeSize.navTitle, this.textSizeIndex)).fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink).maxLines(1).layoutWeight(1);
      GlassButton({
        icon: 'more', label: this.words().end, palette: this.palette, isDark: this.isDark,
        onTap: (): void => this.showMenu('end'),
      }).id('parts-end');
    }
    .width('100%').height(BarSize.top);
  }

  @Builder
  private Sides() {
    Row({ space: 12 }) {
      Text(this.words().drawers).fontColor(this.palette.ink2).layoutWeight(1);
      GlassGroup({ palette: this.palette, isDark: this.isDark }) {
        GlassGroupIcon({ icon: 'chevron-left', label: this.words().left, palette: this.palette })
          .onClick((): void => this.showDrawer('left'));
        GlassGroupIcon({ icon: 'chevron-right', label: this.words().right, palette: this.palette })
          .onClick((): void => this.showDrawer('right'));
      }
    }
    .width('100%').height(BarSize.top);
  }

  @Builder
  private MenuSamples() {
    Column({ space: 12 }) {
      TitlePill({ title: this.words().down, menu: true, palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex })
        .id('parts-down')
        .onClick((): void => this.showMenu('down'));
      TitlePill({ title: this.words().long, icon: 'list', menu: true, palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex })
        .id('parts-long')
        .onClick((): void => this.showMenu('long'));
      Row() {
        Text(this.words().nested).fontColor(this.palette.ink).layoutWeight(1);
        Text(this.words().choices).fontColor(this.palette.ink3);
      }
      .id('parts-nested').width('100%').height(BarSize.button)
      .onClick((): void => this.showMenu('nested'));
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(16)
    .backgroundColor(this.palette.card).borderRadius(22);
  }

  @Builder
  private SwitchSample(small: boolean) {
    Row() {
      Text(small ? this.words().compact : this.words().switches)
        .fontColor(this.palette.ink).layoutWeight(1);
      Toggle({ type: ToggleType.Switch, isOn: small ? this.smallOn : this.normalOn })
        .contentModifier(new SoftSwitch(this.palette.switchOn, this.palette.track, small))
        .accessibilityText(small ? this.words().compact : this.words().switches)
        .onChange((value: boolean): void => {
          if (small) this.smallOn = value;
          else this.normalOn = value;
        });
    }
    .height(BarSize.button).width('100%');
  }

  @Builder
  private Answers(dark: boolean) {
    Column({ space: 10 }) {
      Text(dark ? this.words().dark : this.words().light)
        .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(answerColors(dark).riskInk);
      Row({ space: 8 }) {
        Text(this.words().allow)
          .fontColor(answerColors(dark).allowInk).backgroundColor(answerColors(dark).allowFill)
          .border({ width: 0.5, color: answerColors(dark).allowEdge })
          .borderRadius(18).padding(8).textAlign(TextAlign.Center).layoutWeight(1);
        Text(this.words().deny)
          .fontColor(answerColors(dark).denyInk).backgroundColor(answerColors(dark).denyFill)
          .borderRadius(18).padding(8).textAlign(TextAlign.Center).layoutWeight(1);
        Text(this.words().caution)
          .fontColor(answerColors(dark).riskInk).backgroundColor(answerColors(dark).riskFill)
          .borderRadius(18).padding(8).textAlign(TextAlign.Center).layoutWeight(1);
      }.width('100%');
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(16)
    .backgroundColor(answerColors(dark).panel).borderRadius(22);
  }

  @Builder
  private DrawerContent() {
    DrawerBar({
      title: this.side === 'left' ? this.words().left : this.words().right,
      closeLabel: this.words().closeDrawer, palette: this.palette, isDark: this.isDark,
      textSizeIndex: this.textSizeIndex, onClose: (): void => { this.drawerOpen = false; },
    });
    Column({ space: 16 }) {
      Text(this.words().drag).fontColor(this.palette.ink2);
      TitlePill({ title: this.words().nested, icon: 'library', menu: true, palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex })
        .id('parts-drawer')
        .onClick((): void => this.showMenu('drawer'));
    }.padding(16).width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private Samples() {
    Column({ space: 12 }) {
      this.Header();
      Scroll() {
        Column({ space: 12 }) {
          this.Sides();
          Text(this.words().menus).fontColor(this.palette.ink2);
          this.MenuSamples();
          Column() {
            this.SwitchSample(false);
            this.SwitchSample(true);
          }
          .width('100%').padding(16).borderRadius(22).backgroundColor(this.palette.card);
          Text(this.words().colors).fontColor(this.palette.ink2);
          this.Answers(false);
          this.Answers(true);
        }
        .width('100%').alignItems(HorizontalAlign.Start);
      }
      .width('100%').layoutWeight(1).scrollBar(BarState.Auto);
      Row({ space: 12 }) {
        GlassButton({
          icon: 'plus', label: this.words().up, palette: this.palette, isDark: this.isDark,
          tint: this.drawing && this.anchor.plus ? '#00000000' : this.palette.ink,
          onTap: (): void => this.showMenu('up'),
        }).id('parts-up');
        Text(this.selected || this.words().up)
          .fontColor(this.palette.ink2).maxLines(1).layoutWeight(1);
      }.width('100%').height(BarSize.top);
    }
    .padding({ left: BarSize.edge, right: BarSize.edge })
    .width('100%').height('100%')
    .accessibilityLevel(this.drawerOpen || this.menuOpen ? 'no-hide-descendants' : 'auto');
  }

  build() {
    if (IOS_PARITY_UI) {
      Column() {
        Stack({ alignContent: Alignment.TopStart }) {
          this.Samples();
          Drawer({
            open: this.drawerOpen, side: this.side, palette: this.palette, isDark: this.isDark,
            closeLabel: this.words().closeDrawer, reduceMotion: this.reduceMotion, pulledUp: $pulledUp,
            onPutAway: (): void => { this.drawerOpen = false; },
            content: (): void => { this.DrawerContent(); },
          }).accessibilityLevel(this.menuOpen ? 'no-hide-descendants' : 'auto');
          PopMenu({
            anchor: this.anchor, entries: (): PopEntry[] => this.items(), palette: this.palette, isDark: this.isDark,
            textSizeIndex: this.textSizeIndex, closeLabel: this.words().closeMenu, reduceMotion: this.reduceMotion,
            open: this.menuOpen, onClose: (): void => { this.menuOpen = false; },
            onMountChange: (drawing: boolean): void => { this.drawing = drawing; },
          });
        }
        .id('parts-stage').width('100%').layoutWeight(1)
        .onSizeChange((): void => { if (this.menuOpen) this.showMenu(this.sample); });
      }
      .width('100%').height('100%')
      .padding({ top: this.topInset, bottom: this.bottomInset }).backgroundColor(this.palette.desk);
    }
  }
}
