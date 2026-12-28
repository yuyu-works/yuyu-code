// Shared failure formatting and outcome helpers for user-triggered actions outside Bot screens.
// Reuses `formatBotActionFailure`, `formatBotBatchFailure`, and `ErrorWords` so error sentences
// match the rest of the app in both English and Chinese.

import { formatBotActionFailure, formatBotBatchFailure } from './BotActionFeedback';
import type { BotActionError } from './BotActionFeedback';
import { classifyHostErrorDelivery } from './ErrorWords';

export type AppActionKind =
  | 'host_notifications'
  | 'project_reorder'
  | 'project_archive'
  | 'session_mute'
  | 'session_unmute'
  | 'session_sort'
  | 'prompt_suggestions'
  | 'artifact_restore'
  | 'artifact_delete'
  | 'artifact_rename'
  | 'media_save_image'
  | 'media_save_video'
  | 'media_save_audio'
  | 'side_chat_clear'
  | 'side_chat_undo_clear'
  | 'side_chat_ask'
  | 'side_chat_stop'
  | 'overview_stop_job'
  | 'overview_run_routine'
  | 'overview_reopen_inbox'
  | 'diagnostics_start_recording'
  | 'diagnostics_stop_recording'
  | 'host_check_agent_updates'
  | 'host_reload_env'
  | 'host_memory_enable'
  | 'host_memory_disable'
  | 'host_check_plugin_updates'
  | 'host_measure_relays'
  | 'host_copy_shared_link';

export interface ActionResult {
  ok: boolean;
  error?: BotActionError;
}

export type MediaSaveResultStatus = 'saved' | 'cancelled' | 'failed';

export interface MediaSaveResult {
  status: MediaSaveResultStatus;
  error?: BotActionError;
}

export interface SheetSubmitResult {
  dismiss: boolean;
  errorMessage: string;
}

export interface BatchItemsOutcome<T> {
  succeeded: T[];
  failed: T[];
  firstError: BotActionError;
  failureMessage: string;
}

export interface SideChatUndoTransition {
  cleared: boolean;
  restartTimer: boolean;
  errorMessage: string;
}

interface CodedMediaError {
  code?: string | number;
  message?: string;
}

function isZhLanguage(language: string): boolean {
  return language === 'zh-CN' || language.startsWith('zh');
}

