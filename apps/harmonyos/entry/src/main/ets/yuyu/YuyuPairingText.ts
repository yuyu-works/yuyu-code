// Yuyu Code's own pairing copy on HarmonyOS. A sync takes upstream's SystemTabletStrings.ets
// whole, so text that is ours alone lives here, picked by the same language rule.

/** Headline shown when account pairing ends without a reason during code confirmation. */
export function pairFailConfirmationTitleText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '配对确认中断'
    : 'Pairing confirmation interrupted';
}

/** Detail shown when account pairing ends without a reason during code confirmation. */
export function pairFailConfirmationDetailText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '请重新连接并核对两端的配对码。若一致，请在 2 分钟内在两台设备上确认。'
    : 'Connect again and check the codes. If they match, confirm on both devices within 2 minutes.';
}

/** Generic failure badge for account pairing failures other than unreachable, rejected, or device limit. */
export function pairFailGenericTagText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '配对失败'
    : 'Pairing failed';
}
