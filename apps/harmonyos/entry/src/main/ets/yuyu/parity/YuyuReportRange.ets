import { phoneLogBounds } from '@yuyu/kit';
import type { ReportRange, ReportRangeKind } from '@yuyu/kit';
import { hostAdminStrings } from '../../theme/HostAdminStrings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { phoneReportWords } from '../YuyuReportText';

function clock(time: number): string {
  const d = new Date(time);
  return (d.getMonth() + 1).toString().padStart(2, '0') + '/' + d.getDate().toString().padStart(2, '0') +
    ' ' + d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
}

@Component
export struct YuyuReportRange {
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop phone: boolean = false;
  @Prop recorded: boolean = false;
  @Prop range: ReportRange = { kind: 'hour' };
  @Prop previewAt: number = 0;
  onChoose: (kind: ReportRangeKind) => void = () => {};

  private title(): string {
    const words = phoneReportWords(this.language);
    return this.phone ? words.phoneRange : words.computerRange;
  }

  private label(kind: ReportRangeKind): string {
    const words = hostAdminStrings(this.language);
    if (kind === 'span') return words.reportRangeRecorded;
    if (kind === 'today') return words.reportRangeToday;
    if (kind === 'twoDays') return words.reportRangeTwoDays;
    return words.reportRangeHour;
  }

  private detail(): string {
    if (this.phone) {
      const span = phoneLogBounds(this.range, this.previewAt || Date.now());
      return span ? clock(span.from) + ' – ' + clock(span.to) : '';
    }
    // A named window is evaluated by the computer. Its local midnight can differ from this phone's.
    if (this.range.kind === 'span' && this.range.from !== undefined && this.range.to !== undefined) {
      return clock(this.range.from) + ' – ' + clock(this.range.to);
    }
    return phoneReportWords(this.language).computerClock;
  }

  @Builder
  private Choice(kind: ReportRangeKind) {
    Button(this.label(kind))
      .fontSize(scaledFont(13, this.textSizeIndex))
      .fontColor(this.range.kind === kind ? this.palette.onFill : this.palette.ink)
      .backgroundColor(this.range.kind === kind ? this.palette.control : this.palette.subtle)
      .accessibilityText(this.title() + ' · ' + this.label(kind))
      .accessibilitySelected(this.range.kind === kind)
      .onClick((): void => this.onChoose(kind))
  }

  build() {
    Column({ space: 6 }) {
      Text(this.title() + ' · ' + this.label(this.range.kind))
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink)
      Text(this.detail()).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink2)
      Scroll() {
        Row({ space: 8 }) {
          if (this.recorded) {
            this.Choice('span')
          }
          this.Choice('hour')
          this.Choice('today')
          this.Choice('twoDays')
        }
      }
      .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
    }
    .width('100%').padding(14).alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.card).borderRadius(14)
  }
}
