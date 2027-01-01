// Appearance preferences (color mode, language, text size, reduced motion) persisted in one
// preferences file, following the DraftStore pattern: initialized from EntryAbility, read once
// at startup, written on every change.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

const PREFS_NAME: string = 'kettu-appearance';

export const APPEARANCE_KEY_THEME: string = 'theme';
export const APPEARANCE_KEY_APP_ICON: string = 'appIcon';
export const APPEARANCE_KEY_LANGUAGE: string = 'language';
export const APPEARANCE_KEY_TEXT_SIZE_INDEX: string = 'textSizeIndex';
export const APPEARANCE_KEY_TEXT_SIZE_FOLLOWS_SYSTEM: string = 'textSizeFollowsSystem';
export const APPEARANCE_KEY_REDUCE_MOTION: string = 'reduceMotion';
export const APPEARANCE_KEY_HOME_FOLDS: string = 'homeFolds';
export const APPEARANCE_KEY_PLAN_LIMIT_DISPLAY: string = 'planLimitDisplayMode';
export const APPEARANCE_KEY_RETURN_TO_SEND: string = 'returnToSend';
export const APPEARANCE_KEY_CACHE_EXPIRY_NOTICE: string = 'cacheExpiryNotice';
export const APPEARANCE_KEY_CACHE_DROP_NOTICE: string = 'cacheDropNotice';
export const APPEARANCE_KEY_RUNNING_SEND_MODE: string = 'runningSendMode';
export const APPEARANCE_KEY_STAR_RECORD: string = 'githubStar';
export const APPEARANCE_KEY_HOST_FILTER: string = 'hostFilter';
export const APPEARANCE_KEY_HOME_BOT_ORDER: string = 'homeBotOrder';
export const APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: string = 'homeBotOrderUnsent';
export const APPEARANCE_KEY_HOME_PROJECT_STYLE: string = 'homeProjectStyle';
export const APPEARANCE_KEY_OVERVIEW_MODE: string = 'overviewMode';
export const APPEARANCE_KEY_READING_FONT: string = 'readingFont';
export const APPEARANCE_KEY_SELECTED_THEME_ID: string = 'selectedThemeId';
export const APPEARANCE_KEY_CACHED_THEMES: string = 'cachedThemesJson';
export const APPEARANCE_KEY_THEME_SOURCE_HOST: string = 'themeSourceHost';
export const APPEARANCE_KEY_THEME_OVERRIDES: string = 'activeThemeOverridesJson';
export const APPEARANCE_KEY_THEME_OPTIONS: string = 'themeOptionsJson';
export const APPEARANCE_KEY_DEVICE_NAME: string = 'chosenDeviceName';
export const APPEARANCE_KEY_UPDATE_LAST_CHECK_MS: string = 'appUpdateLastCheckMs';
export const APPEARANCE_KEY_TERMINAL_SIZE: string = 'terminal.textSize';
export const APPEARANCE_KEY_TERMINAL_LEFT: string = 'terminal.leftAt';
export const APPEARANCE_KEY_FILES_HIDDEN: string = 'files.showHidden';
export const APPEARANCE_KEY_FILES_IGNORED: string = 'files.showIgnored';
export const APPEARANCE_KEY_DESKTOP_LATENCY: string = 'desktopLatency';
export const APPEARANCE_KEY_DESKTOP_SHORTCUTS: string = 'desktopShortcuts';
export const APPEARANCE_KEY_DESKTOP_SHORTCUTS_WIDE: string = 'desktopShortcutsWide';
export const APPEARANCE_KEY_DESKTOP_POINTER: string = 'desktopPointer';
// Only for pointer mode, since direct touch has a key of its own.
export const APPEARANCE_KEY_DESKTOP_MOUSE_BUTTONS: string = 'desktopMouseButtons';
export const APPEARANCE_KEY_DESKTOP_TOUCH_BUTTONS: string = 'desktopTouchMouseButtons';
export const APPEARANCE_KEY_DESKTOP_POINTER_SPEED: string = 'desktopPointerSpeed';

