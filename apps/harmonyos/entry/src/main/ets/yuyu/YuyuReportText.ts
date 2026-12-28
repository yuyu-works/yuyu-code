// Yuyu Code's own problem-report copy on HarmonyOS. Upstream string tables are overwritten on
// sync, so copy that is ours alone lives here, picked by the same language rule.

import { HostCallError } from '../state/HostSessions';
import { ReportNotSubmittedError } from '../state/LiveSessions';
import { AccountError, safeReportText } from '../../../../../yuyu_kit/src/main/ets/index';

export const REPORT_QUOTA_EXCEEDED_REASON: string = 'report_quota_exceeded';

/** Fallback copy shown when report submission hits the account storage quota without server copy. */
export function reportQuotaFallbackText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '问题报告和回复附件共用的空间不足。请到官网的「我的账号 › 反馈」删除不再需要的报告后重试。'
    : 'There’s not enough space for reports and reply attachments. Delete old reports under My account › Feedback on the website, then try again.';
}

/** Prefers localized server copy for report_quota_exceeded, falling back by app language. */
export function reportQuotaMessageText(serverMessage: string | undefined, language: string): string {
  const trimmed = serverMessage !== undefined ? serverMessage.trim() : '';
  if (trimmed.length > 0 && trimmed !== REPORT_QUOTA_EXCEEDED_REASON) {
    return safeReportText(trimmed).slice(0, 500);
  }
  return reportQuotaFallbackText(language);
}

/** Formats a report submission error for display, localizing report_quota_exceeded failures. */
export function formatReportSubmitError(err: unknown, language: string, fallback: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  const code = err instanceof AccountError ? err.code : err instanceof ReportNotSubmittedError ? err.reason :
    err instanceof HostCallError ? err.reason ?? err.code : err instanceof Error ? err.message.trim() : '';
  if (code === 'Request cancelled' || code === 'host_restarted' || code === 'Request timed out') {
    return zh ? '没收到电脑的提交结果，不确定有没有送到。请先到官网的「我的账号 › 反馈」核对。' :
      'The computer report may have arrived. Check My account › Feedback on the website first.';
  }
  if (code === REPORT_QUOTA_EXCEEDED_REASON) {
    return reportQuotaMessageText(err instanceof ReportNotSubmittedError ? err.serverMessage : undefined, language);
  }
  if (code === 'report_too_large' || code === 'too_large') {
    return zh ? '报告过大，请减少附件后重试。' : 'Report too large. Remove attachments and try again.';
  }
  if (code === 'reports_full') return zh ? '报告服务空间已满，请稍后再试。' : 'Report storage is full. Try again later.';
  if (code === 'rate_limited') return zh ? '发送过于频繁，请稍后再试。' : 'Too many reports. Try again later.';
  if (code === 'invalid_request') return zh ? '报告格式不正确，请重新生成。' : 'Invalid report. Prepare it again.';
  if (code === 'network' || code === 'offline') {
    return zh ? '网络不可用。可以先保存，联网后重试。' : 'Network unavailable. Save now or retry when connected.';
  }
  return fallback;
}
export interface PhoneReportWords {
  phoneRange: string;
  computerRange: string;
  computerClock: string;
  draftComputer: string;
  previewAgain: string;
  phoneOnly: string;
  phone: string;
  computer: string;
  log: string;
  logUnavailable: string;
  localOnly: string;
  computerLog: string;
  agent: string;
  error: string;
  draft: string;
  use: string;
  dismiss: string;
  noDraft: string;
  shots: string;
  add: string;
  inspect: string;
  cover: string;
  checked: string;
  remove: string;
  maskFailed: string;
  photoFailed: string;
  photoTooLarge: string;
  review: string;
  prepare: string;
  hostFailed: string;
  tooLong: string;
  save: string;
  saved: string;
  saveFailed: string;
  retry: string;
  uncertain: string;
  assistant: string;
  assistantHint: string;
  feedbackChecked: string;
  receipt: string;
  partial: string;
  previousPairing: string;
  keepReference: string;
  removeReference: string;
  changed: string;
  destination: string;
}

