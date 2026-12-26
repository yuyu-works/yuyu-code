// Pure TypeScript / ArkTS-strict copy helpers for HarmonyOS:
// server-originated notice titles, fixed permission option IDs, status/reason codes,
// page sharing failures, bot routine schedules, and unified host RPC error messages.

import { visibleText } from '../../../../../yuyu_kit/src/main/ets/model/PermissionTarget';
import { HostCallError } from '../state/HostSessions';

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

// ---------------------------------------------------------------------------
// S-02: Session turn_failed notice title localization
// ---------------------------------------------------------------------------

const KNOWN_TURN_FAILED_TITLES: ReadonlyArray<string> = [
  'The turn failed',
  '本轮对话失败',
  '这一轮失败了',
];

/** Mirrors desktop `localizeTurnFailedTitle` for host-baked generic turn failures. */
export function localizeTurnFailedTitle(
  title: string,
  severity: string | undefined,
  cause: string | undefined,
  after: string | undefined,
  language: string,
): string {
  const turnFailure = cause === 'turn_failed' || (cause === undefined && after !== undefined);
  if (severity === 'error' && turnFailure && KNOWN_TURN_FAILED_TITLES.includes(title.trim())) {
    return isZh(language) ? '本轮对话失败' : 'The turn failed';
  }
  return title;
}

/** Formats a session notice entry, re-localizing generic turn_failed titles while keeping details intact. */
export function formatNoticeEntryText(
  title: string | undefined,
  description: string | undefined,
  severity: string | undefined,
  cause: string | undefined,
  after: string | undefined,
  fallbackText: string | undefined,
  language: string,
): string {
  if (title !== undefined || description !== undefined) {
    const localizedTitle = title !== undefined && title.length > 0
      ? localizeTurnFailedTitle(title, severity, cause, after, language)
      : '';
    const desc = description ?? '';
    if (localizedTitle.length > 0 && desc.length > 0) {
      return `${localizedTitle}\n${desc}`;
    }
    return localizedTitle.length > 0 ? localizedTitle : desc;
  }
  return fallbackText ?? '';
}

// ---------------------------------------------------------------------------
// S-05: Fixed permission option ID mapping (Codex, Claude Code, Kettu synthetic)
// ---------------------------------------------------------------------------

const BOT_MCP_OPTION_ID = '__kettu_allow_bot_mcp__';
const GENERIC_ALLOW_ALWAYS_LABELS: ReadonlyArray<string> = [
  'always allow',
  'allow always',
  'always',
  '始终允许',
  '总是允许',
];
const GENERIC_REJECT_ALWAYS_LABELS: ReadonlyArray<string> = [
  'always deny',
  'deny always',
  'always reject',
  'reject always',
  '始终拒绝',
];
const SESSION_OPTION_IDS: ReadonlyArray<string> = [
  '__kettu_allow_session__',
  'allow_session',
  'allow_for_session',
  'allow_permissions_session',
  'kettu:allow-session',
];

/**
 * Localizes fixed protocol permission option IDs and standard kinds.
 * Preserves raw host labels for dynamic rule options and unknown IDs/kinds.
 */
