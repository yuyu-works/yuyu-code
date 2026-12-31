// Shared error wording, batch failure summary, and in-flight deduplication for Bot actions.
// Pure TypeScript so Node unit tests and ArkTS strict mode share the exact same implementation.

import { formatCount } from './CountWords';
import { classifyHostErrorDelivery, friendlyErrorWords } from './ErrorWords';

const EMPTY_ERROR_SENTINEL: string = '__kettu_bot_action_empty_error__';

export type BotActionKind =
  | 'unbind_owner'
  | 'pair_code'
  | 'group_decline'
  | 'group_join'
  | 'group_remove'
  | 'channel_enable'
  | 'channel_disable'
  | 'channel_disconnect'
  | 'channel_setting'
  | 'webhook_enable'
  | 'webhook_disable'
  | 'webhook_delete'
  | 'webhook_project'
  | 'webhook_save'
  | 'webhook_rotate'
  | 'bot_pause'
  | 'bot_resume'
  | 'bot_reset_chat'
  | 'bot_restore_chat'
  | 'bot_unarchive_tasks'
  | 'bot_archive_tasks'
  | 'bot_archive_done'
  | 'bot_retry_task'
  | 'bot_delete'
  | 'bot_keep_idle'
  | 'bot_reveal_file'
  | 'bot_answer_request'
  | 'bot_setting'
  | 'bot_routine_enable'
  | 'bot_routine_disable';

export type BotActionError = Object | null | undefined;

export interface BotActionRunResult {
  status: 'ok' | 'failed' | 'skipped';
  error?: BotActionError;
}

export interface BotBatchOutcome {
  skipped: boolean;
  total: number;
  succeeded: number;
  failed: number;
  firstError: BotActionError;
}

function isZhLanguage(language: string): boolean {
  return language === 'zh-CN' || language.startsWith('zh');
}

function ensureSentenceEnd(text: string, zh: boolean): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return '';
  const last = trimmed.charAt(trimmed.length - 1);
  if (last === '.' || last === '!' || last === '?' || last === '。' || last === '！' || last === '？') {
    return trimmed;
  }
  return zh ? `${trimmed}。` : `${trimmed}.`;
}

/** Stable deduplication key for pausing or resuming a Bot. */
export function botPauseActionKey(hostId: string, botId: string): string {
  return `bot:pause:${hostId}/${botId}`;
}

/** Stable deduplication key for restoring an archived Bot chat. */
export function botRestoreChatActionKey(hostId: string, botId: string, chatId: string): string {
  return `bot:restoreChat:${hostId}/${botId}/${chatId}`;
}

/** Stable deduplication key for unarchiving one or more Bot tasks. */
export function botUnarchiveTasksActionKey(hostId: string, requestIds: string[]): string {
  return `bot:unarchiveTasks:${hostId}/${requestIds.join(',')}`;
}

/**
 * Returns a concise localized lead sentence stating what did not happen (and the state that still holds)
 * when a Bot action fails.
 */
