// Unified outbound external link guard for private-instance zero-public-egress enforcement.
// Every external openLink in UI components and pages routes through here so blocked public URLs
// never call the system browser or silently drop clicks.

import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { i18n } from '@kit.LocalizationKit';
import { askBlockedPublicLink } from '../components/LinkConfirmationSheet';
import { showAppToast } from '../components/ToastOverlay';
import { loadAppearancePrefs } from './AppearancePrefs';
import { instanceStore } from './InstanceStore';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';

export interface GuardedExternalLinkOptions {
  appLinkingOnly?: boolean;
  onOpenFailed?: () => void;
}

function resolveGuardLanguage(language?: string): string {
  if (language !== undefined && language.length > 0 && language !== 'system') {
    return language;
  }
  try {
    const pref = loadAppearancePrefs().language;
    if (pref !== 'system' && pref.length > 0) {
      return pref;
    }
    return i18n.System.getSystemLanguage();
  } catch {
    return 'zh-CN';
  }
}

function showBlockedSchemeToast(url: string, language: string): void {
  const copy = yuyuInstanceCopy(language);
  showAppToast(
    copy.publicLinkBlockedToast,
    copy.actionCopyLink,
    (): void => {
      try {
        const board = pasteboard.getSystemPasteboard();
        const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
        void board.setData(data).then((): void => {
          showAppToast(copy.actionCopied);
        }).catch((): void => {});
      } catch {
        // Ignore clipboard errors.
      }
    },
    'shield',
    5,
  );
}

/**
 * Opens an external URL in the system browser only when allowed by the active instance's egress
 * policy. Under a private company server, blocked public HTTP(S) links open the link confirmation
 * sheet in blocked mode with a "Copy link" action instead of invoking the system browser.
 */
export function openGuardedExternalLink(
  context: common.Context | undefined,
  rawUrl: string,
  language?: string,
  options?: GuardedExternalLinkOptions,
): boolean {
  const url = rawUrl.trim();
  if (url.length === 0) {
    return false;
  }
  const lang = resolveGuardLanguage(language);
  const isHttp = /^https?:\/\//i.test(url);
  if (isHttp) {
    if (!instanceStore.isUrlAllowed(url, 'external_link')) {
      if (!askBlockedPublicLink(url)) {
        showBlockedSchemeToast(url, lang);
      }
      return false;
    }
  } else if (instanceStore.activePolicy().isPrivateInstance || !instanceStore.activePolicy().allowOfficialAccount) {
    showBlockedSchemeToast(url, lang);
    return false;
  }
  if (context === undefined) {
    options?.onOpenFailed?.();
    return false;
  }
  try {
    const uiCtx = context as common.UIAbilityContext;
    const pending = options?.appLinkingOnly !== undefined
      ? uiCtx.openLink(url, { appLinkingOnly: options.appLinkingOnly })
      : uiCtx.openLink(url);
    void pending.catch((): void => {
      options?.onOpenFailed?.();
    });
    return true;
  } catch {
    options?.onOpenFailed?.();
    return false;
  }
}
