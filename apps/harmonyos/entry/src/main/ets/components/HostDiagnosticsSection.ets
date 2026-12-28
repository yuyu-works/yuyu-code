// Remote Host Diagnostics & Debug Mode UI (1:1 port of HostDiagnosticsSection.swift, iOS PR #90):
// - HostDiagnosticsBanners: live elapsed recording timer + Stop & Report + Debug Mode banner
// - HostDiagnosticsSection: Record steps, 24h Detailed Records toggle + hours remaining + Delete,
//   copyable Logs path, read-only Debug Mode status & ports, Restart normally on desktop hosts.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  formatRecordingElapsed,
  hostDebugSummaryPorts,
  hostVerboseHoursLeft,
  isHostVerboseActive,
} from '@yuyu/kit';
import type { HostDiagnosticsStatus, RecordedSpan } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatAppActionFailure } from '../state/ActionFeedback';
import { formatBotActionFailure } from '../state/BotActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { SettingSwitch } from './SettingSwitch';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';

@Component
export struct HostDiagnosticsBanners {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onStopAndReport: (span?: RecordedSpan) => void = () => {};
  onOpenDiagnostics: () => void = () => {};

  /** Now by the clock of the computer, which set these times. */
  @State nowMs: number = 0;
  @State stopping: boolean = false;
  private ticker: number = -1;

  aboutToAppear(): void {
    this.nowMs = this.store.hostClockNow(this.hostId);
    this.ticker = setInterval((): void => {
      if (this.diag()?.recording !== undefined) {
        this.nowMs = this.store.hostClockNow(this.hostId);
      }
    }, 1000);
  }

  aboutToDisappear(): void {
    clearInterval(this.ticker);
    this.ticker = -1;
  }

  private diag(): HostDiagnosticsStatus | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostDiagnosticsByHost[this.hostId];
  }

  private async stopAndOpenReport(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    try {
      const res = await this.store.stopDiagnosticsRecording(this.hostId);
      this.onStopAndReport(res?.span);
    } catch {
      this.onStopAndReport(undefined);
    } finally {
      this.stopping = false;
    }
  }

  build() {
    Column({ space: 8 }) {
      if (this.diag()?.recording !== undefined) {
        Row({ space: 10 }) {
          TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 16 });
          Column({ space: 2 }) {
            Text(hostAdminStrings(this.language).recordingBannerTitle)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink);
            Text(formatRecordingElapsed(this.diag()?.recording?.startedAt ?? this.nowMs, this.nowMs))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.fox);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Button(hostAdminStrings(this.language).stopAndReport)
            .height(32)
            .padding({ left: 12, right: 12 })
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(600)
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.fox)
            .borderRadius(16)
            .enabled(!this.stopping)
            .onClick((): void => { void this.stopAndOpenReport(); });
        }
        .padding(12)
        .borderRadius(14)
        .backgroundColor(this.palette.attTint)
        .border({ width: 0.75, color: this.palette.attRing })
        .width('100%');
      }

      if (this.diag()?.debugMode !== undefined) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'bug', iconSize: 16, tint: this.palette.warning });
          Column({ space: 2 }) {
            Text(hostAdminStrings(this.language).debugModeBanner)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink);
            if (hostDebugSummaryPorts(this.diag()!.debugMode!).length > 0) {
              Text(`${hostAdminStrings(this.language).debugModePorts}: ${hostDebugSummaryPorts(this.diag()!.debugMode!).join(', ')}`)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
        }
        .padding(12)
        .borderRadius(14)
        .backgroundColor(this.palette.warningTint)
        .border({ width: 0.5, color: this.palette.warning })
        .width('100%')
        .onClick((): void => this.onOpenDiagnostics());
      }
    }
    .width('100%');
  }
}

@Component
export struct HostDiagnosticsSection {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenReport: (span?: RecordedSpan) => void = () => {};

  /** Now by the clock of the computer, which set these times. */
  @State nowMs: number = 0;
  @State busy: boolean = false;
  @State confirmDeleteVerbose: boolean = false;
  @State confirmRestartNormally: boolean = false;
  private ticker: number = -1;