export function botActionFailedLead(
  kind: BotActionKind,
  language: string,
  detail: string = '',
  count: number = 1,
): string {
  const zh = isZhLanguage(language);
  switch (kind) {
    case 'unbind_owner':
      return zh ? '未能解除绑定，该账号仍保持配对。' : 'Could not unbind account; it is still paired.';
    case 'pair_code':
      return zh ? '未能生成配对码。' : 'Could not generate a pairing code.';
    case 'group_decline':
      return zh ? '未能拒绝该群聊请求。' : 'Group request was not declined.';
    case 'group_join':
      return zh ? 'Bot 未能加入该群聊。' : 'Bot did not join the group.';
    case 'group_remove':
      return zh ? '未能移除该群聊，目前仍保持加入状态。' : 'Group was not removed; it is still joined.';
    case 'channel_enable':
      return zh ? '渠道仍保持关闭。' : 'Channel is still off.';
    case 'channel_disable':
      return zh ? '渠道仍保持开启。' : 'Channel is still on.';
    case 'channel_disconnect':
      return zh ? '渠道仍保持连接。' : 'Channel is still connected.';
    case 'channel_setting':
      return zh ? '渠道设置未能保存。' : 'Channel setting did not save.';
    case 'webhook_enable':
      return zh ? 'Webhook 仍保持关闭。' : 'Webhook is still off.';
    case 'webhook_disable':
      return zh ? 'Webhook 仍保持开启。' : 'Webhook is still on.';
    case 'webhook_delete':
      return zh ? 'Webhook 未被删除。' : 'Webhook was not deleted.';
    case 'webhook_project':
      return zh ? '默认项目未能更改。' : 'Default project did not change.';
    case 'webhook_save':
      return zh ? 'Webhook 更改未能保存。' : 'Webhook changes did not save.';
    case 'webhook_rotate':
      return zh ? '密钥未能轮换。' : 'Secret was not rotated.';
    case 'bot_pause':
      return zh ? 'Bot 仍在运行。' : 'Bot is still running.';
    case 'bot_resume':
      return zh ? 'Bot 仍处于暂停状态。' : 'Bot is still paused.';
    case 'bot_reset_chat':
      return zh ? '默认对话未被重置。' : 'Default chat was not reset.';
    case 'bot_restore_chat':
      return zh ? '对话仍处于归档状态。' : 'Chat is still archived.';
    case 'bot_unarchive_tasks':
      return zh
        ? formatCount(count, '任务仍处于已忽略状态。', '{n} 个任务仍处于已忽略状态。')
        : formatCount(count, 'Task is still dismissed.', '{n} tasks are still dismissed.');
    case 'bot_archive_tasks':
      return zh
        ? formatCount(count, '任务未能忽略。', '{n} 个任务未能忽略。')
        : formatCount(count, 'Task was not dismissed.', '{n} tasks were not dismissed.');
    case 'bot_archive_done':
      return zh ? '已完成任务未能归档。' : 'Completed tasks were not archived.';
    case 'bot_retry_task':
      return zh ? '未能重试该任务。' : 'Could not retry task.';
    case 'bot_delete':
      return zh ? 'Bot 未被删除。' : 'Bot was not deleted.';
    case 'bot_keep_idle':
      return zh ? '闲置提醒未能忽略。' : 'Idle reminder was not dismissed.';
    case 'bot_reveal_file': {
      const target = detail.trim();
      if (target.length > 0) {
        return zh ? `无法在 ${target} 上显示该文件。` : `Could not show file on ${target}.`;
      }
      return zh ? '无法在电脑上显示该文件。' : 'Could not show file on computer.';
    }
    case 'bot_answer_request':
      return zh ? '回应未能发送。' : 'Answer was not sent.';
    case 'bot_setting':
      return zh ? '设置未能保存。' : 'Setting did not save.';
    case 'bot_routine_enable':
      return zh ? '定时任务仍保持关闭。' : 'Routine is still off.';
    case 'bot_routine_disable':
      return zh ? '定时任务仍保持开启。' : 'Routine is still on.';
  }
}

/**
 * Formats a localized failure message combining what did not happen with the localized error sentence
 * from `friendlyErrorWords` (never exposing raw error tokens).
 * When the failure is a timeout or a mid-flight disconnect, avoids asserting that the old state still
 * holds because the computer may have already applied the change.
 */
export function formatBotActionFailure(lead: string, error: BotActionError, language: string): string {
  const zh = isZhLanguage(language);
  const delivery = classifyHostErrorDelivery(error);
  if (delivery === 'uncertain_timeout') {
    return zh
      ? '未收到电脑确认（等待回应超时），这次操作可能已经生效。请先查看当前状态，再决定是否重试。'
      : 'No confirmation arrived from this computer (timed out). This action may have already taken effect. Check the current state before trying again.';
  }
  if (delivery === 'uncertain_disconnected') {
    return zh
      ? '未收到电脑确认（等待回应时连接中断），这次操作可能已经生效。请先查看当前状态，再决定是否重试。'
      : 'No confirmation arrived from this computer (connection dropped while waiting). This action may have already taken effect. Check the current state before trying again.';
  }
  const cleanLead = lead.trim();
  const reason = friendlyErrorWords(error, language, EMPTY_ERROR_SENTINEL).trim();
  if (cleanLead.length === 0) {
    if (reason.length === 0 || reason === EMPTY_ERROR_SENTINEL) {
      return zh ? '操作未能完成，请重试。' : 'Something went wrong. Try again.';
    }
    return reason;
  }
  const leadSentence = ensureSentenceEnd(cleanLead, zh);
  if (reason.length === 0 || reason === EMPTY_ERROR_SENTINEL) {
    return zh ? `${leadSentence}请重试。` : `${leadSentence} Try again.`;
  }
  if (reason.toLowerCase() === cleanLead.toLowerCase() || reason.toLowerCase() === leadSentence.toLowerCase()) {
    return leadSentence;
  }
  return zh ? `${leadSentence}${reason}` : `${leadSentence} ${reason}`;
}

/**
 * Formats one combined failure message when a batch of Bot actions (such as deleting or keeping
 * several idle Bots at once) partially or completely fails.
 */
export function formatBotBatchFailure(
  failedCount: number,
  oneLead: string,
  manyLead: string,
  firstError: BotActionError,
  language: string,
): string {
  if (failedCount <= 0) return '';
  const lead = formatCount(failedCount, oneLead, manyLead);
  return formatBotActionFailure(lead, firstError, language);
}

/** Localized singular/plural lead pair for batch deleting idle Bots. */
export function idleBotsDeleteBatchLeads(language: string): [string, string] {
  if (isZhLanguage(language)) {
    return ['1 个闲置 Bot 未能删除。', '{n} 个闲置 Bot 未能删除。'];
  }
  return ['1 idle Bot could not be deleted.', '{n} idle Bots could not be deleted.'];
}

