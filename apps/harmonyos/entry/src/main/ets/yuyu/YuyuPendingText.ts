// Yuyu Code's own pending-button and slow-connection copy on HarmonyOS.
// Upstream string tables under entry/src/main/ets/theme/*Strings.ets are synced whole,
// so copy added for HarmonyOS pending actions and slow-line notices lives here.

function isChinese(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

/** Full slow-connection banner shown while a user action waits for a slow host. */
export function slowConnectionBannerText(computer: string, language: string): string {
  const name = computer.trim();
  if (isChinese(language)) {
    return name.length > 0
      ? `线路较慢，正在等 ${name} 回应…`
      : '线路较慢，正在等电脑回应…';
  }
  return name.length > 0
    ? `Slow connection. Waiting for ${name}…`
    : 'Slow connection. Waiting for computer…';
}

/** Compact slow-connection badge for tight rows such as the composer tray footer. */
export function slowConnectionShortText(language: string): string {
  return isChinese(language) ? '线路较慢' : 'Slow connection';
}

/** Toast shown when an in-flight button action times out and restores its button. */
export function pendingActionTimeoutText(language: string): string {
  return isChinese(language)
    ? '请求超时，请重试。'
    : 'Request timed out. Please try again.';
}

/** Generic fallback toast shown when a button action fails without a specific host message. */
export function pendingActionFailedText(language: string): string {
  return isChinese(language)
    ? '操作失败，请重试。'
    : 'Action failed. Please try again.';
}

/** Toast shown when an in-flight button action fails because the connection dropped. */
export function pendingActionDisconnectedText(language: string): string {
  return isChinese(language)
    ? '连接已断开，恢复后再试。'
    : 'The connection dropped. Try again once it reconnects.';
}

/** Status text shown on a card whose answer is still on its way to the host. */
export function pendingSendingText(language: string): string {
  return isChinese(language) ? '正在发送…' : 'Sending…';
}

/** Formats an action error into user-facing text, distinguishing timeout from host/transport errors. */
export function pendingErrorMessage(error: Error | undefined, timedOut: boolean, language: string): string {
  if (timedOut) {
    return pendingActionTimeoutText(language);
  }
  const msg = error !== undefined ? error.message.trim() : '';
  const lower = msg.toLowerCase();
  if (lower === 'host_restarted' || lower === 'transport') {
    return pendingActionDisconnectedText(language);
  }
  if (msg.length === 0 || lower === 'offline' || lower === 'action_failed') {
    return pendingActionFailedText(language);
  }
  return msg;
}
