// Bottom action bar replacing ComposerBar when viewing an archived session read-only,
// ported 1:1 from Kettu for iOS ArchivedBar.swift.

import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct ArchivedBar {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop online: boolean = true;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  onRestore: () => void = () => {};
  onDelete: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'archive', iconSize: 16, tint: this.palette.ink3 });
      Text(projectStrings(this.lang).archivedReadOnlyBar)
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);

      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({
          icon: 'trash',
          iconSize: 16,
          tint: this.online && !this.busy ? this.palette.dangerStrong : this.palette.faint,
        });
      }
      .width(36)
      .height(36)
      .borderRadius(12)
      .backgroundColor(this.palette.dangerTint)
      .enabled(this.online && !this.busy)
      .opacity(this.online && !this.busy ? 1 : 0.45)
      .onClick((): void => this.onDelete());

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.busy) {
            TurnDots({
              phase: 'chase',
              color: '#FFFFFF',
              dotGridSize: 11,
              reduceMotion: this.reduceMotion,
            });
          }
          Text(projectStrings(this.lang).restore)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF');
        }
      }
      .height(36)
      .padding({ left: 14, right: 14 })
      .borderRadius(12)
      .backgroundColor(this.palette.control)
      .enabled(this.online && !this.busy)
      .opacity(this.online && !this.busy ? 1 : 0.45)
      .onClick((): void => this.onRestore());
    }
    .width('100%')
    .padding({ left: 14, right: 12, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .borderRadius(20)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#16000000', offsetY: 4 })
    .margin({ left: 12, right: 12, bottom: 12 + this.bottomInset });
  }
}
