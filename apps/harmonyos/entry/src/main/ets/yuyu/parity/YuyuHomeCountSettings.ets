import { writeAppearancePref } from '../../state/AppearancePrefs';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { HOME_LIST_MAX_KEY, HOME_LIST_SHORT_KEY, YuyuHomeCountRows } from './YuyuHomeCountRows';
import { homeCount } from './YuyuHomePreferences';

@Component
export struct YuyuHomeCountSettings {
  @StorageLink(HOME_LIST_MAX_KEY) max: number = homeCount(false);
  @StorageLink(HOME_LIST_SHORT_KEY) short: number = homeCount(true);
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;

  build() {
    YuyuHomeCountRows({
      max: this.max, short: this.short, language: this.language, palette: this.palette,
      isDark: this.isDark, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
      onMaxChange: (value: number) => {
        this.max = value;
        writeAppearancePref(HOME_LIST_MAX_KEY, value);
      },
      onShortChange: (value: number) => {
        this.short = value;
        writeAppearancePref(HOME_LIST_SHORT_KEY, value);
      },
    });
  }
}