const EN_REPORT: PhoneReportWords = {
  phoneRange: 'Phone log time range',
  computerRange: 'Computer log time range',
  computerClock: 'The computer uses its own clock when preparing the preview.',
  draftComputer: 'Choose a computer to draft with',
  previewAgain: 'The connection or lock state changed. Preview the report again before sending.',
  phoneOnly: 'Phone only',
  phone: 'Phone ZIP',
  computer: 'Computer bundle (not in the phone ZIP)',
  log: 'Phone connection log from this run',
  logUnavailable: 'No phone events available for this time range.',
  localOnly: 'Upload unavailable. You can still save the phone ZIP here.',
  computerLog: 'Include logs from {host}. Previewing sends the filtered description to this computer.',
  agent: 'The agent on {host} will use its diagnostics and any error pasted below. Your description and photos stay on this phone during drafting.',
  error: 'Optional error text for the agent',
  draft: 'Draft with {host}',
  use: 'Append draft',
  dismiss: 'Dismiss',
  noDraft: 'No draft available. Keep writing or try again.',
  shots: 'Screenshots',
  add: 'Add photos',
  inspect: 'Open each image to check for secrets. Text filtering cannot hide words in images.',
  cover: 'Tap a line to cover it. Remove this image if any secrets remain.',
  checked: 'Image safe to include',
  remove: 'Remove',
  maskFailed: 'The edit failed. The image was removed for your privacy.',
  photoFailed: 'Could not read or edit this screenshot. Try again or remove it.',
  photoTooLarge: 'This screenshot is too large. Crop it or choose a smaller image.',
  review: 'Check every image before preparing the report.',
  prepare: 'Preview report',
  hostFailed: 'Could not prepare computer logs. Retry or turn them off.',
  tooLong: 'Shorten the description to leave room for the computer reference.',
  save: 'Save phone ZIP',
  saved: 'Phone ZIP saved',
  saveFailed: 'Could not save the phone ZIP. Check available space and try again.',
  retry: 'Retry phone upload',
  uncertain: 'The phone report may have arrived. Check My account › Feedback on the website before deciding whether to resend it. Unchecking this box does not withdraw earlier consent. For reports already received, you can stop AI processing there.',
  assistant: 'Allow AI help for this report',
  assistantHint: 'Third-party AI can use this report’s text, app version and platform to find duplicates, reply and investigate. It can’t read attachments, diagnostic bundles, screenshots or past messages. Technical details may become a public issue without personal information. View replies or stop AI at any time on the website under My account › Feedback. Stopping won’t remove published details.',
  feedbackChecked: 'I checked my feedback list',
  receipt: 'Computer reference',
  partial: 'Computer report received. Resending will upload only the phone ZIP.',
  previousPairing: 'These logs came from the previous pairing with {host}.',
  keepReference: 'Keep reference',
  removeReference: 'Remove reference',
  changed: 'The account or server changed. Reopen the report to start again.',
  destination: 'Send to the Yuyu Code account service',
};

