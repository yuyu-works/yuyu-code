// Yuyu Code's own words for the Marketplace. Upstream's theme/*Strings.ets files are replaced verbatim
// on sync, so Yuyu-only keys live here.

/** Marks a long description shown in English for want of a translation. */
export function yuyuEnglishOriginal(language: string): string {
  return language.toLowerCase().startsWith('zh') ? 'EN 原文' : 'EN';
}

export function yuyuPluginUpdateChanged(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '更新已变更，请重新查看' : 'The update changed. Review it again.';
}

export function yuyuPluginUpdateOnComputer(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '请到电脑上更新' : 'Update on your computer';
}

// Plugin permission risk, auto-allowed actions, and bundled native program copy (ohos-gates).
export function yuyuPluginHighRisk(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '高风险' : 'High risk';
}

export function yuyuPluginAllowsHeading(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '装完后不再询问' : 'Allowed without asking';
}

export function yuyuPluginAllowsUnknown(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '未能解析的免询问项' : 'Unlisted auto-allowed action';
}

export function yuyuPluginAllowsFrom(items: string, language: string): string {
  return language.toLowerCase().startsWith('zh') ? `来自：${items}` : `From: ${items}`;
}

export function yuyuPluginNativeHeading(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '自带本机程序' : 'Bundled native program';
}

export function yuyuPluginNativeNote(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '包含会在电脑上直接运行的本机程序，不受脚本权限限制。'
    : 'Includes a native program that runs directly on your computer outside script permissions.';
}
