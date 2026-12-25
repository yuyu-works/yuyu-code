// Yuyu Code's own bilingual copy for NewBotPage notices and full-access re-confirmation.
// Upstream sync replaces entry/src/main/ets/theme/*Strings.ets verbatim, so Yuyu-only copy lives here.

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** Notice shown when the selected home computer goes offline or disappears and another is picked. */
export function homeComputerSwitchedText(language: string, fromName: string, toName: string): string {
  if (isZh(language)) {
    return `「${fromName}」已不可用，安家的电脑已换为「${toName}」。`;
  }
  return `“${fromName}” is no longer available. Home computer switched to “${toName}”.`;
}
