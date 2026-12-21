// Yuyu Code's own self-hosted relay copy on HarmonyOS. Upstream string tables are overwritten on
// sync, so copy that is ours alone lives here, picked by the same language rule.

import { yuyuSiteUrl } from '../../../../../yuyu_kit/src/main/ets/index';

/** Link label for the website's self-hosted relay setup guide. */
export function ownRelayGuideLabelText(language: string): string {
  return language.toLowerCase().startsWith('zh')
    ? '如何自建中继'
    : 'How to set up your own relay';
}

/** Localized URL for the website's self-hosted relay setup guide. */
export function ownRelayGuideUrl(language: string): string {
  return yuyuSiteUrl('/docs/relay/', language.toLowerCase().startsWith('zh'));
}
