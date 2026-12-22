// Yuyu Code's own session handover and slow-connection copy on HarmonyOS.
// Upstream sync replaces entry/src/main/ets/theme/*Strings.ets whole, so copy
// owned by Yuyu Code lives here and selects language by the same zh prefix rule.

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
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