export function resolvePermissionOptionLabel(
  optionId: string,
  kind: string | undefined,
  rawLabel: string,
  language: string,
): string {
  const zh = isZh(language);

  if (optionId === BOT_MCP_OPTION_ID) {
    return zh ? '对此 Bot 始终允许' : 'Always allow for this Bot';
  }
  if (optionId === '__kettu_allow_session__' ||
    (kind === 'allow_always' && SESSION_OPTION_IDS.includes(optionId)) ||
    optionId === 'allow_for_session' || optionId === 'allow_permissions_session') {
    return zh ? '本会话始终允许' : 'Always allow in this session';
  }

  if (kind === 'cancelled') {
    return zh ? '取消' : 'Cancel';
  }

  switch (optionId) {
    case 'allow_permissions_turn':
      return zh ? '这一轮内都允许' : 'Allow for this turn';
    case 'reject_permissions':
    case 'decline':
      return zh ? '拒绝，并继续' : 'Deny, and keep going';
    case 'cancel':
      return zh ? '拒绝，并说明该怎么做' : 'Deny, and say what to do instead';
    case 'dismiss':
      return zh ? '不作回答，直接关闭' : 'Dismiss without answering';
    case 'exit-plan-auto':
      return zh ? '自动' : 'Auto';
    case 'exit-plan-accept-edits':
      return zh ? '接受编辑' : 'Accept edits';
    case 'exit-plan-default':
      return zh ? '默认' : 'Default';
    case 'reject_always':
      return zh ? '始终拒绝' : 'Always deny';
    default:
      break;
  }

  if (kind === 'allow_once') {
    return zh ? '允许一次' : 'Allow once';
  }
  if (kind === 'allow_always') {
    const shown = visibleText(rawLabel);
    const trimmed = rawLabel.trim();
    const generic = trimmed.length === 0 || (
      shown === rawLabel && GENERIC_ALLOW_ALWAYS_LABELS.includes(trimmed.toLowerCase())
    );
    if (!generic) return shown;
    return zh ? '始终允许' : 'Always allow';
  }
  if (kind === 'reject_once') {
    return zh ? '拒绝' : 'Deny';
  }
  if (kind === 'reject_always') {
    const shown = visibleText(rawLabel);
    const trimmed = rawLabel.trim();
    const generic = trimmed.length === 0 || (
      shown === rawLabel && GENERIC_REJECT_ALWAYS_LABELS.includes(trimmed.toLowerCase())
    );
    if (!generic) return shown;
    return zh ? '始终拒绝' : 'Always deny';
  }
  return visibleText(rawLabel);
}

/** Localizes known exit-plan mode IDs; preserves raw host labels for any other plan option. */
export function resolvePlanOptionLabel(
  optionId: string,
  rawLabel: string,
  language: string,
): string {
  const zh = isZh(language);
  switch (optionId) {
    case 'exit-plan-auto':
      return zh ? '自动' : 'Auto';
    case 'exit-plan-accept-edits':
      return zh ? '接受编辑' : 'Accept edits';
    case 'exit-plan-default':
      return zh ? '默认' : 'Default';
    default:
      return rawLabel;
  }
}

// ---------------------------------------------------------------------------
// S-09: Short host-reported status & reason labels
// ---------------------------------------------------------------------------

/** Localizes known model request status values; unknown values pass through verbatim. */
export function modelRequestStatusLabel(status: string, language: string): string {
  const zh = isZh(language);
  const key = status.trim().toLowerCase();
  if (key === 'done' || key === 'completed') return zh ? '已完成' : 'Done';
  if (key === 'running' || key === 'streaming' || key === 'pending') return zh ? '运行中' : 'Running';
  if (key === 'failed' || key === 'error') return zh ? '失败' : 'Failed';
  if (key === 'cancelled' || key === 'canceled' || key === 'aborted') return zh ? '已取消' : 'Cancelled';
  if (key === 'stopped') return zh ? '已停止' : 'Stopped';
  return status;
}

/** Localizes known MCP terminal backup reasons (`src/shared/mcp-terminal.ts`); unknown reasons pass through. */
export function mcpBackupReasonLabel(reason: string, language: string): string {
  const zh = isZh(language);
  switch (reason) {
    case 'takeover': return zh ? '打开之前' : 'Before turning on';
    case 'update': return zh ? '更新之前' : 'Before an update';
    case 'apply': return zh ? '处理改动之前' : 'Before a review';
    case 'restore': return zh ? '恢复之前' : 'Before a restore';
    case 'off': return zh ? '关闭之前' : 'Before turning off';
    default: return reason;
  }
}

/** Formats an MCP terminal backup subtitle line (`<reason> · <n> servers`). */
export function mcpBackupSummaryText(reason: string, servers: number, language: string): string {
  const label = mcpBackupReasonLabel(reason, language);
  const count = isZh(language)
    ? `${servers} 个服务器`
    : (servers === 1 ? '1 server' : `${servers} servers`);
  return `${label} · ${count}`;
}

