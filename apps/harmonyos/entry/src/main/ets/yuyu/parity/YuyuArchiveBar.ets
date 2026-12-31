import { BackStep } from '../../components/BackStep';
import { GlassButton } from '../../components/GlassParts';
import { YuyuIcon } from '../../components/YuyuIcon';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import { projectStrings } from '../../theme/ProjectStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';

@Component
export struct YuyuArchiveBar {
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop textSizeIndex: number = 2;
  @Prop selecting: boolean = false;
  @Prop selected: number = 0;
  @Prop visible: number = 0;
  @Prop scope: string = '';
  @Prop hostName: string = '';
  @Prop filtered: boolean = false;
  onBack: () => void = () => {};
  onSelect: (selecting: boolean) => void = () => {};
  onToggleAll: (select: boolean) => void = () => {};

  private title(): string {
    const ps = projectStrings(this.strings.language);
    if (!this.selecting) return ps.archivedSessions;
    return this.selected ? ps.nSelected.replace('{n}', String(this.selected)) : ps.selectSessions;
  }

  private subtitle(): string {
    let detail = this.scope;
    if (!this.selecting) {
      detail = String(this.visible);
      if (this.filtered) {
        if (this.strings.language === 'zh-CN') detail = '匹配 ' + detail + ' 项';
        else detail += this.visible === 1 ? ' match' : ' matches';
      }
    }
    return detail ? this.hostName + ' · ' + detail : this.hostName;
  }

  private action(): string {
    const ps = projectStrings(this.strings.language);
    if (!this.selecting) return ps.selectAction;
    return this.selected === this.visible ? ps.noneSelect : ps.all;
  }

  build() {
    Row({ space: BarSize.gap }) {
      GlassButton({ icon: this.selecting ? 'close' : 'back', palette: this.palette, buttonSize: BarSize.button,
        label: this.selecting ? projectStrings(this.strings.language).cancel : this.strings.back,
        isDark: this.isDark, onTap: () => { if (this.selecting) this.onSelect(false); else this.onBack(); } });
      Column({ space: 2 }) {
        if (this.selecting) {
          BackStep({ over: false, covers: false, onBack: () => this.onSelect(false) });
        }
        Text(this.title()).maxFontSize(scaledFont(TypeSize.navTitle, this.textSizeIndex)).minFontSize(Math.min(13, scaledFont(TypeSize.navTitle, this.textSizeIndex)))
          .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (this.subtitle()) {
          Text(this.subtitle()).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(this.palette.ink2)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1).accessibilityGroup(true)
      .accessibilityText([this.title(), this.subtitle()].join(' ').trim());
      if (this.visible > 0) {
        Text(this.action()).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.control)
          .padding({ left: 12, right: 12, top: 6, bottom: 6 }).wordBreak(WordBreak.BREAK_WORD)
          .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button, maxWidth: '44%' })
          .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => {
            if (this.selecting) this.onToggleAll(this.selected !== this.visible);
            else this.onSelect(true);
          });
      }
    }
    .width('100%').padding({ left: BarSize.edge, right: BarSize.edge, top: this.topInset + BarSize.gap, bottom: BarSize.gap });
  }
}

@Component
export struct YuyuStorageArchive {
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onOpen: () => void = () => {};

  build() {
    Row({ space: 12 }) {
      YuyuIcon({ icon: 'archive', iconSize: 18, tint: this.palette.ink2 })
        .accessibilityLevel('no-hide-descendants');
      Text(projectStrings(this.strings.language).archivedSessions).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
        .fontColor(this.palette.ink).wordBreak(WordBreak.BREAK_WORD).layoutWeight(1);
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 })
        .accessibilityLevel('no-hide-descendants');
    }
    .width('100%').constraintSize({ minHeight: BarSize.button }).padding(14).borderRadius(14).backgroundColor(this.palette.card)
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.onOpen);
  }
}