function normalizeToken(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function extractMediaCodeAndMessage(error: BotActionError): [string, string] {
  if (typeof error === 'string') {
    return ['', error.trim()];
  }
  if (error !== null && error !== undefined && typeof error === 'object') {
    const coded = error as CodedMediaError;
    const code = typeof coded.code === 'string'
      ? coded.code.trim()
      : (typeof coded.code === 'number' ? String(coded.code) : '');
    const message = typeof coded.message === 'string' ? coded.message.trim() : '';
    return [code, message];
  }
  return ['', ''];
}

function isHostOfflineToken(token: string): boolean {
  return token === 'offline' ||
    token === 'host_offline' ||
    token === 'host_is_offline' ||
    token === 'computer_is_offline' ||
    token === 'not_connected' ||
    token === 'unreachable' ||
    token === 'host_unreachable';
}

function deviceSaveSentenceForToken(token: string, zh: boolean): string | null {
  switch (token) {
    case 'permission_denied':
    case 'access_denied':
    case 'forbidden':
    case 'unauthorized':
    case 'eperm':
    case 'eacces':
    case '201':
    case '13900001':
    case '13900012':
      return zh
        ? '没有保存文件的权限，请检查权限后重试。'
        : 'Storage access was not allowed. Check app permissions and try again.';
    case 'no_space':
    case 'enospc':
    case 'disk_full':
    case '13900025':
      return zh
        ? '设备存储空间不足。'
        : 'Not enough storage space on this device.';
    case 'not_found':
    case 'enoent':
    case 'empty_media':
    case '13900002':
      return zh
        ? '媒体文件已不可用，请重新加载后再试。'
        : 'The media file is no longer available. Reload and try again.';
    case 'cancelled':
    case 'canceled':
    case 'aborted':
      return zh
        ? '操作在完成前已取消，如需继续请重试。'
        : 'The request was cancelled before it finished. Try again if you still need it.';
    case 'unavailable':
    case 'failed':
    case 'internal_error':
      return zh ? '请重试。' : 'Try again.';
    default:
      return null;
  }
}

/**
 * Returns a concise localized lead sentence stating what did not change when an action fails.
 */
export function appActionFailedLead(kind: AppActionKind, language: string): string {
  const zh = isZhLanguage(language);
  switch (kind) {
    case 'host_notifications':
      return zh ? '通知设置未能保存。' : 'Notification choices did not save.';
    case 'project_reorder':
      return zh ? '项目顺序未能更改。' : 'Project order did not change.';
    case 'project_archive':
      return zh ? '项目未能归档。' : 'Project was not archived.';
    case 'session_mute':
      return zh ? '该会话的通知仍保持开启。' : 'Session notifications are still on.';
    case 'session_unmute':
      return zh ? '该会话的通知仍处于静音状态。' : 'Session notifications are still muted.';
    case 'session_sort':
      return zh ? '会话排序未能更改。' : 'Session sort order did not change.';
    case 'prompt_suggestions':
      return zh ? '提示建议设置未能保存。' : 'Prompt suggestions setting did not save.';
    case 'artifact_restore':
      return zh ? '产物未能恢复。' : 'Artifact could not be restored.';
    case 'artifact_delete':
      return zh ? '产物未能移至废纸篓。' : 'Artifact was not moved to Trash.';
    case 'artifact_rename':
      return zh ? '产物未能重命名。' : 'Artifact was not renamed.';
    case 'media_save_image':
      return zh ? '无法保存图片。' : 'Could not save image.';
    case 'media_save_video':
      return zh ? '无法保存视频。' : 'Could not save video.';
    case 'media_save_audio':
      return zh ? '无法保存音频。' : 'Could not save audio.';
    case 'side_chat_clear':
      return zh ? '旁聊记录未能清空。' : 'Side chat was not cleared.';
    case 'side_chat_undo_clear':
      return zh ? '已清空的旁聊记录未能恢复。' : 'Cleared side chat was not restored.';
    case 'side_chat_ask':
      return zh ? '未能发送旁聊问题。' : 'Could not send side chat question.';
    case 'side_chat_stop':
      return zh ? '未能停止旁聊回答。' : 'Could not stop the side chat answer.';
    case 'overview_stop_job':
      return zh ? '未能停止正在运行的工作。' : 'Could not stop running work.';
    case 'overview_run_routine':
      return zh ? '定时任务未能启动。' : 'Routine did not start.';
    case 'overview_reopen_inbox':
      return zh ? '未能重新打开该条目。' : 'Item was not reopened.';
    case 'diagnostics_start_recording':
      return zh ? '未能开始录制诊断日志。' : 'Recording did not start.';
    case 'diagnostics_stop_recording':
      return zh ? '未能停止录制诊断日志。' : 'Recording did not stop.';
    case 'host_check_agent_updates':
      return zh ? '未能检查智能体更新。' : 'Could not check for agent updates.';
    case 'host_reload_env':
      return zh ? '未能重新加载环境。' : 'Could not reload environment.';
    case 'host_memory_enable':
      return zh ? '记忆功能仍保持关闭。' : 'Memory is still off.';
    case 'host_memory_disable':
      return zh ? '记忆功能仍保持开启。' : 'Memory is still on.';
    case 'host_check_plugin_updates':
      return zh ? '未能检查插件更新。' : 'Could not check for plugin updates.';
    case 'host_measure_relays':
      return zh ? '未能测速中继节点。' : 'Could not measure relays.';
    case 'host_copy_shared_link':
      return zh ? '未能获取分享链接。' : 'Could not get shared link.';
  }
}

/**
 * Formats a localized failure message for a host-backed user action using `formatBotActionFailure`.
 */
export function formatAppActionFailure(
  kind: AppActionKind,
  error: BotActionError,
  language: string,
): string {
  return formatBotActionFailure(appActionFailedLead(kind, language), error, language);
}

/** Localized singular/plural lead pair when restoring several deleted artifacts fails. */
export function artifactRestoreBatchLeads(language: string): [string, string] {
  if (isZhLanguage(language)) {
    return ['1 个产物未能恢复。', '{n} 个产物未能恢复。'];
  }
  return ['1 artifact could not be restored.', '{n} artifacts could not be restored.'];
}

/** Localized singular/plural lead pair when moving several artifacts to Trash fails. */
export function artifactDeleteBatchLeads(language: string): [string, string] {
  if (isZhLanguage(language)) {
    return ['1 个产物未能移至废纸篓。', '{n} 个产物未能移至废纸篓。'];
  }
  return ['1 artifact could not be moved to Trash.', '{n} artifacts could not be moved to Trash.'];
}

/**
 * Formats a failure when saving an image or video to device storage.
 * Attributes local storage/permission errors to the device rather than the computer,
 * while preserving host-connection wording if a host link error reaches here.
 */
export function formatMediaSaveFailure(
  mediaKind: 'image' | 'video' | 'audio',
  error: BotActionError,
  language: string,
): string {
  const kind: AppActionKind = mediaKind === 'video'
    ? 'media_save_video'
    : (mediaKind === 'audio' ? 'media_save_audio' : 'media_save_image');
  const lead = appActionFailedLead(kind, language);
  if (classifyHostErrorDelivery(error) !== 'definite') {
    return formatBotActionFailure(lead, error, language);
  }
  const extracted = extractMediaCodeAndMessage(error);
  const normCode = normalizeToken(extracted[0]);
  const message = extracted[1];
  const normMsg = normalizeToken(message);
  if (isHostOfflineToken(normMsg) || isHostOfflineToken(normCode)) {
    return formatBotActionFailure(lead, error, language);
  }

  const zh = isZhLanguage(language);
  if (normCode.length > 0) {
    const byCode = deviceSaveSentenceForToken(normCode, zh);
    if (byCode !== null) {
      return zh ? `${lead}${byCode}` : `${lead} ${byCode}`;
    }
  }
  if (message.length > 0) {
    const byMsg = deviceSaveSentenceForToken(normMsg, zh);
    if (byMsg !== null) {
      return zh ? `${lead}${byMsg}` : `${lead} ${byMsg}`;
    }
    return zh ? `${lead}${message}` : `${lead} ${message}`;
  }
  return zh ? `${lead}请重试。` : `${lead} Try again.`;
}

/**
 * Runs a sheet submit action, returning whether the sheet should close or stay open with an error.
 */
export async function runSheetSubmit(
  work: () => Promise<void>,
  kind: AppActionKind,
  language: string,
): Promise<SheetSubmitResult> {
  try {
    await work();
    return { dismiss: true, errorMessage: '' };
  } catch (error) {
    return {
      dismiss: false,
      errorMessage: formatAppActionFailure(kind, error as BotActionError, language),
    };
  }
}

/**
 * Runs a batch of artifact operations and produces one combined counted message when any fail,
 * returning the failed subset so callers can let the user retry only the items that failed.
 */
export async function runArtifactBatch<T>(
  items: T[],
  work: (item: T) => Promise<void>,
  leads: [string, string],
  language: string,
): Promise<BatchItemsOutcome<T>> {
  const succeeded: T[] = [];
  const failed: T[] = [];
  let firstError: BotActionError = undefined;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    try {
      await work(item);
      succeeded.push(item);
    } catch (error) {
      if (failed.length === 0) firstError = error as BotActionError;
      failed.push(item);
    }
  }
  const failureMessage = failed.length > 0
    ? formatBotBatchFailure(failed.length, leads[0], leads[1], firstError, language)
    : '';
  return { succeeded, failed, firstError, failureMessage };
}

/** Evaluates a side-chat clear attempt so Undo only appears after the clear succeeds. */
export function resolveSideChatClearOutcome(
  result: ActionResult,
  language: string,
): SideChatUndoTransition {
  if (result.ok) {
    return { cleared: true, restartTimer: true, errorMessage: '' };
  }
  return {
    cleared: false,
    restartTimer: false,
    errorMessage: formatAppActionFailure('side_chat_clear', result.error, language),
  };
}

/** Evaluates a side-chat Undo Clear attempt so Undo stays available on failure and can be retried. */
export function resolveSideChatUndoOutcome(
  result: ActionResult,
  language: string,
): SideChatUndoTransition {
  if (result.ok) {
    return { cleared: false, restartTimer: false, errorMessage: '' };
  }
  return {
    cleared: true,
    restartTimer: false,
    errorMessage: formatAppActionFailure('side_chat_undo_clear', result.error, language),
  };
}