const ZH_REPORT: PhoneReportWords = {
  phoneRange: '手机日志时段',
  computerRange: '电脑日志时段',
  computerClock: '预览时按电脑当地时间取日志。',
  draftComputer: '选择帮你起草的电脑',
  previewAgain: '连接或锁定状态有变，请重新预览后再发送。',
  phoneOnly: '仅手机',
  phone: '手机压缩包',
  computer: '电脑包（不在手机压缩包内）',
  log: '本次运行的手机连接日志',
  logUnavailable: '所选时段暂无可用的手机日志。',
  localOnly: '当前不能上传，仍可保存手机压缩包。',
  computerLog: '附上「{host}」的日志。预览时会把脱敏后的说明发给这台电脑。',
  agent: '「{host}」上的智能体会根据电脑诊断和下方粘贴的报错起草。起草时不会发送手机上的说明和截图。',
  error: '可选，粘贴给智能体的报错文字',
  draft: '让「{host}」帮写',
  use: '追加草稿',
  dismiss: '忽略',
  noDraft: '未能生成草稿，可以继续写或重试。',
  shots: '截图',
  add: '添加图片',
  inspect: '请逐张放大检查。文字脱敏无法遮住截图里的秘密。',
  cover: '点按要遮住的行。如果仍有敏感信息，请移除这张图。',
  checked: '确认这张图可以附上',
  remove: '移除',
  maskFailed: '遮挡失败，已移除这张截图。',
  photoFailed: '无法读取或处理截图，请重试或移除。',
  photoTooLarge: '截图太大，请裁剪后重试或选择更小的图片。',
  review: '请先逐张检查截图再生成报告。',
  prepare: '预览报告',
  hostFailed: '未能准备电脑日志，请重试或取消附带电脑日志。',
  tooLong: '请缩短说明，为电脑报告编号留出空间。',
  save: '保存手机压缩包',
  saved: '已保存手机压缩包',
  saveFailed: '未能保存手机压缩包，请检查剩余空间后重试。',
  retry: '重试发送手机包',
  uncertain: '没收到手机报告编号，不确定有没有送到。请先到官网的「我的账号 › 反馈」核对，再决定是否重发。取消勾选不会撤回之前的授权。已收到的报告可以在官网停止 AI 处理。',
  assistant: '允许 AI 协助处理本次报告',
  assistantHint: '第三方 AI 可用本次报告的文字、应用版本和平台查重、回复和排查问题。它无法读取附件、诊断包和截图，也不会查看以前的消息。去除个人信息后的技术描述可能会整理成公开议题。可随时在官网「我的账号 › 反馈」查看回复或停止 AI 处理，已公开的内容不会自动删除。',
  feedbackChecked: '已核对反馈列表',
  receipt: '电脑报告编号',
  partial: '电脑包已收到。再次发送时只会上传手机包。',
  previousPairing: '这份日志来自上一次配对的 {host}。',
  keepReference: '保留关联',
  removeReference: '取消关联',
  changed: '账号或服务器已更换，请重新打开报告。',
  destination: '发送到鱼鱼 Code 账号服务',
};

export function phoneReportWords(language: string): PhoneReportWords {
  return language.toLowerCase().startsWith('zh') ? ZH_REPORT : EN_REPORT;
}

export interface ExitReportWords {
  title: string;
  unread: string;
  about: string;
  crash: string;
  script: string;
  freeze: string;
  exit: string;
  reopened: string;
  version: string;
  back: string;
  remove: string;
  confirm: string;
  cancel: string;
  storage: string;
  sending: string;
  failed: string;
}

const EXIT_EN: ExitReportWords = {
  title: 'Unsent reports',
  unread: 'New',
  about: 'Drafts stay on this phone for 7 days. Nothing is uploaded automatically.',
  crash: 'App crash', script: 'Script error', freeze: 'App freeze',
  exit: 'Time of exit', reopened: 'Detected on reopening', version: 'App version on reopening',
  back: 'Back to drafts', remove: 'Delete draft', confirm: 'Confirm deletion', cancel: 'Cancel',
  storage: 'Could not update this draft. Reopen Help and try again.',
  sending: 'Sending report…',
  failed: 'Could not send this report.',
};

const EXIT_ZH: ExitReportWords = {
  title: '尚未提交的报告',
  unread: '未读',
  about: '草稿在这台手机上保留 7 天，不会自动上传。',
  crash: '应用崩溃', script: '脚本出错', freeze: '应用卡死',
  exit: '退出时间', reopened: '重新打开时发现', version: '重新打开时的应用版本',
  back: '返回草稿列表', remove: '删除草稿', confirm: '确认删除', cancel: '取消',
  storage: '无法更新这份草稿，请重新打开帮助后再试。',
  sending: '正在发送报告…',
  failed: '未能发送报告。',
};

export function exitReportWords(language: string): ExitReportWords {
  return language.toLowerCase().startsWith('zh') ? EXIT_ZH : EXIT_EN;
}