/** Localized singular/plural lead pair for batch keeping/dismissing idle Bots. */
export function idleBotsKeepBatchLeads(language: string): [string, string] {
  if (isZhLanguage(language)) {
    return ['1 个闲置 Bot 的提醒未能忽略。', '{n} 个闲置 Bot 的提醒未能忽略。'];
  }
  return ['1 idle Bot reminder could not be dismissed.', '{n} idle Bot reminders could not be dismissed.'];
}

/**
 * Tracks in-flight Bot actions by key so a second tap while the first call is still running
 * does not send the action twice.
 */
export class ActionInFlightGate {
  private readonly activeCounts: Map<string, number> = new Map();
  private readonly queues: Map<string, Promise<void>> = new Map();
  private readonly queueTailKey: Map<string, string> = new Map();
  private readonly queueTailSeq: Map<string, number> = new Map();
  private nextQueueSeq: number = 0;

  isBusy(key: string): boolean {
    return (this.activeCounts.get(key) ?? 0) > 0;
  }

  tryStart(key: string): boolean {
    if (this.isBusy(key)) return false;
    this.activeCounts.set(key, 1);
    return true;
  }

  private incrementActive(key: string): void {
    this.activeCounts.set(key, (this.activeCounts.get(key) ?? 0) + 1);
  }

  finish(key: string): void {
    const count = this.activeCounts.get(key) ?? 0;
    if (count <= 1) {
      this.activeCounts.delete(key);
    } else {
      this.activeCounts.set(key, count - 1);
    }
  }

  async run(
    key: string,
    work: () => Promise<void>,
    onError: (error: BotActionError) => void,
    onChange?: () => void,
  ): Promise<BotActionRunResult> {
    if (!this.tryStart(key)) {
      return { status: 'skipped' };
    }
    onChange?.();
    try {
      await work();
      return { status: 'ok' };
    } catch (error) {
      const captured: BotActionError = error as BotActionError;
      onError(captured);
      return { status: 'failed', error: captured };
    } finally {
      this.finish(key);
      onChange?.();
    }
  }

  /**
   * Serializes mutations sharing `queueKey` one after another while deduplicating only consecutive
   * taps matching the queue's last unfinished `actionKey` (so A -> B -> A executes all three and
   * lands on A, while A -> A skips the duplicate and A -> B -> B skips the second B). `work` runs
   * only when its turn arrives, so it can build its payload from the latest state after earlier
   * queued updates finish. A failure in an earlier queued item reports its error without blocking
   * later queued items.
   */
  async runQueued(
    queueKey: string,
    actionKey: string,
    work: () => Promise<void>,
    onError: (error: BotActionError) => void,
    onChange?: () => void,
  ): Promise<BotActionRunResult> {
    if (this.queueTailKey.get(queueKey) === actionKey) {
      return { status: 'skipped' };
    }
    const seq = this.nextQueueSeq + 1;
    this.nextQueueSeq = seq;
    this.queueTailKey.set(queueKey, actionKey);
    this.queueTailSeq.set(queueKey, seq);
    this.incrementActive(actionKey);
    onChange?.();
    const prev = this.queues.get(queueKey);
    let result: BotActionRunResult = { status: 'ok' };
    const exec = async (): Promise<void> => {
      try {
        await work();
        result = { status: 'ok' };
      } catch (error) {
        const captured: BotActionError = error as BotActionError;
        onError(captured);
        result = { status: 'failed', error: captured };
      } finally {
        this.finish(actionKey);
        if (this.queueTailSeq.get(queueKey) === seq) {
          this.queueTailSeq.delete(queueKey);
          this.queueTailKey.delete(queueKey);
          this.queues.delete(queueKey);
        }
        onChange?.();
      }
    };
    const next: Promise<void> = prev !== undefined
      ? prev.catch((): void => {}).then(exec)
      : exec();
    if (this.queueTailSeq.get(queueKey) === seq) {
      this.queues.set(queueKey, next);
    }
    await next;
    return result;
  }

  async runBatch<T>(
    key: string,
    items: T[],
    work: (item: T) => Promise<void>,
    weightOf?: (item: T) => number,
    onChange?: () => void,
  ): Promise<BotBatchOutcome> {
    if (!this.tryStart(key)) {
      return { skipped: true, total: 0, succeeded: 0, failed: 0, firstError: undefined };
    }
    onChange?.();
    let total = 0;
    let succeeded = 0;
    let failed = 0;
    let firstError: BotActionError = undefined;
    try {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const weight = weightOf !== undefined ? Math.max(1, weightOf(item)) : 1;
        total += weight;
        try {
          await work(item);
          succeeded += weight;
        } catch (error) {
          if (failed === 0) firstError = error as BotActionError;
          failed += weight;
        }
      }
      return { skipped: false, total, succeeded, failed, firstError };
    } finally {
      this.finish(key);
      onChange?.();
    }
  }
}
