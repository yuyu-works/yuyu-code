import type { UsageRange } from '../../state/UsageTypes';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { usageFilterStrings } from '../../theme/UsageFilterStrings';
import { UsagePicker } from './UsagePicker';
import { usageStyle } from './UsageStyle';

const DAYS: number[] = [1, 7, 30, 90, 365];

@Component
export struct UsageRangePicker {
  @Prop range: UsageRange = { kind: 'days', days: 30 };
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop step: number = 2;
  @Prop dark: boolean = false;
  @Prop reduceMotion: boolean = false;
  onChange: (range: UsageRange) => void = () => {};
  onCalendar: () => void = () => {};

  private index(): number {
    return this.range.kind === 'all' ? 5 : this.range.kind === 'custom' ? -1 : DAYS.indexOf(this.range.days ?? 1);
  }

  private labels(): string[] {
    const w = usageFilterStrings(this.language);
    return [w.shortToday, w.short7d, w.short30d, w.short90d, w.short1y, w.shortAll];
  }

  build() {
    Row({ space: 8 }) {
      UsagePicker({ labels: this.labels(), index: this.index(), palette: this.palette, step: this.step,
        dark: this.dark, reduceMotion: this.reduceMotion, onPick: (index: number): void => {
          if (index === 5) this.onChange({ kind: 'all' });
          else this.onChange({ kind: 'days', days: DAYS[index] });
        } }).layoutWeight(1);
      Button({ type: ButtonType.Normal }) {
        SymbolGlyph($r('sys.symbol.calendar')).fontSize(18)
          .fontColor([this.index() < 0 ? usageStyle(this.dark).blue : this.palette.ink2]);
      }.width(38).height(38).backgroundColor(usageStyle(this.dark).card)
        .border({ width: 0.5, color: this.index() < 0 ? usageStyle(this.dark).blue : usageStyle(this.dark).line })
        .borderRadius(11).accessibilityText(usageFilterStrings(this.language).timeRange)
        .accessibilitySelected(this.index() < 0).onClick(this.onCalendar);
    }.width('100%').padding({ top: 6, bottom: 12 }).backgroundColor(usageStyle(this.dark).desk);
  }
}