// ---------------------------------------------------------------------------
// S-10: Marketplace publish holdReason codes
// ---------------------------------------------------------------------------

/** Localizes the 5 structured `VersionHoldReason` codes; unknown codes pass through verbatim. */
export function marketHoldReasonLabel(reason: string, language: string): string {
  const zh = isZh(language);
  switch (reason) {
    case 'native_review':
      return zh ? '等待原生代码审核' : 'Waiting for native code review';
    case 'script_review':
      return zh ? '等待脚本审核' : 'Waiting for script review';
    case 'permission_review':
      return zh ? '等待权限审核' : 'Waiting for permission review';
    case 'scan_review':
      return zh ? '等待安全审核' : 'Waiting for safety review';
    case 'scan_error':
      return zh ? '安全扫描未完成，等待审核' : 'Safety scan could not finish; waiting for review';
    default:
      return reason;
  }
}

// ---------------------------------------------------------------------------
// S-11: Page Sharing 17 structured failure codes
// ---------------------------------------------------------------------------

/** Localizes all 17 Page Sharing failure codes (plus `failed`); returns null for unknown codes. */
export function sharingFailureCodeText(code: string, language: string): string | null {
  const zh = isZh(language);
  switch (code) {
    case 'network':
      return zh
        ? '无法连接分享服务。请检查网络后重试。'
        : 'The sharing service could not be reached. Check your connection and try again.';
    case 'signed_out':
      return zh
        ? '登录鱼鱼 Code 后才能发布。'
        : 'Sign in to Yuyu Code to publish.';
    case 'other_account':
      return zh
        ? '此页面是用另一个账号发布的。'
        : 'This page was published with another account.';
    case 'storage_full':
      return zh
        ? '你的鱼鱼 Code 云端存储已满。取消发布一个页面腾出空间后再试。'
        : 'Your Yuyu Code cloud storage is full. Unpublish a page to free space, then try again.';
    case 'page_too_large':
      return zh
        ? '此页面太大，无法发布到鱼鱼 Code。'
        : 'This page is too large to publish to Yuyu Code.';
    case 'taken_down':
      return zh
        ? '鱼鱼 Code 已下架此页面，不能再更新。取消发布可以腾出它占用的空间。'
        : 'Yuyu Code took this page down, so it can no longer be updated. Unpublish it to free its space.';
    case 'sharing_suspended':
      return zh
        ? '这个账号的页面分享已被停用，不能再发布，已有的页面也打不开。如有疑问，请写信到 yu@anzhiyu.com 申诉。'
        : 'Sharing was stopped for this account, so it cannot publish and its pages cannot be opened. If this is a mistake, write to yu@anzhiyu.com.';
    case 'sharing_disabled':
      return zh
        ? '页面分享暂未开放，请稍后再试。'
        : 'Page sharing is closed for now. Try again later.';
    case 'unsupported_file':
      return zh
        ? '页面里有不能分享的文件，比如安装包、可执行文件或压缩包。去掉后再发布。'
        : 'This page has a file that cannot be shared, such as an installer, a program or an archive. Remove it and publish again.';
    case 'rate_limited':
      return zh
        ? '短时间内发布次数太多。请过几分钟再试。'
        : 'Too many publishes in a short time. Try again in a few minutes.';
    case 'not_found':
      return zh
        ? '该页面已不在线上。请重新发布。'
        : 'The page is no longer online. Publish it again.';
    case 'invalid_token':
      return zh
        ? 'Cloudflare 拒绝了 API token。请在“设置 › 分享”中检查。'
        : 'Cloudflare refused the API token. Check it in Settings › Sharing.';
    case 'no_subdomain':
      return zh
        ? '该账号没有 workers.dev 子域名。请在 Cloudflare 控制台中选择一个。'
        : "The account has no workers.dev subdomain. Choose one in Cloudflare's dashboard.";
    case 'worker_limit':
      return zh
        ? '该账号已有 100 个 Worker，已达到套餐上限。请先取消发布一个。'
        : 'The account already has 100 Workers, the most its plan allows. Unpublish one first.';
    case 'no_account':
      return zh
        ? '请在“设置 › 分享”中连接 Cloudflare 账号。'
        : 'Connect a Cloudflare account in Settings › Sharing.';
    case 'encryption':
      return zh
        ? '系统无法加密 API token，因此没有保存。'
        : 'The system cannot encrypt the API token, so it was not saved.';
    case 'unavailable':
      return zh
        ? '电脑未响应。请稍后再试。'
        : 'The host did not answer. Try again in a moment.';
    case 'failed':
      return zh
        ? '出了点问题，请重试。'
        : 'Something went wrong. Try again.';
    default:
      return null;
  }
}

