// Yuyu Code's own words for the Marketplace. Upstream's theme/*Strings.ets files are replaced verbatim
// on sync, so Yuyu-only keys live here.

/** Marks a long description shown in English for want of a translation. */
export function yuyuEnglishOriginal(language: string): string {
  return language.toLowerCase().startsWith('zh') ? 'EN 原文' : 'EN';
}
