// Dedicated full-screen notice shown when HarmonyOS receives a team, invite, or team project
// deep link in a version that does not yet include the team client.

import type { TeamUnsupportedTarget } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { yuyuTeamUnsupportedBody, yuyuTeamUnsupportedCopy } from '../yuyu/YuyuTeamText';
import { PageTitleBar } from '../components/PageTitleBar';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';

@Component
export struct TeamUnsupportedPage {
  @Prop target: TeamUnsupportedTarget = 'team';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop language: string = 'zh-CN';
  @Prop textScaleIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onDismiss: () => void = () => {};

  build() {
    Column() {
      PageTitleBar({
        title: yuyuTeamUnsupportedCopy(this.language).navTitle,
        backLabel: yuyuTeamUnsupportedCopy(this.language).backLabel,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.textScaleIndex,
        leadingIcon: 'close',
        topInset: this.topInset,
        onBack: (): void => this.onDismiss(),
      });

      Scroll() {
        Column({ space: 18 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: this.target === 'project' ? 'folder' : 'shield',
              iconSize: 28,
              tint: this.palette.control,
            });
          }
          .width(64)
          .height(64)
          .borderRadius(18)
          .backgroundColor(this.palette.controlTint);

          Text(yuyuTeamUnsupportedCopy(this.language).title)
            .fontSize(scaledFont(20, this.textScaleIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center);

          Text(yuyuTeamUnsupportedBody(this.language, this.target))
            .fontSize(scaledFont(15, this.textScaleIndex))
            .lineHeight(scaledFont(22, this.textScaleIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);

          Text(yuyuTeamUnsupportedCopy(this.language).privacyNote)
            .fontSize(scaledFont(13, this.textScaleIndex))
            .lineHeight(scaledFont(19, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);

          Column() {
            YuyuButton({
              text: yuyuTeamUnsupportedCopy(this.language).dismissLabel,
              palette: this.palette,
              buttonStyle: 'primary',
              textSizeIndex: this.textScaleIndex,
              onTap: (): void => this.onDismiss(),
            });
          }
          .width('100%')
          .constraintSize({ maxWidth: 320 })
          .margin({ top: 6 });
        }
        .width('100%')
        .constraintSize({ maxWidth: 420 })
        .padding({ left: 24, right: 24, top: 44, bottom: Math.max(32, this.bottomInset + 24) })
        .alignItems(HorizontalAlign.Center);
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
