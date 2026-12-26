// Yuyu Code's own bilingual copy for NewBotPage notices and full-access re-confirmation.
// Upstream sync replaces entry/src/main/ets/theme/*Strings.ets verbatim, so Yuyu-only copy lives here.

import { visibleInlineText } from '../../../../../yuyu_kit/src/main/ets/model/PermissionTarget';

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** Notice shown when the selected home computer disappears and another is picked. */
export function homeComputerSwitchedText(language: string, fromName: string, toName: string): string {
  const safeFrom = visibleInlineText(fromName);
  const safeTo = visibleInlineText(toName);
  if (isZh(language)) {
    return `「${safeFrom}」已不可用，安家的电脑已换为「${safeTo}」。`;
  }
  return `“${safeFrom}” is no longer available. Home computer switched to “${safeTo}”.`;
}

/** Re-confirmation dialog copy naming the newly selected home computer for a local full-access grant. */
export function reconfirmFullAccessGrantMessage(language: string, botName: string, targetLabel: string): string {
  const cleanBot = visibleInlineText(botName.trim());
  const safeTarget = visibleInlineText(targetLabel);
  if (isZh(language)) {
    const subject = cleanBot.length > 0 ? `「${cleanBot}」` : '该 Bot';
    return `${subject}将可以在「${safeTarget}」里直接编辑文件并运行命令，不再逐次确认。`;
  }
  const subject = cleanBot.length > 0 ? cleanBot : 'This Bot';
  return `${subject} will be able to edit files and run commands in “${safeTarget}” without asking each step.`;
}

/** Re-confirmation dialog copy naming the newly selected home computer when default chat level is full access. */
export function reconfirmFullChatLevelMessage(language: string, botName: string, computerName: string): string {
  const cleanBot = visibleInlineText(botName.trim());
  const safeComputer = visibleInlineText(computerName);
  if (isZh(language)) {
    const subject = cleanBot.length > 0 ? `「${cleanBot}」` : '该 Bot';
    return `在「${safeComputer}」的对话里，${subject}将可以直接编辑文件并运行命令，不再逐次确认。`;
  }
  const subject = cleanBot.length > 0 ? cleanBot : 'this Bot';
  return `In chats on “${safeComputer}”, ${subject} will be able to edit files and run commands without asking each step.`;
}

/** Biometric / device-lock verification prompt title when granting full access on NewBotPage. */
export function fullAccessVerifyPrompt(language: string): string {
  return isZh(language) ? '授予完全访问权限' : 'Grant full access';
}

export function proposalErrorText(language: string, unavailable: boolean): string {
  if (unavailable) return isZh(language) ? '无法核实原来的建议，请重试。' : 'Could not check the original proposal. Try again.';
  return isZh(language) ? '这条建议已处理或内容有变，请回到原对话查看。' :
    'This proposal was handled or changed. Check the original conversation.';
}
