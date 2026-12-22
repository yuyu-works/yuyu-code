// Agent picker sheet opened from a failure NoticeCard to retry the failed turn with another agent,
// or from RateLimitCard to have another agent take over from the next message.

import type { SwitchAgentTarget } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import {
  switchAgentLegacyQueueFootText,
  switchAgentNextMessageFootText,
  switchAgentNoAlternativeText,
  switchAgentRetryFootText,
  switchAgentSheetTitleText,
} from '../yuyu/YuyuSessionRecoveryText';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct SwitchAgentRetrySheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop targets: SwitchAgentTarget[] = [];
  @Prop retriesImmediately: boolean = true;
  @Prop blockedByLegacyPausedQueue: boolean = false;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onChoose: (agentId: string) => void = () => {};
  onDismiss: () => void = () => {};

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(switchAgentSheetTitleText(this.lang))
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Normal }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onDismiss());
      }
      .width('100%')
      .padding({ left: 18, right: 16, top: 14, bottom: 12 })
      .alignItems(VerticalAlign.Center);

      Row()
        .width('100%')
        .height(0.5)
        .backgroundColor(this.palette.line);

      if (this.targets.length === 0) {
        Text(switchAgentNoAlternativeText(this.lang))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ left: 18, right: 18, top: 24, bottom: 24 })
          .width('100%');
      } else {
        Scroll() {
          Column({ space: 6 }) {
            ForEach(this.targets, (target: SwitchAgentTarget) => {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  if (agentMarkMedia(target.agentId, this.isDark) !== null) {
                    Image(agentMarkMedia(target.agentId, this.isDark) as Resource)
                      .width(20)
                      .height(20)
                      .objectFit(ImageFit.Contain);
                  } else {
                    Text((target.name || target.agentId).substring(0, 1).toUpperCase())
                      .fontSize(13)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                  }
                }
                .width(32)
                .height(32)
                .borderRadius(9)
                .backgroundColor(this.palette.subtle);

                Column({ space: 2 }) {
                  Text(target.name)
                    .fontSize(scaledFont(15, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  if (target.accountLabel.length > 0) {
                    Text(target.accountLabel)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
              }
              .width('100%')
              .constraintSize({ minHeight: 52 })
              .padding({ left: 12, right: 12, top: 8, bottom: 8 })
              .borderRadius(14)
              .backgroundColor(this.palette.subtle)
              .opacity(this.busy ? 0.55 : 1)
              .enabled(!this.busy)
              .onClick((): void => {
                if (!this.busy) this.onChoose(target.agentId);
              });
            }, (target: SwitchAgentTarget): string => target.agentId);
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 12 });
        }
        .layoutWeight(1)
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        .width('100%');
      }

      Row()
        .width('100%')
        .height(0.5)
        .backgroundColor(this.palette.line);

      Text(this.blockedByLegacyPausedQueue
        ? switchAgentLegacyQueueFootText(this.lang)
        : (this.retriesImmediately
          ? switchAgentRetryFootText(this.lang)
          : switchAgentNextMessageFootText(this.lang)))
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.blockedByLegacyPausedQueue ? this.palette.warning : this.palette.ink3)
        .padding({ left: 18, right: 18, top: 10, bottom: 14 + this.bottomInset })
        .width('100%');
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card)
    .alignItems(HorizontalAlign.Start);
  }
}
