// Shared localized wording for connection, host, service, and protocol errors.
// Preserves specific human-readable messages returned by the host or remote service,
// translating only bare/internal error tokens (or empty-message coded errors) into
// clear EN/ZH sentences that name the right endpoint and say whether retrying helps.

interface CodedError {
  code?: string;
  message?: string;
  hostText?: string;
  textIn?: (language: string) => string;
}

export type ServiceErrorTarget = 'ssh' | 'mcp' | 'provider';

/** Whether a host error leaves the outcome uncertain because the request may have run before the link timed out or broke. */
export type HostErrorDeliveryOutcome = 'definite' | 'uncertain_timeout' | 'uncertain_disconnected';

function hostDeliveryOutcomeForToken(token: string): HostErrorDeliveryOutcome {
  switch (token) {
    case 'timeout':
    case 'timed_out':
    case 'request_timed_out':
    case 'request_timeout':
    case 'gateway_timeout':
    case 'deadline_exceeded':
    case 'host_response_timed_out':
      return 'uncertain_timeout';
    case 'host_restarted':
    case 'connection_reset':
    case 'connection_closed':
    case 'connection_lost':
    case 'disconnected':
    case 'closed':
      return 'uncertain_disconnected';
    default:
      return 'definite';
  }
}

function isZh(language: string): boolean {
  return language === 'zh-CN' || language.startsWith('zh');
}

