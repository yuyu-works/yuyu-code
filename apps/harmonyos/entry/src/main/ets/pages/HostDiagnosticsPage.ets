// Advanced & Diagnostics page for a paired computer (mirrors HostSettingsPage Advanced + HostDiagnosticsSection.swift):
// - Network Proxy mode, custom URL and exceptions
// - HostDiagnosticsSection (Record steps, 24h verbose toggle, Logs path, Debug Mode, Restart normally, Report)
// - Danger Zone: Remove all sessions

import type { HostSettings, RecordedSpan } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostDiagnosticsSection } from '../components/HostDiagnosticsSection';
import { PageTitleBar } from '../components/PageTitleBar';
import { SettingChoices } from '../components/SettingChoices';
import { showAppToast } from '../components/ToastOverlay';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct HostDiagnosticsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('loadProxy') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onOpenReport: (span?: RecordedSpan) => void = () => {};

  @State proxyUrlDraft: string | undefined = undefined;
  @State noProxyDraft: string | undefined = undefined;
  @State enteringProxy: boolean = false;
  @State saving: boolean = false;
  @State confirmRemoveSessions: boolean = false;

  aboutToAppear(): void {
    this.loadProxy();
  }

  private loadProxy(): void {
    this.enteringProxy = false;
    this.proxyUrlDraft = undefined;
    this.noProxyDraft = undefined;
    void this.store.loadHostAdminCore(this.hostId);
  }

  private proxyAddress(): string {
    return this.proxyUrlDraft ?? this.settings()?.proxy.url ?? '';
  }

  private proxyExceptions(): string {
    return this.noProxyDraft ?? this.settings()?.proxy.noProxy ?? '';
  }

  private settings(): HostSettings | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId];
  }

  /** The one marked: picking a proxy of one's own shows its address first, and saves with it. */
  private proxyMode(): string {
    return this.enteringProxy ? 'custom' : this.settings()?.proxy.mode ?? 'environment';
  }

  private async setProxyMode(mode: string): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      this.enteringProxy = mode === 'custom' && this.settings()?.proxy.mode !== 'custom';
      if (this.enteringProxy || mode === this.settings()?.proxy.mode) return;
      await this.store.updateHostSettingsPatch(this.hostId, { proxy: { mode } });
    } catch (err) {
      showAppToast(rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed));
    } finally {
      this.saving = false;
    }
  }

  private async saveProxyUrl(): Promise<void> {
    const kept = this.settings()?.proxy;
    const host = this.hostId;
    const url = this.proxyAddress().trim();
    if (!kept || !url || this.saving || this.proxyMode() !== 'custom') return;
    this.saving = true;
    try {
      await this.store.updateHostSettingsPatch(host, {
        proxy: {
          mode: 'custom', url, noProxy: this.proxyExceptions().trim(), applyToBrowser: kept.applyToBrowser,
        },
      });
      if (host !== this.hostId) return;
      this.proxyUrlDraft = undefined;
      this.noProxyDraft = undefined;
      this.enteringProxy = false;
      showAppToast(hostAdminStrings(this.strings.language).save, '', undefined, 'check-circle');
    } catch (err) {
      showAppToast(rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed));
    } finally {
      this.saving = false;
    }
  }

  private async removeAllSessions(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await this.store.removeAllHostSessions(this.hostId);
      this.confirmRemoveSessions = false;
      showAppToast(hostAdminStrings(this.strings.language).done, '', undefined, 'check-circle');
    } catch (err) {
      showAppToast(rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed));
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).diagnosticsTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 18 }) {
          // Diagnostics & Debug Mode (iOS PR #90)
          HostDiagnosticsSection({
            store: this.store,
            hostId: this.hostId,
            palette: this.palette,
            language: this.strings.language,
            textSizeIndex: this.store.textSizeIndex,
            onOpenReport: (span?: RecordedSpan): void => this.onOpenReport(span),
          });

          // Network Proxy
          if (this.settings() !== undefined) {
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).proxySectionTitle)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column({ space: 10 }) {
                SettingChoices({
                  choices: [
                    { value: 'environment', label: hostAdminStrings(this.strings.language).proxySystem },
                    { value: 'off', label: hostAdminStrings(this.strings.language).proxyDirect },
                    { value: 'custom', label: hostAdminStrings(this.strings.language).proxyCustom },
                  ],
                  value: this.proxyMode(),
                  palette: this.palette, textStep: this.store.textSizeIndex,
                  onPick: (mode: string): Promise<void> => this.setProxyMode(mode),
                });

                if (this.proxyMode() === 'custom') {
                  Row({ space: 8 }) {
                    TextInput({
                      text: this.proxyAddress(),
                      placeholder: hostAdminStrings(this.strings.language).proxyUrlPlaceholder,
                    })
                      .placeholderColor(this.palette.faint)
                      .height(40).borderRadius(10).backgroundColor(this.palette.subtle)
                      .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink).layoutWeight(1)
                      .enabled(!this.saving)
                      .onChange((val: string): void => {
                        if (val !== this.proxyAddress()) this.proxyUrlDraft = val;
                      });

                    Button(hostAdminStrings(this.strings.language).save)
                      .height(40).padding({ left: 14, right: 14 }).borderRadius(10)
                      .fontSize(scaledFont(13, this.store.textSizeIndex)).fontWeight(600)
                      .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                      .enabled(!this.saving && this.proxyAddress().trim().length > 0)
                      .onClick((): void => { void this.saveProxyUrl(); });
                  }
                  .width('100%');
                  Text(this.strings.language === 'zh-CN' ? '不经过代理' : 'Not through the proxy')
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
                  TextInput({ text: this.proxyExceptions(), placeholder: 'localhost, .internal' })
                    .placeholderColor(this.palette.faint)
                    .height(40).borderRadius(10).backgroundColor(this.palette.subtle)
                    .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink).width('100%').enabled(!this.saving)
                    .onChange((val: string): void => {
                      if (val !== this.proxyExceptions()) this.noProxyDraft = val;
                    });
                }
              }
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%');
          }

          // Danger zone
          Column({ space: 8 }) {
            Text(hostAdminStrings(this.strings.language).dangerZoneTitle)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(600)
              .fontColor(this.palette.dangerStrong)
              .padding({ left: 4 });

            if (this.confirmRemoveSessions) {
              Column({ space: 10 }) {
                Text(hostAdminStrings(this.strings.language).removeAllSessionsConfirm)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2);
                Row({ space: 10 }) {
                  Button(hostAdminStrings(this.strings.language).cancel)
                    .height(36).borderRadius(10).layoutWeight(1)
                    .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                    .onClick((): void => { this.confirmRemoveSessions = false; });
                  Button(hostAdminStrings(this.strings.language).delete)
                    .height(36).borderRadius(10).layoutWeight(1)
                    .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                    .onClick((): void => { void this.removeAllSessions(); });
                }
              }
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder })
              .width('100%');
            } else {
              Button(hostAdminStrings(this.strings.language).removeAllSessions)
                .width('100%').height(44)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.dangerBorder }).borderRadius(14)
                .onClick((): void => { this.confirmRemoveSessions = true; });
            }
          }
          .alignItems(HorizontalAlign.Start)
          .width('100%');
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
