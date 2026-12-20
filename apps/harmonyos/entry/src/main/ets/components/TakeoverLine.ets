// Agent handover divider & carried-context disclosure (collapsed by default),
// ported 1:1 from Kettu for iOS EntryViews.swift (`TakeoverLine`).

import type { TakeoverEntry } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct TakeoverLine {
  @Prop entry: TakeoverEntry;
  @Prop agentName: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  // Carried context stays collapsed by default, matching Kettu for iOS TakeoverLine.
  @State open: boolean = false;

  private label(): string {
    const copy = sessionStrings(this.language);
    const name = this.agentName.length > 0 ? this.agentName : this.entry.agentId;
    return this.entry.turns === 1
      ? copy.takeoverLineOne.replace('{agent}', name)
      : copy.takeoverLineMany.replace('{agent}', name).replace('{count}', String(this.entry.turns));
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).layoutWeight(1);
        Row({ space: 6 }) {
          AgentBubble({
            agentId: this.entry.agentId,
            agentName: this.agentName || this.entry.agentId,
            isDark: this.isDark,
            bubbleColor: this.palette.subtle,
            ink: this.palette.ink,
            bubbleSize: 18,
          });
          Text(this.label())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.threadMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(VerticalAlign.Center);
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if ((this.entry.carried ?? '').trim().length > 0) {
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            YuyuIcon({
              icon: this.open ? 'chevron-down' : 'chevron-right',
              iconSize: 12,
              tint: this.palette.threadMuted,
            });
            Text(this.open
              ? sessionStrings(this.language).takeoverShowLess
              : sessionStrings(this.language).takeoverShowCarried)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.threadMuted);
            if (this.entry.summarize) {
              Text('· ' + sessionStrings(this.language).takeoverSummarized)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.threadFaint);
            } else if ((this.entry.omitted ?? 0) > 0) {
              Text('· ' + sessionStrings(this.language).takeoverOmitted.replace('{count}', String(this.entry.omitted ?? 0)))
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.threadFaint);
            }
          }
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            this.open = !this.open;
          });

          if (this.open) {
            Scroll() {
              Text(this.entry.carried ?? '')
                .fontSize(scaledFont(12, this.textSizeIndex))
                .lineHeight(scaledFont(17, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .width('100%');
            }
            .width('100%')
            .constraintSize({ maxHeight: 240 })
            .padding(10)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .border({ width: 0.5, color: this.palette.line });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Center);
      }
    }
    .width('100%')
    .padding({ top: 6, bottom: 6 });
  }
}
