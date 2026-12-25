// Under a turn that ended normally though the agent gave nothing: says so, and while the turn is
// the latest, Retry sends its message again. The app never does so by itself.

import type { EmptyReply } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { sessionStrings } from '../theme/SessionStrings';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct EmptyReplyNotice {
  @ObjectLink store: AppStore;
  @Prop sessionId: string;
  /** The `turn_end` entry of the turn. */
  @Prop endId: string;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;

  private reply(): EmptyReply | undefined {
    if (this.store.activeSessionId !== this.sessionId) return undefined;
    return this.store.activeThread.emptyReplies?.find((r: EmptyReply): boolean => r.endId === this.endId);
  }

  private canRetry(): boolean {
    return this.store.canRetryEmptyReply(this.sessionId) && !this.sending();
  }

  private offered(): boolean {
    return this.reply()?.retryable === true && !this.store.isSessionArchived(this.sessionId);
  }

  private sending(): boolean {
    return this.store.emptyRetryRevision >= 0 && this.store.emptyRetries.isSending(this.sessionId, this.endId);
  }

  private failure(): string {
    if (this.store.emptyRetryRevision < 0) return '';
    return this.store.emptyRetryFailure(this.sessionId, this.endId, this.strings.language);
  }

  build() {
    Column() {
      if (this.reply() !== undefined) {
        Row({ space: 9 }) {
          YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.ink3 });
          Column({ space: 4 }) {
            Text(sessionStrings(this.strings.language).emptyReplyTitle)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2);
            if (this.offered() && this.failure().length > 0) {
              Text(this.failure())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
          if (this.offered()) {
            Button(this.strings.retry)
              .height(32)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.control)
              .backgroundColor(Color.Transparent)
              .enabled(this.canRetry())
              .opacity(this.canRetry() ? 1 : 0.45)
              .onClick((): void => { void this.store.retryEmptyReply(this.sessionId, this.endId); });
          }
        }
        .width('100%')
        .padding(10)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle);
      }
    }
    .width('100%');
  }
}
