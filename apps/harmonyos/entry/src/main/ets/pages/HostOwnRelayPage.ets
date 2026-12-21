// Self-Hosted Own Relay configuration page (1:1 port of Kettu/Hosts/OwnRelayPages.swift):
// - Configure URL, access key, optional TLS SPKI pin, paste kettu://relay link
// - Test connection via remote.checkOwnRelay
// - Save/enable or remove via remote.useOwnRelay

import { pasteboard } from '@kit.BasicServicesKit';
import {
  normalizeOwnRelayUrl,
  ownRelayDisplayName,
  ownRelayUrlProblem,
  parseOwnRelayLink,
} from '@yuyu/kit';
import type { HostSettings, OwnRelayCheck } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

@Component
export struct HostOwnRelayPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State urlDraft: string = '';
  @State accessKeyDraft: string = '';
  @State pinDraft: string = '';
  @State testing: boolean = false;
  @State saving: boolean = false;
  @State checkResult: OwnRelayCheck | null = null;
  @State errorText: string = '';

  aboutToAppear(): void {
    void this.store.loadHostAdminCore(this.hostId).then((): void => {
      const rem = this.settings()?.remote;
      if (rem !== undefined) {
        this.urlDraft = rem.ownRelay ?? '';
        this.pinDraft = rem.ownRelayPin ?? '';
      }
    });
  }

  private settings(): HostSettings | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId];
  }

  private handleUrlChange(val: string): void {
    const parsed = parseOwnRelayLink(val);
    if (parsed !== undefined) {
      const changedHost = parsed.url !== this.urlDraft;
      this.urlDraft = parsed.url;
      if (parsed.pin !== undefined) {
        this.pinDraft = parsed.pin;
      } else if (changedHost) {
        this.pinDraft = '';
      }
      if (parsed.accessKey !== undefined) {
        this.accessKeyDraft = parsed.accessKey;
      }
      this.checkResult = null;
      this.errorText = '';
      return;
    }
    this.urlDraft = val;
    this.checkResult = null;
  }

  private async pasteRelayLink(): Promise<void> {
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      const text = data.getPrimaryText();
      if (text !== undefined && text !== null && text.trim().length > 0) {
        this.handleUrlChange(text.trim());
      }
    } catch {
    }
  }

  private validUrl(): boolean {
    return ownRelayUrlProblem(this.urlDraft) === undefined;
  }

  private async runCheck(): Promise<void> {
    if (!this.validUrl() || this.testing) return;
    this.testing = true;
    this.errorText = '';
    this.checkResult = null;
    try {
      const res = await this.store.checkHostOwnRelay(
        this.hostId,
        normalizeOwnRelayUrl(this.urlDraft),
        this.accessKeyDraft.trim().length > 0 ? this.accessKeyDraft.trim() : undefined,
        this.pinDraft.trim().length > 0 ? this.pinDraft.trim() : undefined,
      );
      this.checkResult = res;
      if (res.ok && res.pin !== undefined && this.pinDraft.trim().length === 0) {
        this.pinDraft = res.pin;
      }
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).testFailed);
    } finally {
      this.testing = false;
    }
  }

  private async saveOwnRelay(): Promise<void> {
    if (!this.validUrl() || this.saving) return;
    this.saving = true;
    this.errorText = '';
    try {
      await this.store.useHostOwnRelay(
        this.hostId,
        normalizeOwnRelayUrl(this.urlDraft),
        this.accessKeyDraft.trim().length > 0 ? this.accessKeyDraft.trim() : undefined,
        this.pinDraft.trim().length > 0 ? this.pinDraft.trim() : null,
      );
      showAppToast(hostAdminStrings(this.strings.language).save, '', undefined, 'check-circle');
      this.onBack();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed);
    } finally {
      this.saving = false;
    }
  }

  private async removeOwnRelay(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await this.store.useHostOwnRelay(this.hostId, null, null, null);
      this.urlDraft = '';
      this.accessKeyDraft = '';
      this.pinDraft = '';
      this.checkResult = null;
      showAppToast(hostAdminStrings(this.strings.language).remove, '', undefined, 'check-circle');
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).removeFailed);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).ownRelayTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          Text(hostAdminStrings(this.strings.language).ownRelayDescription)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');

          if (this.settings()?.remote.ownRelay !== undefined) {
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'relay', iconSize: 18, tint: this.palette.success });
              Column({ space: 2 }) {
                Text(hostAdminStrings(this.strings.language).ownRelayActiveBadge)
                  .fontSize(scaledFont(12, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.success);
                Text(ownRelayDisplayName(this.settings()!.remote.ownRelay!))
                  .fontSize(scaledFont(14, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink);
              }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            }
            .padding(12).borderRadius(12).backgroundColor(this.palette.successTint).width('100%');
          }

          Column({ space: 12 }) {
            Column({ space: 4 }) {
              Row({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).ownRelayUrlLabel)
                  .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3)
                  .layoutWeight(1);
                PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(8)
                  .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                  .onClick((_event: ClickEvent, result: PasteButtonOnClickResult) => {
                    if (result === PasteButtonOnClickResult.SUCCESS) {
                      void this.pasteRelayLink();
                    }
                  });
              }.width('100%').alignItems(VerticalAlign.Center);
              TextInput({ text: this.urlDraft, placeholder: hostAdminStrings(this.strings.language).ownRelayUrlPlaceholder })
                .height(42).borderRadius(10).backgroundColor(this.palette.subtle)
                .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink)
                .onChange((v: string): void => this.handleUrlChange(v));
              Text(hostAdminStrings(this.strings.language).ownRelayPasteLink)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontColor(this.palette.faint);
              if (this.urlDraft.trim().length > 0 && !this.validUrl()) {
                Text(hostAdminStrings(this.strings.language).ownRelayInvalidUrl)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
              }
            }.alignItems(HorizontalAlign.Start).width('100%');

            Column({ space: 4 }) {
              Text(hostAdminStrings(this.strings.language).ownRelayAccessKeyLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              TextInput({ text: this.accessKeyDraft, placeholder: hostAdminStrings(this.strings.language).ownRelayAccessKeyPlaceholder })
                .type(InputType.Password)
                .height(42).borderRadius(10).backgroundColor(this.palette.subtle)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink)
                .onChange((v: string): void => { this.accessKeyDraft = v; });
            }.alignItems(HorizontalAlign.Start).width('100%');

            Column({ space: 4 }) {
              Text(hostAdminStrings(this.strings.language).ownRelayPinLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              TextInput({ text: this.pinDraft, placeholder: 'SHA-256 SPKI (base64url)' })
                .height(42).borderRadius(10).backgroundColor(this.palette.subtle)
                .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink)
                .onChange((v: string): void => { this.pinDraft = v; });
            }.alignItems(HorizontalAlign.Start).width('100%');

            if (this.checkResult !== null) {
              Row({ space: 8 }) {
                YuyuIcon({
                  icon: this.checkResult.ok ? 'check-circle' : 'x-circle',
                  iconSize: 16,
                  tint: this.checkResult.ok ? this.palette.success : this.palette.dangerStrong,
                });
                Text(this.checkResult.ok
                  ? `${hostAdminStrings(this.strings.language).ownRelayTestOk}${this.checkResult.version ? ` · v${this.checkResult.version}` : ''}`
                  : (this.checkResult.error ?? hostAdminStrings(this.strings.language).unreachable))
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.checkResult.ok ? this.palette.success : this.palette.dangerStrong)
                  .layoutWeight(1);
              }
              .padding(10).borderRadius(10)
              .backgroundColor(this.checkResult.ok ? this.palette.successTint : this.palette.dangerTint)
              .width('100%');
            }

            if (this.errorText.length > 0) {
              Text(this.errorText).fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong).width('100%');
            }

            Row({ space: 10 }) {
              Button(this.testing ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).ownRelayTestAction)
                .height(42).borderRadius(12).layoutWeight(1)
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                .enabled(this.validUrl() && !this.testing)
                .onClick((): void => { void this.runCheck(); });

              Button(this.saving ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).ownRelaySaveAction)
                .height(42).borderRadius(12).layoutWeight(1)
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                .fontColor('#FFFFFF')
                .backgroundColor(this.validUrl() ? this.palette.control : this.palette.disabled)
                .enabled(this.validUrl() && !this.saving)
                .onClick((): void => { void this.saveOwnRelay(); });
            }.width('100%');
          }
          .padding(14).borderRadius(14).backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line }).width('100%');

          if (this.settings()?.remote.ownRelay !== undefined) {
            Button(hostAdminStrings(this.strings.language).ownRelayRemoveAction)
              .width('100%').height(42).borderRadius(12)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
              .enabled(!this.saving)
              .onClick((): void => { void this.removeOwnRelay(); });
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
