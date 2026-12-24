// What the overview has about teams: a device that waits to be let into one, and what became of it.

import { formatWaitingDuration } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { TeamHandledRow, TeamOverviewRow, yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';
import { TeamMark } from './TeamParts';
import { YuyuIcon } from './YuyuIcon';

/** A device that waits, as a card among those of what else does. */
@Component
export struct TeamWaitingCard {
  @Prop row: TeamOverviewRow;
  /** Why it leads nowhere now, or ''. */
  @Prop aside: string = '';
  @Prop palette: ThemePalette;
  @Prop language: string = '';
  @Prop textSizeIndex: number = 2;
  onOpen: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      TeamMark({
        icon: this.row.kind,
        // A request stands for whoever it is from, who may have no picture here.
        personId: this.row.isMine ? '' : this.row.requestId,
        person: this.row.person,
        markSize: 32,
        palette: this.palette,
      });
      Column({ space: 5 }) {
        Row({ space: 6 }) {
          Text(yuyuTeamCopy(this.language).overviewTag)
            .fontSize(scaledFont(11, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .borderRadius(999)
            .backgroundColor(this.palette.subtle);
          Blank();
          Text(formatWaitingDuration(this.row.askedAt, Date.now(), this.language === 'zh-CN'))
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
        Text(this.row.title)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Row({ space: 6 }) {
          Text(this.row.detail)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (this.aside.length > 0) {
            Text(this.aside)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontColor(this.palette.faint);
          } else {
            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .opacity(this.aside.length > 0 ? 0.55 : 1)
    .alignItems(VerticalAlign.Top)
    .accessibilityGroup(true)
    .enabled(this.aside.length === 0)
    .onClick((): void => this.onOpen());
  }
}

/** A device that waited and was let in, as a row among what else was done that day. */
@Component
export struct TeamHandledLine {
  @Prop row: TeamHandledRow;
  /** When that was. */
  @Prop clock: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onOpen: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      TeamMark({
        icon: this.row.kind,
        personId: this.row.isMine ? '' : this.row.requestId,
        person: this.row.person,
        markSize: 30,
        palette: this.palette,
      });
      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text(this.row.title)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          Text(this.clock)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.faint);
        }
        .width('100%');
        Row({ space: 6 }) {
          Text(this.row.detail)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .alignItems(VerticalAlign.Top)
    .accessibilityGroup(true)
    .onClick((): void => this.onOpen());
  }
}
