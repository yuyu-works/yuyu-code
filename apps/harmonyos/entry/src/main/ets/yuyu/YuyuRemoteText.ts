// Yuyu Code's own Remote Access forwards & file inbox copy on HarmonyOS. A sync takes upstream's
// ProvidersThemesStrings.ets whole, so text that is ours alone lives here, picked by the same rule.

export function accountUnreachableText(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '连不上账号服务' : "Can't reach the account service";
}

export function remoteActiveTunnelsLabel(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '活跃隧道' : 'Active tunnels';
}

export function remoteTunnelViaLabel(
  language: string,
  via: string | undefined,
  relayLabel: string | undefined,
): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (via === 'direct') {
    return zh ? '直连' : 'Direct';
  }
  if (via === 'relay') {
    const base = zh ? '中继' : 'Relay';
    return relayLabel !== undefined && relayLabel.length > 0 ? `${base} · ${relayLabel}` : base;
  }
  return relayLabel !== undefined && relayLabel.length > 0 ? relayLabel : '';
}

export function remoteInboxFolderLabel(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '收件箱目录' : 'Inbox folder';
}

export function remoteInboxCustomBadge(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '自定义' : 'Custom';
}

export function remoteInboxDefaultBadge(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '默认' : 'Default';
}

export function remoteInboxFreeSpaceLabel(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '可用空间' : 'Free space';
}

export function remoteInboxRecentLabel(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '最近接收' : 'Recent files';
}

export function remoteInboxActiveTransfersText(language: string, count: number): string {
  return language.toLowerCase().startsWith('zh')
    ? `${count} 个文件传输中`
    : (count === 1 ? '1 active transfer' : `${count} active transfers`);
}
