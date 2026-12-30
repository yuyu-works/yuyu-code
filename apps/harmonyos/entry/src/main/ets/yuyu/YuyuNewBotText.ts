// Yuyu Code's own bilingual copy for NewBotPage notices and full-access re-confirmation.
// Upstream sync replaces entry/src/main/ets/theme/*Strings.ets verbatim, so Yuyu-only copy lives here.

import { managedSshServerEndpoint } from '../../../../../yuyu_kit/src/main/ets/model/BotModelsV2';
import type { BotGrant, ManagedSshServer } from '../../../../../yuyu_kit/src/main/ets/model/BotModelsV2';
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

/** Label shown in Bot settings when chatLevel is unset and personal chats follow each agent's default. */
export function chatLevelFollowAgentText(language: string): string {
  return isZh(language) ? '跟随智能体默认' : 'Follow agent default';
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

export function proposalNotMarkedText(language: string): string {
  return isZh(language) ? 'Bot 已创建，原建议卡尚未标为已处理。' :
    'Bot created. The original suggestion was not marked as handled.';
}

export interface SshExecutionTarget {
  key: string;
  label: string;
}

// Server IDs are local to a computer. Bind consent to the real address, not the proposed label.
export function sshExecutionTarget(grant: BotGrant, servers: ManagedSshServer[]): SshExecutionTarget | undefined {
  if (grant.kind !== 'ssh' || grant.level !== 'exec') return undefined;
  const id = grant.serverId;
  const server = servers.find((item: ManagedSshServer): boolean => item.id === id && item.deletedAt === undefined);
  if (server === undefined || !server.host.trim()) return undefined;
  const name = server.name?.trim() || server.alias.trim() || id;
  return {
    key: JSON.stringify([id, name, server.host, String(server.port), server.username]),
    label: `${visibleInlineText(name)} (${visibleInlineText(managedSshServerEndpoint(server))})`,
  };
}

export function sshExecutionMessage(language: string, botName: string, home: string, targets: string[]): string {
  const bot = visibleInlineText(botName.trim());
  const computer = visibleInlineText(home);
  const servers = targets.join('\n');
  if (isZh(language)) {
    return `${bot ? '「' + bot + '」' : '该 Bot'}将可以从「${computer}」通过 SSH 在以下服务器上执行命令。\n${servers}`;
  }
  return `${bot || 'This Bot'} on “${computer}” will be able to run commands over SSH on:\n${servers}`;
}

export function sshExecutionAction(language: string): string {
  return isZh(language) ? '允许执行命令' : 'Allow running commands';
}

export function sshServerChangedText(language: string): string {
  return isZh(language) ? '无法核实 SSH 服务器的名称和地址，请重新选择。' :
    'Could not verify the SSH server name and address. Select the server again.';
}

export function botCreationUnknown(language: string, botName: string, home: string): string {
  const bot = visibleInlineText(botName);
  const computer = visibleInlineText(home);
  return isZh(language)
    ? `无法确认「${bot}」是否已创建。请先查看「${computer}」上的 Bot 列表，以免重复创建。`
    : `“${bot}” may already exist. Check the Bot list on “${computer}” before creating it again.`;
}

export function botHandleCannotBeClearedText(language: string): string {
  return isZh(language)
    ? '代号不能清空，保存不会移除已有代号。'
    : 'Handle cannot be cleared; saving keeps the existing handle.';
}
