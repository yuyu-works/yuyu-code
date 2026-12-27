import type { UIContext } from '@kit.ArkUI';
import type { BotView } from '@yuyu/kit';
import { showAppAlert } from '../../state/AppAlert';
import type { AppStore } from '../../state/AppStore';
import { botStrings } from '../../theme/BotStrings';
import { botV2Strings } from '../../theme/BotV2Strings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { PendingActionTracker } from '../YuyuPendingActions';
import { pendingErrorMessage } from '../YuyuPendingText';

export class BotAboutActions {
  private pending: PendingActionTracker = new PendingActionTracker((): void => {});
  private confirming: boolean = false;
  private lastChat: number = 0;

  dispose(): void {
    this.pending.dispose();
  }

  private run(key: string, store: AppStore, language: AppLanguage, current: () => boolean,
    work: (active: () => boolean) => Promise<void>): void {
    if (!current() || this.pending.isAnyPending()) return;
    let live = true;
    const active = (): boolean => live && current();
    void this.pending.run(key, () => work(active), {
      onError: (error: Error, timedOut: boolean): void => {
        live = false;
        if (current()) store.showToast(pendingErrorMessage(error, timedOut, language), '', undefined, 'alert');
      },
    }).then((): void => { live = false; });
  }

  pause(context: UIContext, store: AppStore, language: AppLanguage, bot: BotView, paused: boolean,
    current: () => boolean): void {
    if (this.confirming || this.pending.isAnyPending() || !current()) return;
    const send = (): void => {
      this.confirming = false;
      this.run('pause', store, language, current, async (active: () => boolean): Promise<void> => {
        const result = await store.setBotPaused(bot.hostId, bot.id, paused, active);
        if (result.id !== bot.id || result.hostId !== bot.hostId || result.paused !== paused) {
          throw new Error('action_failed');
        }
      });
    };
    if (!paused) {
      send();
      return;
    }
    this.confirming = true;
    const words = botV2Strings(language);
    showAppAlert(context, {
      title: words.pauseNamedBot.replace('{name}', () => bot.name),
      message: words.pausedBannerDefault,
      primaryButton: { value: stringsFor(language).actionCancel, action: (): void => { this.confirming = false; } },
      secondaryButton: { value: botStrings(language).pause, action: send },
    }, current, (): void => {
      this.confirming = false;
      this.pause(context, store, language, bot, paused, current);
    });
  }

  newChat(store: AppStore, language: AppLanguage, bot: BotView, current: () => boolean,
    open: (hostId: string, botId: string, chatId: string) => void): void {
    if (this.confirming || this.pending.isAnyPending() || !current() || Date.now() - this.lastChat < 400) return;
    this.lastChat = Date.now();
    this.run('new_chat', store, language, current, async (active: () => boolean): Promise<void> => {
      const result = await store.newBotChat(bot.hostId, bot.id, active);
      if (!active()) return;
      if (result.bot.hostId !== bot.hostId || result.bot.id !== bot.id || !result.chatId.trim()) {
        throw new Error('action_failed');
      }
      open(bot.hostId, bot.id, result.chatId);
    });
  }
}
