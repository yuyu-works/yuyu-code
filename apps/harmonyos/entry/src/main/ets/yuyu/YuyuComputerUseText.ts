// What the Computer use page says about who uses the computer, and about how its two buttons went.

import type { ComputerUser, ComputerUseReading } from './YuyuComputerUse';
import { rpcFailureWords } from './YuyuServerCopy';

function isChinese(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

function reasonWords(error: unknown, language: string): string {
  return rpcFailureWords(error, language, isChinese(language) ? '请再试一次。' : 'Try again.');
}

function userLine(user: ComputerUser, language: string): string {
  if (isChinese(language)) {
    if (user.app.length === 0) return `「${user.title}」正在控制这台电脑。`;
    return user.heldByYou
      ? `${user.app} 现在由你操作，「${user.title}」在等你交还。`
      : `「${user.title}」正在控制 ${user.app}。`;
  }
  if (user.app.length === 0) return `“${user.title}” is using this computer.`;
  return user.heldByYou
    ? `You have ${user.app}. “${user.title}” waits for you to hand it back.`
    : `“${user.title}” is using ${user.app}.`;
}

/** The line under the buttons: who uses the computer, or why the buttons are off. */
export function computerUseLine(reading: ComputerUseReading, language: string): string {
  const zh = isChinese(language);
  switch (reading.state) {
    case 'inUse':
      return reading.users.map((user: ComputerUser): string => userLine(user, language)).join('\n');
    case 'idle':
      return zh
        ? '这台电脑上没有会话在控制它。关掉上面的开关会停下所有控制，包括来自其他电脑的。'
        : 'No session on this computer is using it. Turning off the switch above stops every use, also from other computers.';
    case 'unknown':
      return zh
        ? `没能确认谁在控制这台电脑：${reasonWords(reading.failure, language)}`
        : `Could not check who is using this computer: ${reasonWords(reading.failure, language)}`;
    default:
      return zh ? '正在查看谁在控制这台电脑…' : 'Checking who is using this computer…';
  }
}

/** `stopped` is false when no session was using the computer. */
export function computerStopDoneText(stopped: boolean, language: string): string {
  if (isChinese(language)) return stopped ? '已停止控制' : '没有会话在控制这台电脑';
  return stopped ? 'Stopped using the computer' : 'No session is using this computer';
}

export function computerStopFailedText(error: unknown, language: string): string {
  const reason = reasonWords(error, language);
  return isChinese(language) ? `控制可能还没停下：${reason}` : `Computer use may not have stopped: ${reason}`;
}

/** `handedBack` is false when the agent had control already. */
export function computerHandBackDoneText(handedBack: boolean, language: string): string {
  if (isChinese(language)) return handedBack ? '已交还控制权' : '控制权已经在智能体手里';
  return handedBack ? 'Control handed back' : 'The agent already has control';
}

export function computerHandBackFailedText(error: unknown, language: string): string {
  const reason = reasonWords(error, language);
  return isChinese(language) ? `控制权可能还没交还：${reason}` : `Control may not be handed back yet: ${reason}`;
}
