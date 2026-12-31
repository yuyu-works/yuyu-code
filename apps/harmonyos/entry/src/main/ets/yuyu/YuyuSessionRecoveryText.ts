// Yuyu Code's own session failure recovery and worktree-gone copy on HarmonyOS.
// Upstream string tables in entry/src/main/ets/theme/*Strings.ets are replaced whole on sync,
// so copy that belongs to Yuyu Code lives here, picked by the same language rule.

import type { NoticeMcpServerActionKind } from '../../../../../yuyu_kit/src/main/ets/model/SessionFailureRecovery';
import { usageLimitsDurationName } from '../state/UsageLimitsFormat';

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** Bottom bar text when a bot_work session's worktree was removed cleanly and Retry recreates it. */
export function worktreeGoneCanRetryText(language: string): string {
  return isZh(language)
    ? '这个会话的工作树和分支已被删除。重试会在新工作树里重新执行这项任务。'
    : "This session's worktree and its branch were removed. Retry runs the request again in a new worktree.";
}

/** Bottom bar text when a session's worktree and branch were removed and cannot continue. */
export function worktreeGoneCannotContinueText(language: string): string {
  return isZh(language)
    ? '这个会话的工作树和分支已被删除，无法继续。'
    : "This session's worktree and its branch were removed, so it can't continue.";
}

export function worktreeGoneTitleText(language: string): string {
  return isZh(language) ? '原工作树和分支已删除' : 'Worktree and branch removed';
}

/** Above the composer: what the next message does once the worktree and its branch are gone. */
export function worktreeGoneNextMessageText(language: string): string {
  return isZh(language)
    ? '下一条消息会基于最新默认分支自动新建工作树继续'
    : 'Your next message creates a new worktree from the latest default branch';
}

export function archiveActionText(language: string): string {
  return isZh(language) ? '归档' : 'Archive';
}

export function noticeRetryText(language: string): string {
  return isZh(language) ? '重试' : 'Retry';
}

export function noticeRetryingText(language: string): string {
  return isZh(language) ? '正在重试…' : 'Retrying…';
}

export function noticeResumeText(language: string): string {
  return isZh(language) ? '继续' : 'Resume';
}

/** Prompt message sent via sessions.queue when resuming a cut turn. */
export function noticeContinuePromptText(language: string): string {
  return isZh(language) ? '继续' : 'Continue';
}

export function noticeSwitchAgentText(language: string): string {
  return isZh(language) ? '切换智能体' : 'Switch agent';
}

export function noticeRetryWithBackupText(language: string, agentName: string): string {
  return isZh(language) ? `使用 ${agentName} 重试` : `Retry with ${agentName}`;
}

export function noticeViewUsageText(language: string): string {
  return isZh(language) ? '查看用量' : 'View usage';
}

export function noticeCopyDetailsText(language: string): string {
  return isZh(language) ? '复制详情' : 'Copy details';
}

export function noticeCopiedText(language: string): string {
  return isZh(language) ? '已复制' : 'Copied';
}

export function noticeMcpServerActionText(kind: NoticeMcpServerActionKind, language: string): string {
  const zh = isZh(language);
  switch (kind) {
    case 'review-changes':
      return zh ? '查看改动' : 'Review changes';
    case 'fill-in':
      return zh ? '去填写' : 'Fill in';
    case 'sign-in':
      return zh ? '去登录' : 'Sign in';
    case 'open-server':
      return zh ? '打开服务器' : 'Open server';
  }
}

export function noticeMcpServerAccessibilityText(kind: NoticeMcpServerActionKind, language: string): string {
  const label = noticeMcpServerActionText(kind, language);
  if (kind === 'open-server') return label;
  return isZh(language) ? `${label}，打开服务器` : `${label}, open server`;
}

export function switchAgentSheetTitleText(language: string): string {
  return isZh(language) ? '切换智能体' : 'Switch agent';
}

export function switchAgentRetryFootText(language: string): string {
  return isZh(language)
    ? '立即使用所选智能体重试失败的这一轮'
    : 'Retries the failed turn immediately';
}