// A private server scope and a computer ID leave seven bytes for the prefix.
export function desktopSoundKey(scope: string, hostId: string): string {
  return 'rd.a.' + scope + '.' + hostId;
}

export function desktopMuteKey(scope: string, hostId: string): string {
  return 'rd.m.' + scope + '.' + hostId;
}

export function desktopShortcutKey(scope: string, hostId: string, os: string): string {
  return (os === 'mac' ? 'rd.km.' : 'rd.kw.') + scope + '.' + hostId;
}

// The unpairing hook also forgets mute choices and local shortcut lists for older computers.
export function forgetDesktopSound(scope: string, hostId?: string): void {
  const prefixes = [desktopSoundKey(scope, ''), desktopMuteKey(scope, ''),
    desktopShortcutKey(scope, '', 'mac'), desktopShortcutKey(scope, '', 'windows')];
  if (hostId !== undefined) {
    for (const prefix of prefixes) deleteAppearancePref(prefix + hostId);
    return;
  }
  if (!storage) return;
  try {
    for (const key of Object.keys(storage.getAllSync())) {
      if (prefixes.some((prefix: string): boolean => key.startsWith(prefix))) storage.deleteSync(key);
    }
    void storage.flush().catch((): void => {});
  } catch { /* Failure to remove a preference cannot prevent unpairing. */ }
}

export const APPEARANCE_KEY_SHOW_FINISHED_SUBAGENTS: string = 'showFinishedSubagents';

export interface AppearancePreferences {
  theme: string;
  language: string;
  textSizeIndex: number;
  textSizeFollowsSystem: boolean;
  reduceMotion: boolean;
  planLimitDisplayMode: string;
  returnToSend: boolean;
  cacheExpiryNotice: boolean;
  cacheDropNotice: boolean;
  runningSendMode: string;
}

const DEFAULT_PREFS: AppearancePreferences = {
  theme: 'system',
  language: 'system',
  textSizeIndex: 2,
  textSizeFollowsSystem: true,
  reduceMotion: false,
  planLimitDisplayMode: 'used',
  returnToSend: false,
  cacheExpiryNotice: true,
  cacheDropNotice: false,
  runningSendMode: 'queue',
};

let storage: preferences.Preferences | undefined;

export function initializeAppearancePrefs(context: common.Context): void {
  try {
    storage = preferences.getPreferencesSync(context, { name: PREFS_NAME });
  } catch {
    storage = undefined;
  }
}

export function loadAppearancePrefs(): AppearancePreferences {
  if (storage === undefined) {
    return DEFAULT_PREFS;
  }
  return {
    theme: readString(APPEARANCE_KEY_THEME, DEFAULT_PREFS.theme),
    language: readString(APPEARANCE_KEY_LANGUAGE, DEFAULT_PREFS.language),
    textSizeIndex: readNumber(APPEARANCE_KEY_TEXT_SIZE_INDEX, DEFAULT_PREFS.textSizeIndex),
    textSizeFollowsSystem: readBoolean(APPEARANCE_KEY_TEXT_SIZE_FOLLOWS_SYSTEM, DEFAULT_PREFS.textSizeFollowsSystem),
    reduceMotion: readBoolean(APPEARANCE_KEY_REDUCE_MOTION, DEFAULT_PREFS.reduceMotion),
    planLimitDisplayMode: readString(APPEARANCE_KEY_PLAN_LIMIT_DISPLAY, DEFAULT_PREFS.planLimitDisplayMode),
    returnToSend: readBoolean(APPEARANCE_KEY_RETURN_TO_SEND, DEFAULT_PREFS.returnToSend),
    cacheExpiryNotice: readBoolean(APPEARANCE_KEY_CACHE_EXPIRY_NOTICE, DEFAULT_PREFS.cacheExpiryNotice),
    cacheDropNotice: readBoolean(APPEARANCE_KEY_CACHE_DROP_NOTICE, DEFAULT_PREFS.cacheDropNotice),
    runningSendMode: readString(APPEARANCE_KEY_RUNNING_SEND_MODE, DEFAULT_PREFS.runningSendMode),
  };
}

