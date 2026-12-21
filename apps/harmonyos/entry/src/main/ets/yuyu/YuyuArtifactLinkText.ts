// Yuyu Code's own copy for in-app artifact link notices on HarmonyOS.
// Upstream string tables in theme/*Strings.ets are overwritten on sync, so our own notices live here.

import type { ArtifactLinkNoticeCode } from '../../../../../yuyu_kit/src/main/ets/model/ArtifactLink';

/** User-facing toast message when an artifact link cannot be opened. */
export function artifactLinkNoticeText(
  code: ArtifactLinkNoticeCode | undefined,
  hostName: string,
  language: string,
): string {
  const zh = language.toLowerCase().startsWith('zh');
  const name = hostName.trim();
  switch (code) {
    case 'invalid':
      return zh ? '产物链接无效。' : 'Invalid artifact link.';
    case 'no_computers':
      return zh
        ? '未连接电脑，请先配对电脑后再打开此产物。'
        : 'No computer connected. Pair a computer first to open this artifact.';
    case 'host_offline':
      return name.length > 0
        ? (zh ? `${name} 已离线，连接后才能打开此产物。` : `${name} is offline. Connect to open this artifact.`)
        : (zh ? '该电脑已离线，连接后才能打开此产物。' : 'That computer is offline. Connect to open this artifact.');
    case 'all_offline':
      return zh
        ? '所有电脑均已离线，请连接电脑后再打开此产物。'
        : 'All computers are offline. Connect a computer to open this artifact.';
    case 'not_found_some_offline':
      return zh
        ? '在已连接的电脑上未找到此产物，部分电脑当前离线。'
        : 'Artifact not found on connected computers. Some computers are offline.';
    case 'not_found_on_host':
      return name.length > 0
        ? (zh
          ? `在 ${name} 上未找到此产物，它可能已被删除或在另一台电脑上创建。`
          : `Artifact not found on ${name}. It may have been deleted or created on another computer.`)
        : (zh
          ? '未找到此产物，它可能已被删除或在另一台电脑上创建。'
          : 'Artifact not found. It may have been deleted or created on another computer.');
    case 'not_found':
      return zh
        ? '未找到此产物，它可能已被删除或在另一台电脑上创建。'
        : 'Artifact not found. It may have been deleted or created on another computer.';
    default:
      return zh ? '无法打开此产物。' : 'Could not open this artifact.';
  }
}

/** Notice shown when an external artifact deep link opened on another online computer. */
export function artifactLinkSwitchedHostText(hostName: string, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  return zh ? `已从 ${hostName} 打开产物` : `Opened artifact from ${hostName}`;
}

/** Fallback text shown when a focused canvas frame fails to load. */
export function artifactFrameLoadFailedText(language: string): string {
  return language.toLowerCase().startsWith('zh') ? '无法打开此产物' : 'Could not open this artifact';
}