export function switchAgentNextMessageFootText(language: string): string {
  return isZh(language)
    ? '将从下一条消息开始接管此会话'
    : 'Takes over from your next message';
}

export function switchAgentLegacyQueueFootText(language: string): string {
  return isZh(language)
    ? '请先处理或清空已暂停的排队消息，或升级这台电脑上的鱼鱼 Code 后再重试。'
    : 'Handle or clear paused queued messages first, or update Yuyu Code on this computer before retrying.';
}

export function legacyPausedQueueRetryBlockedText(language: string): string {
  return isZh(language)
    ? '这台电脑上的鱼鱼 Code 重试后可能会自动发出已暂停的排队消息。请先处理或清空排队消息，或升级该电脑上的鱼鱼 Code。'
    : "This computer's Yuyu Code may send paused queued messages after a retry. Clear or handle the paused queue first, or update Yuyu Code on that computer.";
}

export function switchAgentNoAlternativeText(language: string): string {
  return isZh(language)
    ? '这台电脑上没有其他可用的智能体。'
    : 'No other agent is available on this computer.';
}

export function botWorkStartFailedTitleText(language: string, authRequired: boolean): string {
  if (authRequired) {
    return isZh(language) ? '需要登录' : 'Sign in required';
  }
  return isZh(language) ? '失败' : 'Failed';
}

export function sessionStoppedTitleText(language: string, agentName: string): string {
  return isZh(language) ? `${agentName} 已停止` : `${agentName} stopped`;
}

export function sessionCouldNotContinueText(language: string, agentName: string): string {
  return isZh(language)
    ? `${agentName} 无法继续此会话。`
    : `${agentName} could not continue this session.`;
}

export function sessionContinueNewConversationText(language: string): string {
  return isZh(language) ? '用新对话继续' : 'Continue in a new conversation';
}

export function sessionErrorDetailsText(language: string, expanded: boolean): string {
  if (expanded) {
    return isZh(language) ? '收起详情' : 'Hide details';
  }
  return isZh(language) ? '详情' : 'Details';
}

/**
 * What RateLimitCard's buttons do and when: "Retry with" runs the stopped turn now, a switched agent
 * waits for the next message. The desktop's words (`session.limitReached`) with the moment added.
 */
export function limitCardNoteText(
  language: string,
  canSwitchAgent: boolean,
  backupName: string,
  backupPercent: number | null,
): string {
  const zh = isZh(language);
  if (backupName.length > 0) {
    const left = backupPercent === null ? '' : (zh ? `（剩余 ${backupPercent}%）` : ` (${backupPercent}% left)`);
    return zh
      ? `检测到同模型可用账号 ${backupName}${left}，可以马上重试。换智能体的话，从你的下一条消息起接手。`
      : `Same-model account ${backupName} is ready${left} and can retry now. Another agent takes over from your next message.`;
  }
  if (canSwitchAgent) {
    return zh
      ? '可以换一个智能体在这个会话里继续，从你的下一条消息起接手。'
      : 'Another agent can carry on in this session from your next message.';
  }
  return zh
    ? '可等待限额重置，或打开用量查看各账号额度。'
    : 'Wait for the limit to reset, or view usage across your accounts.';
}

/** Localized window heading for RateLimitCard, including 5h, 7d, and quota pool stops. */
export function rateLimitWindowNameText(language: string, window: string, fallbackLabel: string): string {
  const zh = isZh(language);
  switch (window) {
    case 'five_hour':
    case '5h':
      return zh ? '5 小时' : '5-hour';
    case 'seven_day':
    case '7d':
    case 'weekly':
      return zh ? '每周' : 'Weekly';
    case 'monthly':
      return zh ? '每月' : 'Monthly';
    case 'annual':
      return zh ? '每年' : 'Annual';
    case 'quota':
      return zh ? '用量' : 'Usage';
    default:
      return usageLimitsDurationName(window, fallbackLabel, zh ? 'zh-CN' : 'en') ?? fallbackLabel;
  }
}
