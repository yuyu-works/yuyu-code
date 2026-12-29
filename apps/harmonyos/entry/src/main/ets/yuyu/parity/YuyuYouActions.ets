import type { UIContext } from '@kit.ArkUI';
import type { common } from '@kit.AbilityKit';
import { YUYU_REPOSITORY_URL } from '@yuyu/kit';
import { showAppToast } from '../../components/ToastOverlay';
import { confirmAccountSignOut, openAccountDevices } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { openGuardedExternalLink } from '../../state/ExternalLinkGuard';
import type { YuyuStrings } from '../../theme/Strings';
import { yuyuUiCopy } from '../YuyuUiCopy';
import { youWords } from './YuyuYouText';

export class YouActions {
  private busy: Set<string> = new Set();

  private async run(key: string, store: AppStore, current: () => boolean, failed: string,
    work: () => Promise<void>): Promise<void> {
    if (!current() || this.busy.has(key)) return;
    this.busy.add(key);
    try {
      await work();
    } catch {
      if (current()) store.showToast(failed, '', undefined, 'alert');
    } finally {
      this.busy.delete(key);
    }
  }

  signOut(store: AppStore, context: UIContext, language: string, current: () => boolean): void {
    const zh = language === 'zh-CN';
    void this.run('signOut', store, current, zh ? '无法弹出退出确认框，请重试' : 'Could not open sign-out confirmation',
      async (): Promise<void> => { await confirmAccountSignOut(context, zh); });
  }

  manage(store: AppStore, context: common.Context | undefined, language: string, current: () => boolean): void {
    void this.run('devices', store, current, youWords(language).accountOpenFailed,
      () => openAccountDevices(context, language === 'zh-CN'));
  }

  dismiss(store: AppStore, language: string, current: () => boolean): void {
    if (store.starBusy) return;
    void this.run('star', store, current, yuyuUiCopy(language).saveFailed,
      async (): Promise<void> => { store.dismissStarPrompt(current); });
  }

  star(store: AppStore, context: common.Context | undefined, strings: YuyuStrings, hostId: string,
    current: () => boolean): void {
    if (store.starBusy) return;
    const failed = youWords(strings.language).linkOpenFailed;
    void this.run('star', store, current, failed, async (): Promise<void> => {
      const starred = hostId.length > 0 && await store.starViaHost(hostId, current);
      if (!current()) return;
      if (starred) {
        showAppToast(strings.starThanks, 'star-filled');
        return;
      }
      store.markStarOpened(current);
      openGuardedExternalLink(context, YUYU_REPOSITORY_URL, strings.language, {
        onOpenFailed: (): void => { if (current()) store.showToast(failed, '', undefined, 'alert'); },
      });
    });
  }
}
