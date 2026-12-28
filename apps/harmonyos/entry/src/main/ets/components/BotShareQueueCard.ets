// What was shared to a Bot and has not reached it yet (#408): what it waits for, or why it stopped
// and what the user can do about it. Shown on the home page, in the Bots tab and in the Bot's chat.

import { pasteboard } from '@kit.BasicServicesKit';
import type { QueuedBotShare } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import {
  personalAgentCopy, shareFailureReason, shareFailureTitle, YuyuPersonalAgentCopy,
} from '../yuyu/YuyuPersonalAgentText';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct BotShareQueueCard {
  @ObjectLink store: AppStore;
  @Prop shares: QueuedBotShare[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private botName(item: QueuedBotShare): string {
    return this.store.botById(item.hostId, item.botId)?.name ?? item.botName;
  }

  private anyFailed(): boolean {
    return this.shares.some((item: QueuedBotShare): boolean => item.status === 'failed');
  }

  private tone(): string {
    return this.anyFailed() ? this.palette.danger : this.palette.warning;
  }

  private title(item: QueuedBotShare): string {
    const c = this.copy();
    if (item.status === 'failed') return shareFailureTitle(item, this.botName(item), this.lang);
    if (item.status === 'sending') return c.shareQueueSending.replace('{name}', this.botName(item));
    return c.shareQueueWaitingOne
      .replace('{host}', this.store.hostById(item.hostId)?.name ?? '')
      .replace('{name}', this.botName(item));
  }

  private preview(item: QueuedBotShare): string {
    const text = item.promptText.trim();
    return text.length > 0 ? text : item.fileNames.join(', ');
  }

  private copyText(item: QueuedBotShare): void {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, item.promptText);
    pasteboard.getSystemPasteboard().setData(data)
      .then((): void => this.store.showToast(this.copy().shareQueueCopiedToast, '', undefined, 'check'))
      .catch((): void => {});
  }

  @Builder
  private Action(label: string, strong: boolean, onTap: () => void) {
    Text(label)
      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(strong ? this.palette.control : this.palette.ink2)
      .padding({ left: 10, right: 10, top: 7, bottom: 7 })
      .margin({ right: 6, top: 6 })
      .borderRadius(9)
      .backgroundColor(strong ? this.palette.controlTint : this.palette.card)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick(onTap);
  }

  @Builder
  private Item(item: QueuedBotShare) {
    Row({ space: 9 }) {
      if (item.status === 'sending') {
        TurnDots({
          phase: 'chase',
          color: this.palette.warning,
          dotGridSize: 15,
          reduceMotion: this.store.reduceMotion,
        })
          .margin({ top: 2 });
      } else {
        YuyuIcon({
          icon: item.status === 'failed' ? 'alert' : 'clock',
          iconSize: 15,
          tint: item.status === 'failed' ? this.palette.danger : this.palette.warning,
        })
          .margin({ top: 2 });
      }
      Column({ space: 2 }) {
        Text(this.title(item))
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');
        Text(this.preview(item))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
        if (item.status === 'failed') {
          Text(shareFailureReason(item, this.botName(item), this.lang))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }
        if (item.status !== 'sending') {
          Flex({ wrap: FlexWrap.Wrap }) {
            if (item.status === 'failed') {
              if (!item.recipientChange) {
                this.Action(this.copy().shareQueueRetry, item.failure?.kind !== 'cancel_failed', (): void => {
                  void this.store.retryOfflineBotShare(item.id);
                });
              }
              if (item.promptText.trim().length > 0) {
                this.Action(this.copy().shareQueueCopyText, false, (): void => this.copyText(item));
              }
            } else if (this.store.isHostConnected(item.hostId)) {
              this.Action(this.copy().shareQueueSendNow, true, (): void => {
                void this.store.flushOfflineBotShares(item.hostId);
              });
            }
            this.Action(
              item.status === 'failed' ? this.copy().shareQueueRemove : this.copy().shareQueueCancel,
              item.failure?.kind === 'cancel_failed',
              (): void => { void this.store.cancelOfflineBotShare(item.id); },
            );
          }
          .width('100%');
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }

  build() {
    Column({ space: 12 }) {
      if (this.shares.length > 1 && !this.anyFailed()) {
        Text(this.copy().shareQueueWaitingMany.replace('{n}', String(this.shares.length)))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      }
      ForEach(this.shares, (item: QueuedBotShare) => {
        this.Item(item);
      }, (item: QueuedBotShare): string =>
        `${item.id}:${item.status}:${item.failure?.kind ?? ''}:${item.failure?.stopSaved ? 1 : 0}:` +
        `${item.recipientChange ?? ''}:` +
        `${this.store.isHostConnected(item.hostId) ? 1 : 0}:${this.lang}:${this.store.textSizeIndex}`);
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.anyFailed() ? this.palette.dangerTint : this.palette.warningTint)
    .borderRadius(14)
    .border({ width: 0.5, color: this.tone() });
  }
}