  aboutToAppear(): void {
    this.nowMs = this.store.hostClockNow(this.hostId);
    void this.store.refreshHostDiagnostics(this.hostId).catch((): void => {});
    this.ticker = setInterval((): void => {
      if (this.diag()?.recording !== undefined) {
        this.nowMs = this.store.hostClockNow(this.hostId);
      }
    }, 1000);
  }

  aboutToDisappear(): void {
    clearInterval(this.ticker);
    this.ticker = -1;
  }

  private diag(): HostDiagnosticsStatus {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostDiagnosticsByHost[this.hostId] ?? {};
  }

  /** Until when the computer keeps detailed records, which is one of its settings. */
  private verboseUntil(): number | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId]?.diagnostics?.verboseUntil;
  }

  private isDesktopHost(): boolean {
    const details = this.store.hostDetailsByHost[this.hostId];
    return details === undefined || details.kind !== 'daemon';
  }

  private copyPath(path: string): void {
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, path);
      void board.setData(data).then((): void => {
        showAppToast(hostAdminStrings(this.language).copied, '', undefined, 'copy');
      }).catch((): void => {});
    } catch {
      // Clipboard unavailable.
    }
  }

  private async toggleRecording(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const wasRecording = this.diag().recording !== undefined;
    try {
      if (wasRecording) {
        const res = await this.store.stopDiagnosticsRecording(this.hostId);
        this.onOpenReport(res?.span);
      } else {
        await this.store.startDiagnosticsRecording(this.hostId);
        this.nowMs = this.store.hostClockNow(this.hostId);
      }
    } catch (error) {
      showAppToast(
        formatAppActionFailure(
          wasRecording ? 'diagnostics_stop_recording' : 'diagnostics_start_recording',
          error as BotActionError,
          this.language,
        ),
        '',
        undefined,
        'alert',
        4.5,
      );
    } finally {
      this.busy = false;
    }
  }

  private async deleteVerbose(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.store.clearDiagnosticsVerbose(this.hostId);
      this.confirmDeleteVerbose = false;
    } catch (error) {
      showAppToast(formatBotActionFailure('', error as BotActionError, this.language), '', undefined, 'alert');
    } finally {
      this.busy = false;
    }
  }

  private async restartNormally(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.store.restartHostNormally(this.hostId);
      this.confirmRestartNormally = false;
    } catch (error) {
      showAppToast(formatBotActionFailure('', error as BotActionError, this.language), '', undefined, 'alert');
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column({ space: 12 }) {
      Text(hostAdminStrings(this.language).diagnosticsSectionTitle)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });

      Column() {
        // Row 1: Record steps to reproduce
        Row({ space: 10 }) {
          YuyuIcon({
            icon: this.diag().recording !== undefined ? 'stop-circle' : 'activity',
            iconSize: 18,
            tint: this.diag().recording !== undefined ? this.palette.fox : this.palette.control,
          });
          Column({ space: 2 }) {
            Text(this.diag().recording !== undefined
              ? hostAdminStrings(this.language).stopAndReport
              : hostAdminStrings(this.language).recordStepsTitle)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.diag().recording !== undefined ? this.palette.fox : this.palette.ink);
            Text(this.diag().recording !== undefined
              ? `${hostAdminStrings(this.language).recordingBannerTitle} · ${formatRecordingElapsed(this.diag().recording!.startedAt, this.nowMs)}`
              : hostAdminStrings(this.language).recordStepsSubtitle)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.busy) {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16 });
          } else {
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
          }
        }
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .width('100%')
        .onClick((): void => { void this.toggleRecording(); });

        Divider().color(this.palette.lineSubtle).margin({ left: 14 });

        // Row 2: Open problem report form directly
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'alert-circle', iconSize: 18, tint: this.palette.ink2 });
          Text(hostAdminStrings(this.language).reportOpenForm)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
        }
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .width('100%')
        .onClick((): void => this.onOpenReport(undefined));

        Divider().color(this.palette.lineSubtle).margin({ left: 14 });

        // Row 3: Detailed records (24h toggle + hours remaining)
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(hostAdminStrings(this.language).detailedRecordsTitle)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontColor(this.palette.ink);
            Text(isHostVerboseActive(this.verboseUntil(), this.nowMs)
              ? `${hostVerboseHoursLeft(this.verboseUntil(), this.nowMs)} ${hostAdminStrings(this.language).detailedRecordsHoursLeft}`
              : hostAdminStrings(this.language).detailedRecordsSubtitle)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(isHostVerboseActive(this.verboseUntil(), this.nowMs) ? this.palette.control : this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          SettingSwitch({
            on: isHostVerboseActive(this.verboseUntil(), this.nowMs),
            usable: !this.busy,
            onColor: this.palette.switchOn, track: this.palette.track,
            onSet: async (isOn: boolean): Promise<void> => {
              await this.store.setDiagnosticsVerbose(this.hostId, isOn);
              this.nowMs = Date.now();
              this.confirmDeleteVerbose = false;
            },
          });
        }
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .width('100%');

        if (this.diag().canClearVerbose === true && !isHostVerboseActive(this.verboseUntil(), this.nowMs)) {
          Divider().color(this.palette.lineSubtle).margin({ left: 14 });
          if (this.confirmDeleteVerbose) {
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.language).deleteRecordsConfirm)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink2);
              Row({ space: 8 }) {
                Button(hostAdminStrings(this.language).cancel)
                  .height(32).fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(10)
                  .onClick((): void => { this.confirmDeleteVerbose = false; });
                Button(hostAdminStrings(this.language).deleteRecords)
                  .height(32).fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong).borderRadius(10)
                  .onClick((): void => { void this.deleteVerbose(); });
              }
            }
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .width('100%');
          } else {
            Row() {
              Text(hostAdminStrings(this.language).deleteRecords)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.dangerStrong);
            }
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .width('100%')
            .onClick((): void => { this.confirmDeleteVerbose = true; });
          }
        }

        // Row 4: Copyable Logs folder path
        if (this.diag().logsPath !== undefined && (this.diag().logsPath ?? '').length > 0) {
          Divider().color(this.palette.lineSubtle).margin({ left: 14 });
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(hostAdminStrings(this.language).logsPathTitle)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink3);
              Text(this.diag().logsPath ?? '')
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            YuyuIcon({ icon: 'copy', iconSize: 16, tint: this.palette.control });
          }
          .padding({ left: 14, right: 14, top: 11, bottom: 11 })
          .width('100%')
          .onClick((): void => this.copyPath(this.diag().logsPath ?? ''));
        }

        // Row 5: Read-only Debug Mode status & open ports + Restart normally (desktop only)
        Divider().color(this.palette.lineSubtle).margin({ left: 14 });
        Column({ space: 8 }) {
          Row({ space: 10 }) {
            YuyuIcon({
              icon: 'bug',
              iconSize: 17,
              tint: this.diag().debugMode !== undefined ? this.palette.warning : this.palette.ink3,
            });
            Column({ space: 2 }) {
              Text(hostAdminStrings(this.language).debugModeTitle)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontColor(this.palette.ink);
              if (this.diag().debugMode !== undefined) {
                Text(hostDebugSummaryPorts(this.diag().debugMode!).length > 0
                  ? `${hostAdminStrings(this.language).debugModePorts}: ${hostDebugSummaryPorts(this.diag().debugMode!).join(', ')}`
                  : hostAdminStrings(this.language).debugModeBanner)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.warning);
              } else {
                Text(hostAdminStrings(this.language).debugModeOff)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
          }
          .width('100%');

          if (this.diag().debugMode !== undefined && this.isDesktopHost()) {
            if (this.confirmRestartNormally) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.language).restartNormallyConfirm)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
                Row({ space: 8 }) {
                  Button(hostAdminStrings(this.language).cancel)
                    .height(32).fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(10)
                    .onClick((): void => { this.confirmRestartNormally = false; });
                  Button(hostAdminStrings(this.language).restartNormally)
                    .height(32).fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor('#FFFFFF').backgroundColor(this.palette.control).borderRadius(10)
                    .onClick((): void => { void this.restartNormally(); });
                }
              }
              .alignItems(HorizontalAlign.Start)
              .width('100%');
            } else {
              Button(hostAdminStrings(this.language).restartNormally)
                .height(34)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor('#FFFFFF')
                .backgroundColor(this.palette.control)
                .borderRadius(10)
                .enabled(!this.busy)
                .onClick((): void => { this.confirmRestartNormally = true; });
            }
          }
        }
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 14, right: 14, top: 11, bottom: 12 })
        .width('100%');
      }
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .width('100%');
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%');
  }
}
