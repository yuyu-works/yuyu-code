// Yuyu Code's own session handover and slow-connection copy on HarmonyOS.
// Upstream sync replaces entry/src/main/ets/theme/*Strings.ets whole, so copy
// owned by Yuyu Code lives here and selects language by the same zh prefix rule.

import type { PendingConfigWait } from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

export function hostAppIssueText(language: string, issue: string): string {
  if (issue === 'suspended') {
    return isZh(language)
      ? '这台电脑的内存用光了，macOS 暂停了鱼鱼 Code 的窗口。到那台电脑上点「继续」，会话还在跑。'
      : 'That computer ran out of memory, so macOS paused the Yuyu Code window. Click “Resume” on that computer. Your session is still running.';
  }
  return isZh(language) ? '鱼鱼 Code 的窗口没有响应，会话还在跑' : 'The Yuyu Code window is not responding. Your session is still running.';
}

export function sideAnswerReadyText(language: string): string {
  return isZh(language) ? '侧聊有新回复' : 'New reply in side chat';
}

export function closeTerminalHint(language: string): string {
  return isZh(language)
    ? '关闭终端会停止其中正在运行的命令。'
    : 'Closing this terminal stops any command running in it.';
}

export function queuedForLaterText(language: string): string {
  return isZh(language)
    ? '消息已送达电脑。如果还在排队，可以在队列里点「立即发送」。'
    : 'The computer received your message. If it is still in the queue, tap “Send now” there.';
}

/** Banner title while a message handing the session to another agent is in flight. */
export function handingOverToText(language: string, agent: string): string {
  return isZh(language) ? `正在交给 ${agent}…` : `Handing over to ${agent}…`;
}

/** Secondary line shown on the handover banner after waiting several seconds for the host. */
export function slowConnectionWaitingText(language: string, computer: string): string {
  return isZh(language)
    ? `线路较慢，正在等 ${computer} 回应。`
    : `Slow connection. Waiting for ${computer} to answer.`;
}

/** Subtitle on a held message waiting for reconnection when it carries an agent switch. */
export function goesToWhenBackText(language: string, agent: string): string {
  return isZh(language) ? `恢复连接后交给 ${agent}` : `Goes to ${agent} when it is back`;
}

/** Subtitle on a normal held message waiting for reconnection. */
export function sendsWhenBackText(language: string): string {
  return isZh(language) ? '恢复连接后发送' : 'Sends when it is back';
}

export function denyBlockedText(language: string, reason: string): string {
  if (reason === 'denyOffline') {
    return isZh(language) ? '还没连上电脑，请在恢复连接后再拒绝并发送。'
      : 'Wait for the computer to reconnect, then try Deny and send again.';
  }
  if (reason === 'denyWaiting') {
    return isZh(language) ? '前面的消息还没发出，请稍后再拒绝并发送。'
      : 'Wait for earlier messages to go through, then try Deny and send again.';
  }
  return isZh(language) ? '原来的请求已变化或已处理，消息未发送。'
    : 'The request changed or was already answered. Your message was not sent.';
}

/** Status label for an in-flight send or disabled sending button. */
export function sendingStatusText(language: string): string {
  return isZh(language) ? '正在发送…' : 'Sending…';
}

/** Warning shown when a sent message is returned because the thread moved past its page. */
export function connectionDroppedUnansweredText(language: string, computer: string): string {
  return isZh(language)
    ? `${computer} 还没回应，连接就断了。再发之前，先看看对话里有没有这条。`
    : `The connection dropped before ${computer} answered. Check the conversation before you send this again.`;
}

/** Banner sentence shown above the composer while a permission mode switch waits to apply. */
export function modePendingBannerText(language: string, wait: PendingConfigWait, modeName: string): string {
  if (wait === 'restarting') {
    return isZh(language) ? `正在切换为${modeName}…` : `Switching to ${modeName}…`;
  }
  if (wait === 'background') {
    return isZh(language)
      ? `后台任务结束后将切换为${modeName}。`
      : `Switches to ${modeName} once background work ends.`;
  }
  return isZh(language)
    ? `本轮结束后将切换为${modeName}。`
    : `Switches to ${modeName} after this turn.`;
}

/** Short status hint shown beside a pending choice inside the permission mode menu. */
export function modePendingShortHintText(language: string, wait: PendingConfigWait): string {
  if (wait === 'restarting') {
    return isZh(language) ? '正在切换…' : 'Switching…';
  }
  if (wait === 'background') {
    return isZh(language) ? '后台任务结束后切换' : 'Switches after background work';
  }
  return isZh(language) ? '本轮结束后切换' : 'Switches after this turn';
}

/** Cancel action label on the pending permission mode switch banner. */
export function cancelModeSwitchText(language: string): string {
  return isZh(language) ? '取消' : 'Cancel';
}

export function sentMessagesText(language: string): string {
  return isZh(language) ? '发过的话' : 'Sent messages';
}

export function noSentMessagesText(language: string): string {
  return isZh(language) ? '这里还没有发过的话' : 'No sent messages here';
}

export function restoreDraftText(language: string): string {
  return isZh(language) ? '恢复草稿' : 'Restore draft';
}

export function modelRefreshFailedText(language: string): string {
  return isZh(language) ? '刷新模型失败，重新打开菜单可重试。' : 'Could not refresh models. Reopen to retry.';
}

export function workflowAttachmentHint(language: string): string {
  return isZh(language)
    ? '工作流只接受文字，请先移除附件。'
    : 'Workflows accept text only. Remove the attachments to start.';
}

export function noStartableWorkflows(language: string): string {
  return isZh(language) ? '这台电脑上没有可用的工作流。' : 'No workflows are available on this computer.';
}

export function workStallText(language: string, title: string, minutes: number, hostName?: string): string {
  const zh = isZh(language);
  const sentence = zh ? `{title} 还在运行，但已 ${minutes} 分钟没有动静`
    : `{title} is still running, with no activity for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const name = title || (zh ? '工作会话' : 'Work session');
  const host = hostName?.trim();
  return sentence.replace('{title}', () => host ? `${host} · ${name}` : name);
}

export function unnamedWorkAskText(language: string, ask: string, label: string): string {
  const zh = isZh(language);
  if (ask === 'plan') return zh ? '计划已就绪。' : 'A plan is ready.';
  if (ask === 'permission') {
    if (!label) return zh ? '需要你的批准。' : 'Approval needed.';
    return zh ? `需要你的批准：${label}` : `Approval needed: ${label}`;
  }
  if (ask === 'question') {
    if (!label) return zh ? '有问题要问你。' : 'A question awaits you.';
    return zh ? `向你提问：${label}` : `Question: ${label}`;
  }
  if (!label) return zh ? '需要你填写信息。' : 'Input needed.';
  return zh ? `需要你填写：${label}` : `Input needed: ${label}`;
}

export function unknownEventText(language: string): string {
  return isZh(language) ? '鱼鱼 Code 给这个会话发了一条消息' : 'Yuyu Code sent this session a message';
}
