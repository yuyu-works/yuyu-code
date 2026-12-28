// Scalable typography ramp matching Kettu's 7 mobile text sizes, bundled font families,
// and optional theme font family overrides. User text size is never overridden by themes.

export const TEXT_SCALE_STEPS: number[] = [0.85, 0.92, 1.0, 1.08, 1.16, 1.24, 1.32];

/** How far the text follows the system: `fontSizeMaxScale` in `AppScope/resources/base/profile/
 *  configuration.json`, which is as large as the last step above, the largest the pages are laid out for. */
export const MAX_SYSTEM_FONT_SCALE: number = 1.3;

/** The scale fp sizes are drawn at when the system asks for `systemScale`. */
export function followedFontScale(systemScale: number): number {
  return systemScale > 0 ? Math.min(systemScale, MAX_SYSTEM_FONT_SCALE) : 1;
}

// The scale the text is drawn at (`followedFontScale`), kept by EntryAbility. Numbers passed to
// fontSize render in fp, which this scale multiplies on top of.
let systemFontScale: number = 1;

// True while the text size follows the system (no size picked on Appearance). A pinned size is
// compensated for the fp scale so a fixed step renders at the same size whatever the system says.
let textSizePinned: boolean = false;

export function setSystemFontScale(scale: number): void {
  systemFontScale = scale > 0 ? scale : 1;
}

export function setTextSizePinned(pinned: boolean): void {
  textSizePinned = pinned;
}

export function scaledFont(baseFp: number, stepIndex: number): number {
  const clamped = Math.max(0, Math.min(TEXT_SCALE_STEPS.length - 1, stepIndex));
  const compensation = textSizePinned ? 1 / systemFontScale : 1;
  return Math.round(baseFp * TEXT_SCALE_STEPS[clamped] * compensation * 10) / 10;
}

/** The slider step nearest to the system scale, where the thumb sits while it follows the system. */
export function systemScaleStepIndex(scale: number = systemFontScale): number {
  let best = 0;
  for (let i = 1; i < TEXT_SCALE_STEPS.length; i++) {
    if (Math.abs(TEXT_SCALE_STEPS[i] - scale) < Math.abs(TEXT_SCALE_STEPS[best] - scale)) {
      best = i;
    }
  }
  return best;
}

// Bundled fonts (SIL OFL 1.1) registered in Index.aboutToAppear from rawfile/fonts.
export const SERIF_FONT_FAMILY: string = 'Frost UI Serif';
export const MONO_FONT_FAMILY: string = 'JetBrains Mono';
/** The serif for reading. The bundled one has no Chinese, so those characters go to a serif that does. */
export const READING_SERIF_FAMILIES: string =
  `${SERIF_FONT_FAMILY}, Noto Serif CJK SC, Source Han Serif SC, Noto Serif SC, serif`;

export type ReadingFontChoice = 'system' | 'serif' | 'mono';

export const YUYU_READING_FONT_KEY: string = 'kettu.readingFont';

let currentReadingFont: ReadingFontChoice = 'system';

// Optional active theme font family overrides (empty string = fall back to built-in role font).
let themeUiFont: string = '';
let themeProseFont: string = '';
let themeCodeFont: string = '';
let themeHeadingFont: string = '';

export function applyThemeFontFamilies(ui: string, prose: string, code: string, heading: string): void {
  themeUiFont = ui.trim();
  themeProseFont = prose.trim();
  themeCodeFont = code.trim();
  themeHeadingFont = heading.trim();
}

export function clearThemeFontFamilies(): void {
  themeUiFont = '';
  themeProseFont = '';
  themeCodeFont = '';
  themeHeadingFont = '';
}

export function normalizeReadingFontChoice(raw: string): ReadingFontChoice {
  if (raw === 'serif') return 'serif';
  if (raw === 'mono') return 'mono';
  return 'system';
}

export function setActiveReadingFont(choice: ReadingFontChoice): void {
  currentReadingFont = choice;
  try {
    AppStorage.setOrCreate(YUYU_READING_FONT_KEY, choice);
  } catch {
    // Ignore when called outside UI ability context (e.g. unit tests).
  }
}

export function activeReadingFont(): ReadingFontChoice {
  return currentReadingFont;
}

export function readingFontFamily(choice?: ReadingFontChoice): string {
  const effective = choice !== undefined ? choice : currentReadingFont;
  if (effective === 'serif') return READING_SERIF_FAMILIES;
  if (effective === 'mono') return MONO_FONT_FAMILY;
  return '';
}

/** Active UI font family: theme UI font when set, otherwise system default. */
export function themeUiFontFamily(): string {
  return themeUiFont;
}

/** Active heading font family: theme heading or UI font when set, otherwise system default. */
export function themeHeadingFontFamily(): string {
  if (themeHeadingFont.length > 0) return themeHeadingFont;
  return themeUiFont;
}

/** Active prose font family: the reading font the user picked, otherwise the theme's prose font. */
export function themeProseFontFamily(choice?: ReadingFontChoice): string {
  const picked = readingFontFamily(choice);
  return picked.length > 0 ? picked : themeProseFont;
}

/** Active monospace code font family: theme code font when set, otherwise bundled JetBrains Mono. */
export function themeCodeFontFamily(): string {
  if (themeCodeFont.length > 0) return themeCodeFont;
  return MONO_FONT_FAMILY;
}

export interface YuyuTextStyle {
  size: number;
  lineHeight: number;
}

export class YuyuType {
  static readonly body: YuyuTextStyle = { size: 16, lineHeight: 23 };
  static readonly facts: YuyuTextStyle = { size: 13, lineHeight: 18 };
  static readonly section: YuyuTextStyle = { size: 13.5, lineHeight: 18 };
  static readonly buttonSmall: YuyuTextStyle = { size: 13.5, lineHeight: 18 };
  static readonly button: YuyuTextStyle = { size: 15, lineHeight: 20 };
  static readonly tag: YuyuTextStyle = { size: 11, lineHeight: 14 };
  static readonly code: YuyuTextStyle = { size: 13, lineHeight: 19 };
}
