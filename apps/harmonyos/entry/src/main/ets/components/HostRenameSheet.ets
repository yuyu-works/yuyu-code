import { normalizedDeviceName } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { yuyuAppText } from '../yuyu/YuyuAppText';
import { hostRenamedText } from '../yuyu/YuyuHostText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { showAppToast } from './ToastOverlay';

@Component
export struct HostRenameSheet {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop hostId: string;
  @Prop initialName: string;
  current?: () => boolean;
  onClose: () => void = () => {};

  @State private renameDraft: string = '';
  @State private renameError: string = '';

  aboutToAppear(): void {
    this.renameDraft = this.initialName;
  }

  private saving(): boolean {
    return this.store.pendingHostRenames.includes(this.store.hostPairingKey(this.hostId));
  }

  private async submitRename(): Promise<void> {
    const current = this.current;
    const clean = normalizedDeviceName(this.renameDraft);
    if (clean === null || this.saving() || (current && !current())) return;
    const store = this.store;
    const key = store.hostPairingKey(this.hostId);
    store.pendingHostRenames = store.pendingHostRenames.concat([key]);
    this.renameError = '';
    try {
      const tookIt = await this.store.renameHost(this.hostId, clean, current);
      if (current && !current()) return;
      this.onClose();
      showAppToast(hostRenamedText(tookIt, this.strings.language), '', undefined, 'check-circle');
    } catch (err) {
      if (current && !current()) return;
      this.renameError = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed);
    } finally {
      store.pendingHostRenames = store.pendingHostRenames.filter(id => id !== key);
    }
  }

  build() {
    Column({ space: 14 }) {
      Row() {
        Text(yuyuAppText(this.strings.language).renameHostTitle)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Blank();
        Button(hostAdminStrings(this.strings.language).cancel)
          .height(32).padding({ left: 12, right: 12 }).fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle).borderRadius(16)
          .onClick((): void => { this.onClose(); });
      }
      .width('100%');

      TextInput({ text: this.renameDraft, placeholder: yuyuAppText(this.strings.language).renameHostPlaceholder })
        .placeholderColor(this.palette.faint)
        .height(44)
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.line })
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .onChange((val: string): void => { this.renameDraft = val; });

      if (this.renameError.length > 0) {
        Text(this.renameError)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Text(yuyuAppText(this.strings.language).renameHostFootnote)
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .width('100%');

      Button(this.saving() ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).save)
        .width('100%')
        .height(44)
        .borderRadius(14)
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontWeight(600)
        .fontColor(normalizedDeviceName(this.renameDraft) !== null ? this.palette.onFill : '#FFFFFF')
        .backgroundColor(normalizedDeviceName(this.renameDraft) !== null ? this.palette.control : this.palette.disabled)
        .enabled(normalizedDeviceName(this.renameDraft) !== null && !this.saving())
        .onClick((): void => { void this.submitRename(); });
    }
    .padding(16)
    .backgroundColor(this.palette.desk)
    .width('100%');
  }
}
