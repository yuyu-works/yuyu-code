import { resolveProtectedPalette } from '../theme/Palette';

@Builder
export function lockBackdrop() {
  Stack()
    .width('100%')
    .height('100%')
    .expandSafeArea([SafeAreaType.SYSTEM, SafeAreaType.CUTOUT, SafeAreaType.KEYBOARD])
    .backgroundColor(resolveProtectedPalette(true).desk)
    .hitTestBehavior(HitTestMode.Block);
}