/** Formats a Page Sharing failure reason + optional server fallback message. */
export function formatSharingFailure(
  reason: string | undefined,
  fallbackMessage: string | undefined,
  language: string,
  genericFallback?: string,
): string {
  if (reason !== undefined && reason.length > 0) {
    const mapped = sharingFailureCodeText(reason, language);
    if (mapped !== null) return mapped;
  }
  if (fallbackMessage !== undefined && fallbackMessage.trim().length > 0) {
    const mappedFromMsg = sharingFailureCodeText(fallbackMessage.trim(), language);
    if (mappedFromMsg !== null) return mappedFromMsg;
    return fallbackMessage;
  }
  if (genericFallback !== undefined && genericFallback.length > 0) {
    return genericFallback;
  }
  if (reason !== undefined && reason.trim().length > 0) {
    return reason;
  }
  return isZh(language) ? '出了点问题，请重试。' : 'Something went wrong. Try again.';
}

function extractErrorField(error: unknown, key: string): string | undefined {
  if (error === null || error === undefined || typeof error !== 'object') return undefined;
  const rec = error as Record<string, unknown>;
  const val = rec[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

const GENERIC_UNAVAILABLE_MESSAGES: ReadonlyArray<string> = [
  '',
  'unavailable',
  'host request failed',
  'the agent host did not answer.',
  'the agent host did not answer',
  'the host did not answer.',
  'the host did not answer',
];

function isGenericUnavailableMessage(message: string | undefined): boolean {
  return GENERIC_UNAVAILABLE_MESSAGES.includes((message ?? '').trim().toLowerCase());
}

function mapSharingCode(
  code: string | undefined,
  message: string | undefined,
  language: string,
): string | null {
  if (code === undefined || code.length === 0) return null;
  if (code === 'unavailable' && !isGenericUnavailableMessage(message)) {
    return null;
  }
  return sharingFailureCodeText(code, language);
}

/** Formats an error caught from a Page Sharing RPC call. */
export function sharingErrorWords(
  error: unknown,
  language: string,
  genericFallback?: string,
  computerName?: string,
): string {
  if (error instanceof HostCallError) {
    const byReason = error.reason !== undefined ? sharingFailureCodeText(error.reason, language) : null;
    if (byReason !== null) return byReason;
    const byCode = mapSharingCode(error.code, error.textIn(language), language);
    if (byCode !== null) return byCode;
    const byMsg = sharingFailureCodeText(error.message.trim(), language);
    if (byMsg !== null) return byMsg;
    return rpcFailureWords(error, language, genericFallback, computerName);
  }
  const objReason = extractErrorField(error, 'reason');
  if (objReason !== undefined) {
    const byReason = sharingFailureCodeText(objReason, language);
    if (byReason !== null) return byReason;
  }
  const objCode = extractErrorField(error, 'code');
  const objMsg = error instanceof Error ? error.message : extractErrorField(error, 'message');
  if (objCode !== undefined) {
    const byCode = mapSharingCode(objCode, objMsg, language);
    if (byCode !== null) return byCode;
  }
  if (error instanceof Error) {
    const byMsg = sharingFailureCodeText(error.message.trim(), language);
    if (byMsg !== null) return byMsg;
  }
  return rpcFailureWords(error, language, genericFallback, computerName);
}

// ---------------------------------------------------------------------------
// S-12: Unified host RPC failure mapping
// ---------------------------------------------------------------------------

const DEFAULT_WIRE_ERROR_MESSAGE = 'Host request failed';

/** Formats a host RPC failure from explicit code/reason/message fields. */
export function formatRpcFailure(
  code: string | undefined,
  reason: string | undefined,
  message: string | undefined,
  language: string,
  fallback?: string,
  computerName?: string,
): string {
  const zh = isZh(language);
  const cleanCode = (code ?? '').trim().toLowerCase();
  const cleanReason = (reason ?? '').trim().toLowerCase();
  const cleanMessage = (message ?? '').trim();
  const lowerMessage = cleanMessage.toLowerCase();
  const hasComputer = computerName !== undefined && computerName.trim().length > 0;
  const host = hasComputer ? computerName!.trim() : '';

  if (cleanCode === 'report_build_failed') {
    if (cleanReason === 'too_large') {
      return zh ? '问题报告太大，请缩短时间范围或减少附加内容。'
        : 'The report is too large. Choose a shorter time range or include fewer details.';
    }
    if (cleanReason === 'failed') return zh ? '准备问题报告失败。' : 'Failed to prepare the report.';
  }
  if (cleanCode === 'offline' || lowerMessage === 'offline' || lowerMessage === 'host is offline') {
    if (hasComputer) {
      return zh
        ? `未连接到 ${host}，恢复连接后再试。`
        : `${host} isn't connected. Try again once it's back.`;
    }
    return zh ? '电脑已离线，恢复连接后再试。' : 'Computer is offline. Try again once it reconnects.';
  }
  // The connection rejects its waiting requests with these as plain messages.
  if (cleanCode === 'host_restarted' || lowerMessage === 'host_restarted' ||
    cleanCode === 'transport' || lowerMessage === 'transport') {
    if (hasComputer) {
      return zh
        ? `与 ${host} 的连接已断开，恢复后再试。`
        : `The connection to ${host} dropped. Try again once it's back.`;
    }
    return zh ? '连接已断开，恢复后再试。' : 'The connection dropped. Try again once it reconnects.';
  }
  if (cleanCode === 'timeout' || cleanReason === 'timeout' || lowerMessage === 'request timed out') {
    return zh ? '请求超时，请重试。' : 'The request timed out. Try again.';
  }
  if (lowerMessage === 'request cancelled') {
    return zh ? '请求已取消，请重试。' : 'The request was cancelled. Try again.';
  }
  if (cleanCode === 'unknown_method' || cleanCode === 'method_not_found') {
    if (hasComputer) {
      return zh
        ? `${host} 暂不支持此操作，请先更新该电脑上的鱼鱼 Code 后再试。`
        : `${host} can't do this yet. Update Yuyu Code on it, then try again.`;
    }
    return zh
      ? '此电脑暂不支持此操作，请先更新上面的鱼鱼 Code 后再试。'
      : "This computer can't do this yet. Update Yuyu Code on it, then try again.";
  }
  if (cleanCode === 'busy' && (cleanMessage.length === 0 || cleanMessage.toLowerCase() === 'busy')) {
    if (hasComputer) {
      return zh
        ? `${host} 当前正忙，请稍后再试。`
        : `${host} is busy with this right now. Try again in a moment.`;
    }
    return zh ? '电脑当前正忙，请稍后再试。' : 'This computer is busy right now. Try again in a moment.';
  }
  if (cleanCode === 'invalid_message') {
    if (hasComputer) {
      return zh
        ? `${host} 返回了无法解析的响应，更新两端鱼鱼 Code 可能会解决。`
        : `${host} sent an answer this device can't read. Updating Yuyu Code on both may fix it.`;
    }
    return zh
      ? '收到无法解析的响应，更新两端鱼鱼 Code 可能会解决。'
      : "Received an answer this device can't read. Updating Yuyu Code on both may fix it.";
  }
  if (cleanCode === 'not_found' && (cleanMessage.length === 0 || cleanMessage.toLowerCase() === 'not_found')) {
    return zh ? '未找到对应内容。' : 'That item could not be found.';
  }
  if ((cleanCode === 'restricted' || cleanCode === 'forbidden') &&
    (cleanMessage.length === 0 || cleanMessage.toLowerCase() === cleanCode)) {
    return zh ? '当前连接不允许此操作。' : 'This action is not allowed on this connection.';
  }

  const messageIsSnakeReason =
    (cleanReason.length > 0 && lowerMessage === cleanReason && /^[a-z][a-z0-9_]*$/.test(cleanReason)) ||
    (cleanCode.length > 0 && lowerMessage === cleanCode && /^[a-z][a-z0-9_]*$/.test(cleanCode));
  if (cleanMessage.length > 0 && cleanMessage !== DEFAULT_WIRE_ERROR_MESSAGE && !messageIsSnakeReason) {
    return cleanMessage;
  }
  if (fallback !== undefined && fallback.length > 0) {
    return fallback;
  }
  return zh ? '请求失败，请重试。' : 'Request failed. Try again.';
}

/** Formats any caught error from a host RPC call into user-facing localized copy. */
export function rpcFailureWords(
  error: unknown,
  language: string,
  fallback?: string,
  computerName?: string,
): string {
  if (error instanceof HostCallError) {
    return formatRpcFailure(error.code, error.reason, error.textIn(language), language, fallback, computerName);
  }
  if (error instanceof Error) {
    return formatRpcFailure(
      extractErrorField(error, 'code'),
      extractErrorField(error, 'reason'),
      error.message,
      language,
      fallback,
      computerName,
    );
  }
  if (typeof error === 'string') {
    return formatRpcFailure(undefined, undefined, error, language, fallback, computerName);
  }
  return formatRpcFailure(
    extractErrorField(error, 'code'),
    extractErrorField(error, 'reason'),
    extractErrorField(error, 'message'),
    language,
    fallback,
    computerName,
  );
}

export type HostSettingsLoadArea =
  | 'plugins'
  | 'pagePermissions'
  | 'allowedDevices'
  | 'notifications'
  | 'sharing'
  | 'sshServers'
  | 'providers';

/** Localized title stating which computer settings list could not be loaded. */
export function hostSettingsLoadFailedTitle(area: HostSettingsLoadArea, language: string): string {
  const zh = isZh(language);
  switch (area) {
    case 'plugins':
      return zh ? '未能读取插件列表' : 'Couldn’t load plugins';
    case 'pagePermissions':
      return zh ? '未能读取页面权限' : 'Couldn’t load page permissions';
    case 'allowedDevices':
      return zh ? '未能读取已允许的设备' : 'Couldn’t load allowed devices';
    case 'notifications':
      return zh ? '未能读取通知设置' : 'Couldn’t load notification settings';
    case 'sharing':
      return zh ? '未能读取分享设置' : 'Couldn’t load sharing settings';
    case 'sshServers':
      return zh ? '未能读取 SSH 服务器' : 'Couldn’t load SSH servers';
    case 'providers':
      return zh ? '未能读取模型服务商' : 'Couldn’t load model providers';
  }
}

export interface HostLoadFailure {
  kind: 'older' | 'failed';
  code: string;
  reason: string;
  message: string;
  callError: HostCallError | null;
}

/** Whether a host RPC error says the computer does not know this method, checked by error code only. */
export function isUnknownMethodError(error: unknown): boolean {
  const code = error instanceof HostCallError
    ? error.code
    : (extractErrorField(error, 'code') ?? '');
  const clean = code.trim().toLowerCase();
  return clean === 'unknown_method' || clean === 'method_not_found';
}

/** Classifies a computer settings load error into older-host (unsupported RPC code) vs general failure. */
export function classifyHostLoadFailure(error: unknown): HostLoadFailure {
  if (isUnknownMethodError(error)) {
    return {
      kind: 'older',
      code: error instanceof HostCallError ? error.code : (extractErrorField(error, 'code') ?? 'unknown_method'),
      reason: '',
      message: '',
      callError: error instanceof HostCallError ? error : null,
    };
  }
  if (error instanceof HostCallError) {
    return {
      kind: 'failed',
      code: error.code,
      reason: error.reason ?? '',
      message: error.hostText,
      callError: error,
    };
  }
  if (error instanceof Error) {
    return {
      kind: 'failed',
      code: extractErrorField(error, 'code') ?? '',
      reason: extractErrorField(error, 'reason') ?? '',
      message: error.message,
      callError: null,
    };
  }
  if (typeof error === 'string') {
    return {
      kind: 'failed',
      code: '',
      reason: '',
      message: error,
      callError: null,
    };
  }
  return {
    kind: 'failed',
    code: extractErrorField(error, 'code') ?? '',
    reason: extractErrorField(error, 'reason') ?? '',
    message: extractErrorField(error, 'message') ?? '',
    callError: null,
  };
}

/** Formats the user-facing reason for a classified computer settings load failure in the active language. */
export function hostLoadFailureReason(
  failure: HostLoadFailure,
  language: string,
  fallback?: string,
  computerName?: string,
): string {
  if (failure.callError !== null) {
    return rpcFailureWords(failure.callError, language, fallback, computerName);
  }
  return formatRpcFailure(
    failure.code.length > 0 ? failure.code : undefined,
    failure.reason.length > 0 ? failure.reason : undefined,
    failure.message.length > 0 ? failure.message : undefined,
    language,
    fallback,
    computerName,
  );
}

/** Formats the user-facing reason for a classified sharing load failure in the active language. */
export function sharingLoadFailureReason(
  failure: HostLoadFailure,
  language: string,
  fallback?: string,
  computerName?: string,
): string {
  if (failure.callError !== null) {
    return sharingErrorWords(failure.callError, language, fallback, computerName);
  }
  if (failure.reason.length > 0) {
    const byReason = sharingFailureCodeText(failure.reason, language);
    if (byReason !== null) return byReason;
  }
  if (failure.code.length > 0) {
    const byCode = mapSharingCode(failure.code, failure.message, language);
    if (byCode !== null) return byCode;
  }
  if (failure.message.trim().length > 0) {
    const byMsg = sharingFailureCodeText(failure.message.trim(), language);
    if (byMsg !== null) return byMsg;
  }
  return hostLoadFailureReason(failure, language, fallback, computerName);
}

// ---------------------------------------------------------------------------
// H-06: Bot workbench routine schedule summary
// ---------------------------------------------------------------------------

/** Formats a structured routine schedule for the active language, falling back when unknown. */
export function formatBotRoutineScheduleText(
  every: string | undefined,
  hours: number | undefined,
  hour: number | undefined,
  minute: number | undefined,
  fallback: string,
  language: string,
): string {
  if (every === undefined || every.length === 0) return fallback;
  const zh = isZh(language);
  const safeHour = Math.round(hour ?? 0);
  const safeMinute = Math.round(minute ?? 0);
  const hh = safeHour < 10 ? `0${safeHour}` : `${safeHour}`;
  const mm = safeMinute < 10 ? `0${safeMinute}` : `${safeMinute}`;
  if (every === 'hours') {
    const h = Math.round(hours ?? 1);
    return zh ? `每 ${h} 小时` : `Every ${h}h`;
  }
  if (every === 'day') return zh ? `每天 ${hh}:${mm}` : `Daily ${hh}:${mm}`;
  if (every === 'weekdays') return zh ? `工作日 ${hh}:${mm}` : `Weekdays ${hh}:${mm}`;
  if (every === 'week') return zh ? `每周 ${hh}:${mm}` : `Weekly ${hh}:${mm}`;
  if (every === 'month') return zh ? `每月 ${hh}:${mm}` : `Monthly ${hh}:${mm}`;
  return fallback.length > 0 ? fallback : every;
}
