// What became of the conversation a workflow was started from, with the one thing to do about it:
// on a card over the workflow, or in the place of a conversation that is gone.

import { TOP_INSET_KEY } from '../entryability/EntryAbility';
import { BarSize } from '../theme/Metrics';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { withAlpha } from '../theme/PullColors';
import { sentencesOf, workflowRemedyText } from '../yuyu/YuyuWorkflowSource';
import type { WorkflowLack } from '../yuyu/YuyuWorkflowSource';
import { WorkflowButton, WorkflowTile } from './WorkflowCardParts';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct WorkflowSourceNotice {
  @Prop lack: WorkflowLack;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  onTap: () => void = () => {};

  build() {
    Column() {
      Row({ space: 8 }) {
        YuyuIcon({ icon: this.lack.icon, iconSize: 18, tint: this.palette.warning });
        Text(this.lack.title)
          .fontSize(scaledFont(16, this.textSizeIndex))
          .lineHeight(scaledFont(22, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%');
      if (this.lack.detail.length > 0) {
        Text(this.lack.detail)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .lineHeight(scaledFont(22, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%')
          .margin({ top: 5 });
      }
      WorkflowButton({
        label: workflowRemedyText(this.lack.remedy, this.busy, this.lang), round: true, fill: false, busy: this.busy,
        palette: this.palette, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
        onTap: (): void => this.onTap(),
      })
        .margin({ top: 13 });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 16, right: 16, top: 14, bottom: 16 })
    .borderRadius(24)
    .backgroundColor(this.palette.warningTint)
    .border({ width: 0.5, color: withAlpha(this.palette.warning, 0.22) });
  }
}

@Component
export struct WorkflowLostSource {
  @StorageProp(TOP_INSET_KEY) private statusBar: number = 0;
  @Prop lack: WorkflowLack;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  onTap: () => void = () => {};

  build() {
    Scroll() {
      Column() {
        WorkflowTile({
          side: 60, icon: this.lack.icon, markSize: 28, tint: this.palette.ink2, palette: this.palette,
          reduceMotion: this.reduceMotion,
        });
        Text(this.lack.title)
          .fontSize(scaledFont(20, this.textSizeIndex))
          .lineHeight(scaledFont(27, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center)
          .margin({ top: 20, bottom: 8 });
        Column() {
          // Balanced together, a sentence breaks for the sake of a longer one.
          ForEach(sentencesOf(this.lack.detail), (sentence: string) => {
            Text(sentence)
              .fontSize(scaledFont(15.5, this.textSizeIndex))
              .lineHeight(scaledFont(24, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .textAlign(TextAlign.Center)
              .lineBreakStrategy(LineBreakStrategy.BALANCED);
          }, (sentence: string): string => sentence);
        }
        .margin({ bottom: 22 });
        WorkflowButton({
          label: workflowRemedyText(this.lack.remedy, this.busy, this.lang), primary: true, fill: false,
          busy: this.busy, palette: this.palette, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
          onTap: (): void => this.onTap(),
        });
      }
      .width('100%')
      .constraintSize({ minHeight: '100%' })
      .justifyContent(FlexAlign.Center)
      // In the middle of the whole screen, although it stands under the bar.
      .padding({ left: 44, right: 44, bottom: this.statusBar + BarSize.top + 60 });
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: false });
  }
}