function normalizeToken(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function extractCodeAndMessage(error: unknown, language?: string): [string, string] {
  if (typeof error === 'string') {
    return ['', error.trim()];
  }
  if (error !== null && typeof error === 'object') {
    const coded = error as CodedError;
    const code = typeof coded.code === 'string' ? coded.code.trim() : '';
    let message = typeof coded.message === 'string' ? coded.message.trim() : '';
    if (typeof coded.textIn === 'function' && language !== undefined) {
      message = coded.textIn(language).trim();
    } else if (typeof coded.hostText === 'string') {
      message = coded.hostText.trim();
    }
    return [code, message];
  }
  return ['', ''];
}

function isUnknownMethodMessage(message: string): boolean {
  return /^(?:unknown|unexpected)\s+method\b/i.test(message);
}

function isGenericPlaceholderMessage(message: string): boolean {
  return normalizeToken(message) === 'host_request_failed';
}

function isLinkPrefixToken(token: string): boolean {
  switch (token) {
    case 'offline':
    case 'host_offline':
    case 'not_connected':
    case 'unreachable':
    case 'host_unreachable':
    case 'host_restarted':
    case 'connection_reset':
    case 'connection_closed':
    case 'connection_lost':
    case 'disconnected':
    case 'timeout':
    case 'timed_out':
    case 'request_timed_out':
    case 'request_timeout':
    case 'gateway_timeout':
    case 'deadline_exceeded':
    case 'network_error':
    case 'network_failed':
    case 'fetch_failed':
      return true;
    default:
      return false;
  }
}

function isHostLinkOnlyToken(token: string): boolean {
  switch (token) {
    case 'offline':
    case 'host_is_offline':
    case 'host_offline':
    case 'computer_is_offline':
    case 'not_connected':
    case 'host_unreachable':
    case 'host_restarted':
    case 'invalid_message':
    case 'malformed_response':
    case 'bad_response':
    case 'unknown_method':
    case 'method_not_found':
    case 'host_response_timed_out':
      return true;
    default:
      return false;
  }
}

function isHostLinkOnlyPrefix(token: string): boolean {
  return token === 'offline' || token === 'host_offline' || token === 'host_restarted';
}

function isServiceLinkPrefixToken(token: string): boolean {
  return token === 'timeout' || token === 'timed_out' || token === 'unreachable' ||
    token === 'network_error' || token === 'network_failed' || token === 'fetch_failed';
}

function colonPrefixWithoutSpaces(message: string): string {
  const idx = message.indexOf(':');
  if (idx <= 0) return '';
  const prefix = message.slice(0, idx).trim();
  if (prefix.length === 0 || /\s/.test(prefix)) return '';
  return prefix;
}

function sentenceForHostToken(token: string, zh: boolean): string | null {
  switch (token) {
    case 'offline':
    case 'host_is_offline':
    case 'host_offline':
    case 'computer_is_offline':
    case 'not_connected':
    case 'unreachable':
    case 'host_unreachable':
      return zh
        ? '这台电脑未连接，请等它重新上线后再试。'
        : 'This computer is not connected. Try again once it is back online.';

    case 'host_restarted':
    case 'connection_reset':
    case 'connection_closed':
    case 'connection_lost':
    case 'disconnected':
    case 'closed':
      return zh
        ? '等待回应时与这台电脑的连接中断了，请重试。'
        : 'The connection to this computer broke while waiting for an answer. Try again.';

    case 'timeout':
    case 'timed_out':
    case 'request_timed_out':
    case 'request_timeout':
    case 'gateway_timeout':
    case 'deadline_exceeded':
    case 'host_response_timed_out':
      return zh
        ? '这台电脑长时间没有回应，请重试。'
        : 'This computer took too long to answer. Try again.';

    case 'unavailable':
    case 'host_unavailable':
    case 'service_unavailable':
    case 'temporarily_unavailable':
      return zh
        ? '这台电脑暂时无法处理这个请求，请稍后再试。'
        : 'This computer is temporarily unavailable. Try again in a moment.';

    case 'invalid_message':
    case 'malformed_response':
    case 'bad_response':
      return zh
        ? '这台电脑返回的内容无法读取，请重试。'
        : 'The answer from this computer could not be read. Try again.';

    case 'unknown_method':
    case 'method_not_found':
    case 'unsupported':
    case 'not_supported':
    case 'not_implemented':
      return zh
        ? '这台电脑上的 鱼鱼 Code 版本过旧，不支持此操作；请先更新电脑端，重试无效。'
        : 'This computer needs a newer version of Yuyu Code for this action. Trying again will not help until it updates.';

    case 'unauthorized':
    case 'unauthenticated':
    case 'forbidden':
    case 'permission_denied':
    case 'access_denied':
      return zh
        ? '这台电脑拒绝了这项操作；调整权限前重试无效。'
        : 'This computer did not allow that action. Trying again will not help unless permissions change.';

    case 'cancelled':
    case 'canceled':
    case 'aborted':
      return zh
        ? '操作在完成前已取消，如需继续请重试。'
        : 'The request was cancelled before it finished. Try again if you still need it.';

    case 'network_error':
    case 'network_failed':
    case 'fetch_failed':
      return zh
        ? '网络连接出现问题，请检查网络后重试。'
        : 'A network problem interrupted the request. Check your connection and try again.';

    case 'not_found':
      return zh
        ? '这台电脑上已找不到对应内容，刷新后再试。'
        : 'This computer could not find that item. Refresh and try again.';

    case 'internal':
    case 'internal_error':
    case 'server_error':
    case 'request_failed':
    case 'failed':
      return zh
        ? '这台电脑处理请求时出错，请重试。'
        : 'This computer hit an error handling the request. Try again.';

    case 'invalid_params':
    case 'bad_request':
      return zh
        ? '这台电脑拒绝了这次请求的参数，刷新后再试。'
        : 'This computer rejected the request details. Refresh and try again.';

    case 'conflict':
    case 'busy':
      return zh
        ? '这台电脑正忙或状态已变化，请稍后再试。'
        : 'This computer is busy or the state changed. Try again in a moment.';

    case 'rate_limited':
    case 'too_many_requests':
      return zh
        ? '请求过于频繁，请稍后再试。'
        : 'Too many requests at once. Try again in a moment.';

    default:
      return null;
  }
}

function sentenceForServiceToken(token: string, target: ServiceErrorTarget, zh: boolean): string | null {
  const subjectZh = target === 'ssh' ? 'SSH 服务器' : (target === 'provider' ? '供应商' : '服务器');
  const subjectEn = target === 'ssh' ? 'The SSH server' : (target === 'provider' ? 'The provider' : 'The server');
  const subjectLowerEn = target === 'ssh' ? 'the SSH server' : (target === 'provider' ? 'the provider' : 'the server');

  switch (token) {
    case 'timeout':
    case 'timed_out':
    case 'request_timed_out':
    case 'request_timeout':
    case 'gateway_timeout':
    case 'deadline_exceeded':
      return zh
        ? `${subjectZh}没有回应，请重试。`
        : `${subjectEn} took too long to answer. Try again.`;

    case 'unreachable':
      return zh
        ? `无法连接到${subjectZh}，请检查地址和网络后重试。`
        : `Could not reach ${subjectLowerEn}. Check the address and connection, then try again.`;

    case 'unauthorized':
    case 'unauthenticated':
    case 'forbidden':
    case 'permission_denied':
    case 'access_denied':
      if (target === 'provider') {
        return zh
          ? '供应商拒绝了请求，请检查 API 密钥或权限后再试。'
          : 'The provider rejected the request. Check your API key or permissions and try again.';
      }
      return zh
        ? `${subjectZh}拒绝了访问，请检查凭据或权限后再试。`
        : `${subjectEn} rejected the request. Check your credentials or permissions and try again.`;

    case 'unavailable':
    case 'service_unavailable':
    case 'temporarily_unavailable':
      return zh
        ? `${subjectZh}暂时不可用，请稍后再试。`
        : `${subjectEn} is temporarily unavailable. Try again in a moment.`;

    case 'cancelled':
    case 'canceled':
    case 'aborted':
      return zh
        ? '操作在完成前已取消，如需继续请重试。'
        : 'The request was cancelled before it finished. Try again if you still need it.';

    case 'network_error':
    case 'network_failed':
    case 'fetch_failed':
      return zh
        ? '网络连接出现问题，请检查网络后重试。'
        : 'A network problem interrupted the request. Check your connection and try again.';

    default:
      return null;
  }
}

function sentenceForCloudflareReason(token: string, zh: boolean): string | null {
  switch (token) {
    case 'invalid_token':
      return zh
        ? 'Cloudflare API Token 无效或缺少权限，请检查后重试。'
        : 'The Cloudflare API token is invalid or lacks permission. Check the token and try again.';
    case 'no_subdomain':
      return zh
        ? '这个 Cloudflare 账号尚未启用 workers.dev 子域名。'
        : 'This Cloudflare account has no workers.dev subdomain.';
    case 'worker_limit':
      return zh
        ? '这个 Cloudflare 账号的 Workers 数量已达上限。'
        : 'This Cloudflare account has reached its Workers limit.';
    case 'network':
    case 'network_error':
    case 'unreachable':
      return zh
        ? '无法连接 Cloudflare，请检查网络后重试。'
        : 'Could not reach Cloudflare. Check your connection and try again.';
    case 'rate_limited':
      return zh
        ? 'Cloudflare 请求过于频繁，请稍后再试。'
        : 'Cloudflare rate-limited the request. Try again in a moment.';
    case 'unavailable':
    case 'service_unavailable':
      return zh
        ? 'Cloudflare 暂时不可用，请稍后再试。'
        : 'Cloudflare is temporarily unavailable. Try again in a moment.';
    case 'timeout':
    case 'timed_out':
      return zh
        ? 'Cloudflare 没有及时回应，请重试。'
        : 'Cloudflare took too long to answer. Try again.';
    case 'unauthorized':
    case 'forbidden':
      return zh
        ? 'Cloudflare 拒绝了访问，请检查 API Token 权限后再试。'
        : 'Cloudflare rejected the request. Check the API token permissions and try again.';
    case 'encryption':
      return zh
        ? '这台电脑无法加密保存该 Token。'
        : 'This computer cannot encrypt the token.';
    case 'signed_out':
      return zh
        ? '请先在电脑上登录 鱼鱼 Code 账号。'
        : 'Sign in to Yuyu Code on this computer first.';
    case 'not_found':
      return zh
        ? '在 Cloudflare 上未找到对应的账号或资源。'
        : 'The requested Cloudflare account or resource was not found.';
    case 'failed':
      return zh
        ? '连接 Cloudflare 失败，请重试。'
        : 'Could not connect to Cloudflare. Try again.';
    default:
      return null;
  }
}

/**
 * Classifies whether a host-RPC error happened after the request may have already reached the computer
 * (timeout or mid-flight disconnect), versus a definite refusal or pre-send offline failure.
 * Reuses the exact same code/message normalization as `friendlyErrorWords`.
 */
export function classifyHostErrorDelivery(error: unknown): HostErrorDeliveryOutcome {
  const extracted = extractCodeAndMessage(error);
  const code = extracted[0];
  const message = extracted[1];
  const normCode = normalizeToken(code);

  if (normCode === 'unknown_method' || normCode === 'method_not_found' || isUnknownMethodMessage(message)) {
    return 'definite';
  }

  if (message.length > 0 && !isGenericPlaceholderMessage(message)) {
    const byMsg = hostDeliveryOutcomeForToken(normalizeToken(message));
    if (byMsg !== 'definite') return byMsg;
    const prefix = colonPrefixWithoutSpaces(message);
    if (prefix.length > 0) {
      const normPrefix = normalizeToken(prefix);
      if (isLinkPrefixToken(normPrefix)) {
        const byPrefix = hostDeliveryOutcomeForToken(normPrefix);
        if (byPrefix !== 'definite') return byPrefix;
      }
    }
  }

  if (normCode.length > 0) {
    return hostDeliveryOutcomeForToken(normCode);
  }

  return 'definite';
}

/**
 * Turns a caught host-RPC error or raw error string into a clear localized sentence.
 * Readable messages from the host (e.g. missing gh CLI, sign-in required, Permission denied: /a/b)
 * pass through untouched regardless of `error.code`. Only bare tokens, link-token prefixes
 * (`timeout: 15000ms`), `unknown_method`, or empty-message coded errors are translated.
 */
export function friendlyErrorWords(error: unknown, language: string, fallback: string = ''): string {
  const zh = isZh(language);
  const extracted = extractCodeAndMessage(error, language);
  const code = extracted[0];
  const message = extracted[1];
  const normCode = normalizeToken(code);

  if (normCode === 'unknown_method' || normCode === 'method_not_found' || isUnknownMethodMessage(message)) {
    return sentenceForHostToken('unknown_method', zh) ?? message;
  }

  if (message.length > 0 && !isGenericPlaceholderMessage(message)) {
    const byMsg = sentenceForHostToken(normalizeToken(message), zh);
    if (byMsg !== null) return byMsg;
    const prefix = colonPrefixWithoutSpaces(message);
    if (prefix.length > 0) {
      const normPrefix = normalizeToken(prefix);
      if (isLinkPrefixToken(normPrefix)) {
        const byPrefix = sentenceForHostToken(normPrefix, zh);
        if (byPrefix !== null) return byPrefix;
      }
    }
    return message;
  }

  if (normCode.length > 0) {
    const byCode = sentenceForHostToken(normCode, zh);
    if (byCode !== null) return byCode;
  }

  if (message.length > 0 && !isGenericPlaceholderMessage(message)) return message;
  if (fallback.length > 0) return fallback;
  return zh ? '操作未能完成，请重试。' : 'Something went wrong. Try again.';
}

/**
 * Translates errors for remote services reached through the host (SSH servers, MCP servers,
 * model providers). Keeps computer-link errors (`offline`, `host_restarted`, `unknown_method`)
 * attributed to the computer, preserves readable messages from the host/service as-is, and
 * attributes bare service tokens (`timeout`, `unreachable`, `unauthorized`, `unavailable`) to
 * the target service instead of this computer.
 */
export function friendlyServiceErrorWords(
  error: unknown,
  language: string,
  target: ServiceErrorTarget,
  fallback: string = '',
): string {
  const zh = isZh(language);
  const extracted = extractCodeAndMessage(error, language);
  const code = extracted[0];
  const message = extracted[1];
  const normCode = normalizeToken(code);

  if (normCode === 'unknown_method' || normCode === 'method_not_found' || isUnknownMethodMessage(message)) {
    return sentenceForHostToken('unknown_method', zh) ?? message;
  }

  if (message.length > 0 && !isGenericPlaceholderMessage(message)) {
    const normMsg = normalizeToken(message);
    if (isHostLinkOnlyToken(normMsg)) {
      const byHost = sentenceForHostToken(normMsg, zh);
      if (byHost !== null) return byHost;
    }
    const byService = sentenceForServiceToken(normMsg, target, zh);
    if (byService !== null) return byService;
    const prefix = colonPrefixWithoutSpaces(message);
    if (prefix.length > 0) {
      const normPrefix = normalizeToken(prefix);
      if (isHostLinkOnlyPrefix(normPrefix)) {
        const byHostPrefix = sentenceForHostToken(normPrefix, zh);
        if (byHostPrefix !== null) return byHostPrefix;
      }
      if (isServiceLinkPrefixToken(normPrefix)) {
        const byServicePrefix = sentenceForServiceToken(normPrefix, target, zh);
        if (byServicePrefix !== null) return byServicePrefix;
      }
    }
    return message;
  }

  if (normCode.length > 0) {
    if (isHostLinkOnlyToken(normCode)) {
      const byHostCode = sentenceForHostToken(normCode, zh);
      if (byHostCode !== null) return byHostCode;
    }
    const byServiceCode = sentenceForServiceToken(normCode, target, zh);
    if (byServiceCode !== null) return byServiceCode;
  }

  if (message.length > 0 && !isGenericPlaceholderMessage(message)) return message;
  if (fallback.length > 0) return fallback;
  return zh ? '操作未能完成，请重试。' : 'Something went wrong. Try again.';
}

/**
 * Formats Cloudflare sharing connection failures without blaming this computer.
 * Preserves a readable `failedMessage` from the host and translates bare Cloudflare reason codes.
 */
export function cloudflareFailureWords(
  failedMessage: string | undefined,
  failedReason: string | undefined,
  language: string,
): string {
  const zh = isZh(language);
  const msg = (failedMessage ?? '').trim();
  if (msg.length > 0) {
    const byMsg = sentenceForCloudflareReason(normalizeToken(msg), zh);
    return byMsg ?? msg;
  }
  const reason = (failedReason ?? '').trim();
  if (reason.length > 0) {
    const byReason = sentenceForCloudflareReason(normalizeToken(reason), zh);
    if (byReason !== null) return byReason;
    return reason;
  }
  return zh ? '连接 Cloudflare 失败，请重试。' : 'Could not connect to Cloudflare. Try again.';
}

/**
 * Case-sensitive translator for global toast messages (`showAppToast`).
 * Only replaces exact internal link/RPC error tokens (`host_restarted`, `timeout`, `offline`,
 * `Host is offline`, `unknown_method`, `invalid_message`) so normal UI status/success toasts
 * like "Cancelled", "Closed", "Offline", or "Disconnected" are never rewritten.
 */
export function friendlyToastErrorWords(message: string, language: string): string {
  const raw = message.trim();
  if (raw.length === 0) return '';
  const zh = isZh(language);

  switch (raw) {
    case 'offline':
    case 'Host is offline':
    case 'host_offline':
      return sentenceForHostToken('offline', zh) ?? message;
    case 'host_restarted':
      return sentenceForHostToken('host_restarted', zh) ?? message;
    case 'timeout':
      return sentenceForHostToken('timeout', zh) ?? message;
    case 'unknown_method':
    case 'method_not_found':
      return sentenceForHostToken('unknown_method', zh) ?? message;
    case 'invalid_message':
      return sentenceForHostToken('invalid_message', zh) ?? message;
    case 'Host request failed':
      return zh ? '请求失败，请重试。' : 'Request failed. Try again.';
    default:
      break;
  }

  if (raw.startsWith('Unknown method "')) {
    return sentenceForHostToken('unknown_method', zh) ?? message;
  }

  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    const prefix = raw.slice(0, colonIdx);
    if (prefix === 'timeout' || prefix === 'host_restarted' || prefix === 'offline') {
      return sentenceForHostToken(prefix, zh) ?? message;
    }
  }

  return message;
}
