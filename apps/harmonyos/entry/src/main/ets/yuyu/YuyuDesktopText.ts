// Yuyu Code's own Remote Desktop copy on HarmonyOS. A sync takes upstream's RemoteDesktopStrings.ets
// whole, so text that is ours alone lives here, picked by the same language rule.

/** Why a P2P attempt failed when this device had no STUN servers to reach another network. */
export function p2pAcrossNetworksText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '跨网 P2P 暂不可用，目前只有同一网络里的设备能直连。'
    : 'P2P across networks isn\'t available right now, so only devices on the same network can connect directly.';
}

/** Diagnostic reason shown when the relay node approval prompt expired after two minutes. */
export function rdApprovalTimeoutText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '批准已超时。'
    : 'Approval timed out.';
}

/** Guidance shown below the diagnostics card when the relay node approval prompt timed out. */
export function rdApprovalRetryText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '点按「重试」重新连接。如果需要经节点转发画面，会再次询问你。'
    : 'Tap Retry to reconnect. If a relay node is needed, you’ll be asked again.';
}
