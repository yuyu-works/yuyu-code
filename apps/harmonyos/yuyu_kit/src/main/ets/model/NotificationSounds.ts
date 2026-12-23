// The sound each kind of notification makes on this device.

import type { NotificationSoundScenario } from './ThemePackage';

/** Tones the app brings; `tools/yuyu/harmonyos-sounds.mjs` makes them from the desktop app's own. */
export type NotificationTone = 'glass' | 'pop' | 'tink' | 'chime' | 'basso';

/** `auto` is the theme's sound, or the system's when the theme has none. */
export type NotificationSoundChoice = NotificationTone | 'auto' | 'system' | 'none';

export const NOTIFICATION_TONES: ReadonlyArray<NotificationTone> = ['glass', 'pop', 'tink', 'chime', 'basso'];

export const NOTIFICATION_SOUND_CHOICES: ReadonlyArray<NotificationSoundChoice> =
  ['auto', 'glass', 'pop', 'tink', 'chime', 'basso', 'system', 'none'];

/** What plays: the theme's file, the system's own sound, or a file of the app. */
export interface NotificationSoundPlan {
  source: 'theme' | 'system' | 'app';
  /** The app's file in `rawfile`, for `app` alone. */
  file: string;
  silent: boolean;
}

export function notificationToneFile(tone: NotificationTone | 'none'): string {
  return `yuyu_sound_${tone}.wav`;
}

export function notificationSoundPlan(choice: NotificationSoundChoice, themeHasSound: boolean): NotificationSoundPlan {
  if (choice === 'system' || (choice === 'auto' && !themeHasSound)) {
    return { source: 'system', file: '', silent: false };
  }
  if (choice === 'auto') return { source: 'theme', file: '', silent: false };
  // A notification has no switch for its sound, so a silent file stands in for none.
  return { source: 'app', file: notificationToneFile(choice), silent: choice === 'none' };
}

/** Reads what was stored; a kind it does not know, or a choice from a later version, is left on `auto`. */
export function parseNotificationSounds(
  stored: string,
  scenarios: ReadonlyArray<NotificationSoundScenario>,
): Map<NotificationSoundScenario, NotificationSoundChoice> {
  const choices = new Map<NotificationSoundScenario, NotificationSoundChoice>();
  for (const part of stored.split(',')) {
    const at = part.indexOf(':');
    const scenario = scenarios.find((name: NotificationSoundScenario): boolean => name === part.slice(0, at));
    const choice = NOTIFICATION_SOUND_CHOICES.find((name: NotificationSoundChoice): boolean => name === part.slice(at + 1));
    if (at > 0 && scenario !== undefined && choice !== undefined && choice !== 'auto') choices.set(scenario, choice);
  }
  return choices;
}

export function encodeNotificationSounds(choices: Map<NotificationSoundScenario, NotificationSoundChoice>): string {
  const parts: string[] = [];
  choices.forEach((choice: NotificationSoundChoice, scenario: NotificationSoundScenario): void => {
    if (choice !== 'auto') parts.push(`${scenario}:${choice}`);
  });
  return parts.join(',');
}
