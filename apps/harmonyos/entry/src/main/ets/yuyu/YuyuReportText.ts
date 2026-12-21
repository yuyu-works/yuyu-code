// Yuyu Code's own problem-report copy on HarmonyOS. Upstream string tables are overwritten on
// sync, so copy that is ours alone lives here, picked by the same language rule.

import { HostCallError } from '../state/HostSessions';
import { ReportNotSubmittedError } from '../state/LiveSessions';
import { rpcFailureWords } from './YuyuServerCopy';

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
    return trimmed;
  }
  return reportQuotaFallbackText(language);
}

/** Formats a report submission error for display, localizing report_quota_exceeded failures. */
export function formatReportSubmitError(err: unknown, language: string, fallback: string): string {
  if (err instanceof ReportNotSubmittedError) {
    if (err.reason === REPORT_QUOTA_EXCEEDED_REASON) {
      return reportQuotaMessageText(err.serverMessage, language);
    }
    return rpcFailureWords(err, language, fallback);
  }
  if (err instanceof HostCallError && err.reason === REPORT_QUOTA_EXCEEDED_REASON) {
    return reportQuotaFallbackText(language);
  }
  if (err instanceof Error && err.message.trim() === REPORT_QUOTA_EXCEEDED_REASON) {
    return reportQuotaFallbackText(language);
  }
  return rpcFailureWords(err, language, fallback);
}
