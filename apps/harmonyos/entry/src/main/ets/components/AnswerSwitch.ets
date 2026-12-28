// What the user sees and hears when the next request takes the place of one handled elsewhere.
// How long the answer buttons then take no taps is up to `AnswerPause`.

import { accessibility } from '@kit.AccessibilityKit';
import type { common } from '@kit.AbilityKit';

/** The answer buttons while they take no taps. */
export const ANSWER_WAIT_OPACITY: number = 0.5;

const TITLE_FADE_MS: number = 220;

/** Has a screen reader read the new title, and fades it in unless motion is reduced. */
export function showSwitchedTitle(
  ui: UIContext,
  title: string,
  reduceMotion: boolean,
  setTitleOpacity: (opacity: number) => void,
): void {
  if (!reduceMotion) {
    setTitleOpacity(0);
    // The switch may be found while the page is being built, where an animation cannot start.
    setTimeout((): void => {
      ui.animateTo({ duration: TITLE_FADE_MS, curve: Curve.EaseOut }, (): void => setTitleOpacity(1));
    }, 0);
  }
  if (title.length === 0 || !accessibility.isOpenAccessibilitySync()) return;
  const context = ui.getHostContext() as common.UIAbilityContext;
  const event = new accessibility.EventInfo('announceForAccessibility', context.abilityInfo.bundleName, 'common');
  event.textAnnouncedForAccessibility = title;
  accessibility.sendAccessibilityEvent(event).catch((): void => {});
}
