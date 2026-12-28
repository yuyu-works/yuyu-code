// Modal sheet for remote Codex ChatGPT device-code sign-in.
// Mirrors iOS CodexDeviceSignInSheet and Android CodexDeviceSignIn.
// The one-time device code stays strictly in ephemeral component state and is never logged or persisted.

import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  CODEX_DEVICE_PAGE,
  CodexDeviceSignInController,
  supportsCodexDeviceSignIn,
} from '@yuyu/kit';
import type { CodexDeviceSignInPhase, CodexDeviceSignInSnapshot, HostSignal } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { codexSignInSubtitle, codexSignInText } from '../yuyu/YuyuCodexSignInText';
import type { YuyuCodexSignInCopy } from '../yuyu/YuyuCodexSignInText';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct CodexDeviceSignInSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop @Watch('onSignalChanged') signal: HostSignal = 'connected';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onSignedIn: () => void = () => {};
  onClose: () => void = () => {};

  @State phase: CodexDeviceSignInPhase = 'idle';
  @State deviceCode: string = '';
  @State codeCopied: boolean = false;
  @State linkCopied: boolean = false;

  private controller: CodexDeviceSignInController | null = null;
  private codeCopyTimer: number = -1;
  private linkCopyTimer: number = -1;

  aboutToAppear(): void {
    this.controller = new CodexDeviceSignInController(
      this.agentId,
      this.store.createCodexDeviceSignInTransport(this.hostId),
      (snapshot: CodexDeviceSignInSnapshot): void => {
        this.applySnapshot(snapshot);
      },
    );
    void this.startSignIn();
  }

  aboutToDisappear(): void {
    this.clearCopyTimers();
    this.deviceCode = '';
    if (this.controller !== null) {
      this.controller.dispose();
      this.controller = null;
    }
  }

  onSignalChanged(): void {
    // Allow brief `reconnecting` transitions (e.g. returning from the browser) to resume
    // and deliver the pending `agents.authenticate` response; abort on full disconnect.
    if (this.signal === 'offline' || this.signal === 'unreachable') {
      this.controller?.handleConnectionChange(false);
    }
  }

  private isOnline(): boolean {
    return this.signal === 'connected';
  }

  private clearCopyTimers(): void {
    if (this.codeCopyTimer !== -1) {
      clearTimeout(this.codeCopyTimer);
      this.codeCopyTimer = -1;
    }
    if (this.linkCopyTimer !== -1) {
      clearTimeout(this.linkCopyTimer);
      this.linkCopyTimer = -1;
    }
  }

  private copy(): YuyuCodexSignInCopy {
    return codexSignInText(this.language);
  }

  private displayHost(): string {
    return this.hostName.length > 0 ? this.hostName : this.hostId;
  }

  private displayAgent(): string {
    return this.agentName.length > 0 ? this.agentName : this.agentId;
  }

  private applySnapshot(snapshot: CodexDeviceSignInSnapshot): void {
    this.phase = snapshot.phase;
    this.deviceCode = snapshot.code ?? '';
    if (this.deviceCode.length === 0) {
      this.codeCopied = false;
    }
  }

  private async startSignIn(): Promise<void> {
    const ctrl = this.controller;
    if (ctrl === null) return;
    this.clearCopyTimers();
    this.codeCopied = false;
    this.linkCopied = false;
    const status = this.store.hostRichAgent(this.hostId, this.agentId);
    const supported = supportsCodexDeviceSignIn(status);
    const succeeded = await ctrl.start(this.isOnline(), supported);
    if (!succeeded || this.controller !== ctrl) return;
    showAppToast(this.copy().signedInToast, '', undefined, 'check-circle');
    this.onSignedIn();
    this.onClose();
  }

  private cancelAndClose(): void {
    this.clearCopyTimers();
    this.deviceCode = '';
    this.controller?.cancel();
    this.onClose();
  }

  private copyText(value: string, isCode: boolean): void {
    if (value.length === 0) return;
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, value);
      if (isCode) {
        try {
          const prop = data.getProperty();
          prop.shareOption = pasteboard.ShareOption.LOCALDEVICE;
          data.setProperty(prop);
        } catch {
          // Older OS builds without local-only pasteboard shareOption still copy normally.
        }
      }
      void board.setData(data).then((): void => {
        if (isCode) {
          this.codeCopied = true;
          this.linkCopied = false;
          if (this.codeCopyTimer !== -1) clearTimeout(this.codeCopyTimer);
          this.codeCopyTimer = setTimeout((): void => {
            this.codeCopied = false;
            this.codeCopyTimer = -1;
          }, 1800);
        } else {
          this.linkCopied = true;
          this.codeCopied = false;
          if (this.linkCopyTimer !== -1) clearTimeout(this.linkCopyTimer);
          this.linkCopyTimer = setTimeout((): void => {
            this.linkCopied = false;
            this.linkCopyTimer = -1;
          }, 1800);
        }
        showAppToast(this.copy().copied, '', undefined, 'copy');
      }).catch((): void => {
        showAppToast(this.copy().copyFailed);
      });
    } catch {
      showAppToast(this.copy().copyFailed);
    }
  }

  private openVerificationPage(): void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    openGuardedExternalLink(ctx, CODEX_DEVICE_PAGE, this.language, {
      appLinkingOnly: false,
      onOpenFailed: (): void => {
        showAppToast(this.copy().openFailed);
      },
    });
  }

  private isPending(): boolean {
    return this.phase === 'starting' || this.phase === 'waiting';
  }

  build() {
    Column({ space: 0 }) {
      // Sheet header
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.copy().sheetTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(codexSignInSubtitle(this.language, this.displayAgent(), this.displayHost()))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Button(this.isPending() ? this.copy().cancel : this.copy().close)
          .height(32)
          .padding({ left: 12, right: 12 })
          .borderRadius(16)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.cancelAndClose(); });
      }
      .padding({ left: 16, right: 16, top: 14, bottom: 12 })
      .width('100%');

      Divider().color(this.palette.lineSubtle);

      Scroll() {
        Column({ space: 14 }) {
          if (this.phase === 'offline') {
            Column({ space: 10 }) {
              YuyuIcon({ icon: 'alert', iconSize: 22, tint: this.palette.warning });
              Text(this.copy().disconnected.replace('{host}', this.displayHost()))
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .textAlign(TextAlign.Center);
              Button(this.copy().tryAgain)
                .height(36)
                .padding({ left: 18, right: 18 })
                .borderRadius(12)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.isOnline() ? this.palette.onFill : this.palette.ink3)
                .backgroundColor(this.isOnline() ? this.palette.control : this.palette.subtle)
                .enabled(this.isOnline())
                .onClick((): void => { void this.startSignIn(); });
            }
            .padding(18)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%')
            .alignItems(HorizontalAlign.Center);
          } else if (this.phase === 'unsupported') {
            Column({ space: 10 }) {
              YuyuIcon({ icon: 'alert', iconSize: 22, tint: this.palette.warning });
              Text(this.copy().unsupported.replace('{host}', this.displayHost()))
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .textAlign(TextAlign.Center);
            }
            .padding(18)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%')
            .alignItems(HorizontalAlign.Center);
          } else if (this.phase === 'failed') {
            Column({ space: 10 }) {
              YuyuIcon({ icon: 'alert', iconSize: 22, tint: this.palette.dangerStrong });
              Text(this.copy().failedTitle)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.dangerStrong)
                .textAlign(TextAlign.Center);
              Text(this.copy().failedDetail)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);
              Button(this.copy().tryAgain)
                .height(36)
                .padding({ left: 18, right: 18 })
                .borderRadius(12)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.isOnline() ? this.palette.onFill : this.palette.ink3)
                .backgroundColor(this.isOnline() ? this.palette.control : this.palette.subtle)
                .enabled(this.isOnline())
                .onClick((): void => { void this.startSignIn(); });
            }
            .padding(18)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%')
            .alignItems(HorizontalAlign.Center);
          } else if (this.phase === 'waiting' && this.deviceCode.length > 0) {
            Text(this.copy().instructions)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .textAlign(TextAlign.Center)
              .width('100%');

            // Device code card
            Column({ space: 10 }) {
              Text(this.deviceCode)
                .fontFamily(MONO_FONT_FAMILY)
                .fontSize(scaledFont(28, this.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .letterSpacing(2)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textAlign(TextAlign.Center)
                .privacySensitive(true);

              Button() {
                Row({ space: 6 }) {
                  YuyuIcon({
                    icon: this.codeCopied ? 'check' : 'copy',
                    iconSize: 14,
                    tint: this.codeCopied ? this.palette.success : this.palette.ink,
                  });
                  Text(this.codeCopied ? this.copy().copied : this.copy().copyCode)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.codeCopied ? this.palette.success : this.palette.ink);
                }
              }
              .height(34)
              .padding({ left: 14, right: 14 })
              .borderRadius(12)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => { this.copyText(this.deviceCode, true); });
            }
            .padding(16)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.75, color: this.palette.line })
            .width('100%')
            .alignItems(HorizontalAlign.Center);

            // Verification page card
            Column({ space: 10 }) {
              Text(CODEX_DEVICE_PAGE)
                .fontFamily(MONO_FONT_FAMILY)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center)
                .width('100%');

              Row({ space: 8 }) {
                Button() {
                  Row({ space: 6 }) {
                    YuyuIcon({
                      icon: this.linkCopied ? 'check' : 'copy',
                      iconSize: 14,
                      tint: this.linkCopied ? this.palette.success : this.palette.ink,
                    });
                    Text(this.linkCopied ? this.copy().copied : this.copy().copyLink)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.linkCopied ? this.palette.success : this.palette.ink);
                  }
                }
                .height(34)
                .padding({ left: 14, right: 14 })
                .borderRadius(12)
                .backgroundColor(this.palette.subtle)
                .onClick((): void => { this.copyText(CODEX_DEVICE_PAGE, false); });
              }
            }
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%')
            .alignItems(HorizontalAlign.Center);

            Row({ space: 8 }) {
              TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 14 });
              Text(this.copy().waiting)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .justifyContent(FlexAlign.Center)
            .width('100%');
          } else {
            Column({ space: 12 }) {
              TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 22 });
              Text(this.copy().starting.replace('{host}', this.displayHost()))
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);
            }
            .padding(24)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%')
            .alignItems(HorizontalAlign.Center);
          }

          Text(this.copy().securityNote)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center)
            .width('100%');

          Text(this.copy().accountHint.replace('{host}', this.displayHost()))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center)
            .width('100%');
        }
        .padding({ left: 16, right: 16, top: 14, bottom: 16 })
        .width('100%');
      }
      .layoutWeight(1)
      .scrollBar(BarState.Off);

      Divider().color(this.palette.lineSubtle);

      // Footer buttons
      Row({ space: 10 }) {
        Button(this.isPending() ? this.copy().cancel : this.copy().close)
          .height(44)
          .borderRadius(12)
          .layoutWeight(1)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.cancelAndClose(); });

        if (this.phase === 'waiting' && this.deviceCode.length > 0) {
          Button() {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'external', iconSize: 15, tint: this.palette.onFill });
              Text(this.copy().openPage)
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.onFill);
            }
          }
          .height(44)
          .borderRadius(12)
          .layoutWeight(1)
          .backgroundColor(this.palette.control)
          .onClick((): void => { this.openVerificationPage(); });
        }
      }
      .padding({ left: 16, right: 16, top: 12, bottom: 16 })
      .width('100%');
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
