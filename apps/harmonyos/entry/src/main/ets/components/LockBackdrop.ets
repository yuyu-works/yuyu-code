import { AppLockPanel } from './AppLockOverlay';
import { resolveProtectedPalette } from '../theme/Palette';

@Builder
export function lockBackdrop() {
  Stack() {
    AppLockPanel();
  }
    .width('100%')
    .height('100%')
    .expandSafeArea([SafeAreaType.SYSTEM, SafeAreaType.CUTOUT, SafeAreaType.KEYBOARD])
    .backgroundColor(resolveProtectedPalette(true).desk)
    .onClick((): void => {});
}
