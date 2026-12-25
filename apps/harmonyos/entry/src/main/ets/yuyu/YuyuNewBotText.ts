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

/** Re-confirmation dialog copy naming the newly selected home computer for a local full-access grant. */
export function reconfirmFullAccessGrantMessage(language: string, botName: string, targetLabel: string): string {
  const cleanBot = botName.trim();
  if (isZh(language)) {
    const subject = cleanBot.length > 0 ? `「${cleanBot}」` : '该 Bot';
    return `${subject}将可以在「${targetLabel}」里直接编辑文件并运行命令，不再逐次确认。`;
  }
  const subject = cleanBot.length > 0 ? cleanBot : 'This Bot';
  return `${subject} will be able to edit files and run commands in “${targetLabel}” without asking each step.`;
}

/** Re-confirmation dialog copy naming the newly selected home computer when default chat level is full access. */
export function reconfirmFullChatLevelMessage(language: string, botName: string, computerName: string): string {
  const cleanBot = botName.trim();
  if (isZh(language)) {
    const subject = cleanBot.length > 0 ? `「${cleanBot}」` : '该 Bot';
    return `在「${computerName}」的对话里，${subject}将可以直接编辑文件并运行命令，不再逐次确认。`;
  }
  const subject = cleanBot.length > 0 ? cleanBot : 'this Bot';
  return `In chats on “${computerName}”, ${subject} will be able to edit files and run commands without asking each step.`;
}

/** Biometric / device-lock verification prompt title when granting full access on NewBotPage. */
export function fullAccessVerifyPrompt(language: string): string {
  return isZh(language) ? '授予完全访问权限' : 'Grant full access';
}
