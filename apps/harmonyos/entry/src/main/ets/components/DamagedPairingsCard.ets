// Shown where the paired computers are listed as long as a stored pairing is damaged, or none of
// them could be read.

import { showAppAlert } from '../state/AppAlert';
import type { AppStore } from '../state/AppStore';
import { damagedPairingsStrings, DamagedPairingsStrings } from '../theme/DamagedPairingsStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct DamagedPairingsCard {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  /** A last line: what came of the button. */
  @State private outcome: string = '';
  @State private busy: boolean = false;
  private rereading: number = -1;

  aboutToAppear(): void {
    // Out of reach is a state that passes, such as before the first unlock.
    this.rereading = setInterval((): void => {
      if (this.store.hostsUnread && !this.busy) void this.store.restoreHosts();
    }, 5000);
  }

  aboutToDisappear(): void {
    this.closed = true;
    clearInterval(this.rereading);
  }

  private words(): DamagedPairingsStrings {
    return damagedPairingsStrings(this.strings.language);
  }

  private heading(): string {
    if (this.store.hostsUnread) return this.words().closedTitle;
    const damaged = this.store.unreadableHostIds.length;
    return damaged === 1 ? this.words().oneDamaged : this.words().manyDamaged.replace('%d', damaged.toString());
  }

  private lines(): string[] {
    const lines = [this.store.hostsUnread ? this.words().closedBody : this.words().damagedBody];
    if (!this.store.hostsUnread && this.store.hostCopyProblem !== '') {
      lines.push(this.words().notCopied.replace('%s', this.store.hostCopyProblem));
    }
    if (this.outcome !== '') lines.push(this.outcome);
    return lines;
  }

  /** Without a copy there is nothing to remove yet, but the copy can be tried again. */
  private readsAgain(): boolean {
    return this.store.hostsUnread || this.store.removableHostIds.length === 0;
  }

  private async openAgain(): Promise<void> {
    this.busy = true;
    await this.store.restoreHosts();
    this.outcome = this.store.hostsUnread ? this.words().closedAgain : '';
    this.busy = false;
  }

  private async discard(): Promise<void> {
    this.busy = true;
    const problem = await this.store.removeUnreadableHosts();
    this.outcome = problem === null ? '' : this.words().nothingRemoved.replace('%s', problem);
    this.busy = false;
  }

  private confirmDiscard(): void {
    const ids = this.store.removableHostIds.slice();
    showAppAlert(this.getUIContext(), {
      title: this.words().removeQuestion,
      message: this.words().removeExplained,
      primaryButton: { value: this.strings.actionCancel, action: (): void => {} },
      secondaryButton: {
        value: this.words().removeAnswer,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.discard(); },
      },
    }, (): boolean => !this.closed && !this.readsAgain() &&
      ids.length === this.store.removableHostIds.length &&
      ids.every((id: string): boolean => this.store.removableHostIds.includes(id)),
      (): void => this.confirmDiscard());
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.palette.warning });
        Text(this.heading())
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%');
      ForEach(this.lines(), (line: string) => {
        Text(line)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2);
      }, (line: string): string => line);
      Button(this.readsAgain() ? this.words().tryAgain : this.words().removeAction, { type: ButtonType.Normal })
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.card)
        .borderRadius(10)
        .constraintSize({ minHeight: 32 })
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .margin({ top: 4 })
        .enabled(!this.busy)
        .opacity(this.busy ? 0.45 : 1)
        .onClick((): void => {
          if (this.readsAgain()) {
            void this.openAgain();
          } else {
            this.confirmDiscard();
          }
        });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(14)
    .backgroundColor(this.palette.warningTint)
    .borderRadius(16);
  }
}
