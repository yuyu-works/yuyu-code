import { display, window } from '@kit.ArkUI';
import { MAIN_WINDOW_KEY } from '../entryability/EntryAbility';

// Measures the screen, because a tablet's split window can be as small as a phone.
export function hasPhoneScreen(): boolean {
  try {
    const screen = display.getDefaultDisplaySync();
    return Math.min(screen.width, screen.height) / screen.densityPixels < 600;
  } catch {
    return false;
  }
}

export function readOrientation(): window.Orientation | undefined {
  try {
    return AppStorage.get<window.Window>(MAIN_WINDOW_KEY)?.getPreferredOrientation();
  } catch {
    return undefined;
  }
}

export function writeOrientation(orientation: window.Orientation): void {
  const win = AppStorage.get<window.Window>(MAIN_WINDOW_KEY);
  if (win === undefined) return;
  try {
    void win.setPreferredOrientation(orientation).catch((): void => {});
  } catch {
    // The window is already gone.
  }
}
