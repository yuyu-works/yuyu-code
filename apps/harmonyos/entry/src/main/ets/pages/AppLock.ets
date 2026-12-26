import { AppLockOverlay, LOCK_APPEARANCE_KEY, LockAppearance } from '../components/AppLockOverlay';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import { securityLock } from '../state/SecurityLockStore';
import { resolveProtectedPalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';

@Entry
@Component
struct AppLock {
  @StorageProp(LOCK_APPEARANCE_KEY) appearance: LockAppearance = {
    dark: false, language: 'en', textSizeIndex: 2, reduceMotion: false,
  };
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBackPress(): boolean {
    securityLock.cancelAuthentication();
    return true;
  }

  build() {
    Stack() {
      AppLockOverlay({
        palette: resolveProtectedPalette(this.appearance.dark),
        isDark: this.appearance.dark,
        strings: stringsFor(this.appearance.language),
        textSizeIndex: this.appearance.textSizeIndex,
        topInset: this.topInset,
        bottomInset: this.bottomInset,
        reduceMotion: this.appearance.reduceMotion,
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(resolveProtectedPalette(this.appearance.dark).desk);
  }
}