export function loadStoredStringPref(key: string, fallback: string = ''): string {
  return readString(key, fallback);
}

export function loadStoredNumberPref(key: string, fallback: number = 0): number {
  return readNumber(key, fallback);
}

export function loadStoredBooleanPref(key: string, fallback: boolean): boolean {
  return readBoolean(key, fallback);
}

export function loadStoredOptionalBooleanPref(key: string): boolean | null {
  if (storage === undefined) {
    return null;
  }
  try {
    if (!storage.hasSync(key)) {
      return null;
    }
    const value = storage.getSync(key, false);
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

export function loadStoredStringListPref(key: string): string[] {
  const raw = readString(key, '');
  if (raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw) as Object[];
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (typeof item === 'string' && item.length > 0) {
        out.push(item);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function writeStoredStringListPref(key: string, values: string[]): void {
  writeAppearancePref(key, JSON.stringify(values));
}

// A setting that controls a later action needs a durable write. Restore the cached
// value too, so flushing another preference cannot commit a failed change.
export async function saveAppearancePref(key: string, value: string | boolean): Promise<boolean> {
  const prefs = storage;
  if (prefs === undefined) return false;
  try {
    const existed = prefs.hasSync(key);
    const previous = prefs.getSync(key, value);
    prefs.putSync(key, value);
    try {
      await prefs.flush();
      return true;
    } catch {
      if (prefs.getSync(key, '') === value) {
        if (existed) prefs.putSync(key, previous);
        else prefs.deleteSync(key);
        await prefs.flush();
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function writeAppearancePref(key: string, value: string | number | boolean): void {
  if (storage === undefined) {
    return;
  }
  try {
    storage.putSync(key, value);
    void storage.flush().catch((): void => {});
  } catch {
    // A lost appearance write only costs the change across a restart.
  }
}

export function deleteAppearancePref(key: string): void {
  if (storage === undefined) {
    return;
  }
  try {
    storage.deleteSync(key);
    void storage.flush().catch((): void => {});
  } catch {
    // Ignore storage deletion errors; the next write or reset will reconcile it.
  }
}

interface SavedFoldChoice {
  key: string;
  open: boolean;
}

const MAX_SAVED_FOLDS: number = 400;

export function loadHomeFolds(): Record<string, boolean> {
  const raw = readString(APPEARANCE_KEY_HOME_FOLDS, '');
  if (raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw) as SavedFoldChoice[];
    if (!Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (item !== null && typeof item === 'object' && typeof item.key === 'string' && typeof item.open === 'boolean') {
        out[item.key] = item.open;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeHomeFolds(order: string[], map: Record<string, boolean>): void {
  const start = order.length > MAX_SAVED_FOLDS ? order.length - MAX_SAVED_FOLDS : 0;
  const list: SavedFoldChoice[] = [];
  for (let i = start; i < order.length; i++) {
    const key = order[i];
    const open = map[key];
    if (typeof open === 'boolean') {
      list.push({ key, open });
    }
  }
  writeAppearancePref(APPEARANCE_KEY_HOME_FOLDS, JSON.stringify(list));
}

function readString(key: string, fallback: string): string {
  const value = storage?.getSync(key, fallback);
  return typeof value === 'string' ? value : fallback;
}

function readNumber(key: string, fallback: number): number {
  const value = storage?.getSync(key, fallback);
  return typeof value === 'number' ? value : fallback;
}

function readBoolean(key: string, fallback: boolean): boolean {
  const value = storage?.getSync(key, fallback);
  return typeof value === 'boolean' ? value : fallback;
}
