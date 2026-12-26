import { PopEntry, PopMenu, popMenuOptions } from '../../components/PopMenu';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { homeCountLabel, homeListWords } from './YuyuHomeListText';

export const HOME_LIST_MAX_KEY: string = 'homeListMax';
export const HOME_LIST_SHORT_KEY: string = 'homeListShort';

@Component
export struct YuyuHomeCountRows {
  @Prop max: number = 5;
  @Prop short: number = 1;
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  onMaxChange: (value: number) => void = () => {};
  onShortChange: (value: number) => void = () => {};

  private label(shortened: boolean): string {
    const words = homeListWords(this.language);
    return shortened ? words.shortened : words.maximum;
  }

  private value(shortened: boolean): string {
    return homeCountLabel(this.language, shortened ? this.short : this.max);
  }

  private options(shortened: boolean): PopEntry[] {
    const choices = shortened ? [1, 2, 3] : [1, 2, 3, 5, 8, 10];
    return choices.map((value: number): PopEntry =>
      PopEntry.row(homeCountLabel(this.language, value), '', (): void => {
        if (shortened) this.onShortChange(value);
        else this.onMaxChange(value);
      }).checked(value === (shortened ? this.short : this.max)));
  }

  @Builder
  private Choices(shortened: boolean) {
    PopMenu({ entries: (): PopEntry[] => this.options(shortened), palette: this.palette,
      textSizeIndex: this.textSizeIndex, isDark: this.isDark, reduceMotion: this.reduceMotion });
  }

  @Builder
  private Setting(shortened: boolean) {
    Row({ space: 6 }) {
      Text(this.label(shortened)).fontSize(scaledFont(16, this.textSizeIndex))
        .fontColor(this.palette.ink).layoutWeight(1);
      Text(this.value(shortened)).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
      Column() {
        YuyuIcon({ icon: 'chevron-up', iconSize: 10, tint: this.palette.ink3 });
        YuyuIcon({ icon: 'chevron-down', iconSize: 10, tint: this.palette.ink3 });
      }.accessibilityLevel('no');
    }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.label(shortened) + ' ' + this.value(shortened))
      .bindMenu((): void => { this.Choices(shortened); }, popMenuOptions(this.palette));
  }

  build() {
    Column({ space: 7 }) {
      Text(homeListWords(this.language).settings).fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontColor(this.palette.ink3).padding({ left: 6, right: 6 });
      Column() {
        this.Setting(false);
        Divider().strokeWidth(0.5).color(this.palette.line).margin({ left: 14 });
        this.Setting(true);
      }.width('100%').backgroundColor(this.palette.card).borderRadius(18).clip(true);
      Text(homeListWords(this.language).note).fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink3).padding({ left: 6, right: 6 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
