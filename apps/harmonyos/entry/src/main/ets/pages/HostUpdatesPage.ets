// Single-host Updates page (1:1 port of Kettu/Hosts/UpdatesPage.swift, iOS PR #46):
// - Current version, check, download, confirm (Now / When Idle / Cancel + unsaved-files guard),
//   restart, cancel, dismiss, release notes, and when new versions download and install.

import {
  DEFAULT_RESTART_TIMEOUT_MS,
  effectiveUpdatePhase,
  trackerIsRestarting,
  trackerIsRestartTimedOut,
  updateCanCancel,
  updateDownloadPercent,
  updateTargetVersion,
} from '@yuyu/kit';
import type {
  HostSettings,
  HostUpdateStatus,
  HostUpdateTrackerState,
  UpdateConfirmationAction,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast, toastFailure } from '../components/ToastOverlay';
import { SettingChoices } from '../components/SettingChoices';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { updateCheckComputerText, updateProcessingText } from '../yuyu/YuyuUpdateBatch';

@Component
export struct HostUpdatesPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink @Watch('syncRestart') store: AppStore;
  @Prop @Watch('syncRestart') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State checking: boolean = false;
  @State private restartTimedOut: boolean = false;
  private watchingRestart: boolean = false;
  private restartTimer: number = -1;
  private restartDeadline: number = 0;

  aboutToAppear(): void {
    this.watchingRestart = true;
    this.syncRestart();
    void this.store.loadHostAdminCore(this.hostId);
  }

  aboutToDisappear(): void {
    this.watchingRestart = false;
    clearTimeout(this.restartTimer);
    this.restartTimer = -1;
    this.restartDeadline = 0;
  }

  private syncRestart(): void {
    if (!this.watchingRestart) return;
    const tracker = this.tracker();
    const now = Date.now();
    this.restartTimedOut = trackerIsRestartTimedOut(tracker, now);
    const deadline = tracker.restartSession && !this.restartTimedOut
      ? tracker.restartSession.startedAt + DEFAULT_RESTART_TIMEOUT_MS : 0;
    if (deadline === this.restartDeadline) return;
    clearTimeout(this.restartTimer);
    this.restartDeadline = deadline;
    this.restartTimer = -1;
    if (deadline === 0) return;
    this.restartTimer = setTimeout((): void => {
      if (this.restartDeadline !== deadline) return;
      this.restartDeadline = 0;
      this.restartTimer = -1;
      this.syncRestart();
    }, deadline - now);
  }

  private retryRestartConnection(): () => void {
    const id = this.hostId;
    const pairing = this.store.hostPairingKey(id);
    const connection = this.store.hostConnectionGeneration(id);
    const started = this.tracker().restartSession?.startedAt;
    return (): void => {
      if (id !== this.hostId || pairing !== this.store.hostPairingKey(id) || this.store.hostOnline(id) ||
        connection !== this.store.hostConnectionGeneration(id) || started !== this.tracker().restartSession?.startedAt ||
        !this.watchingRestart || !this.restartTimedOut) return;
      toastFailure(this.store.reconnect(id), this.strings.language);
    };
  }

  private tracker(): HostUpdateTrackerState {
    const _rev = this.store.hostUpdatesRevision;
    void _rev;
    return this.store.hostUpdateTrackersByHost[this.hostId] ?? {};
  }

  private status(): HostUpdateStatus | undefined {
    return this.tracker().status;
  }

  private settings(): HostSettings | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId];
  }

  private supported(): boolean {
    const _rev = this.store.hostUpdatesRevision;
    void _rev;
    return this.store.hostUpdateSupportedByHost[this.hostId] !== false;
  }

  private releaseNotes(): string[] {
    const notes = this.status()?.readyNotes;
    if (notes === undefined) return [];
    const langKey = this.strings.language === 'zh-CN' ? 'zh-CN' : 'en';
    return notes[langKey] ?? notes['zh'] ?? notes['en'] ?? [];
  }

  private update(action: 'download' | 'restart' | 'dismiss' | 'dismissCompleted' | UpdateConfirmationAction): () => void {
    const hostId = this.hostId;
    const send = action === 'dismiss' || action === 'dismissCompleted' ?
      this.store.dismissHostUpdate(hostId, action === 'dismissCompleted') : this.store.updateAction(hostId, action);
    return (): void => {
      if (hostId === this.hostId) toastFailure(send(), this.strings.language);
    };
  }

  private async runCheck(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.store.checkHostUpdate(this.hostId);
    } catch (err) {
      showAppToast(rpcFailureWords(err, this.strings.language));
    } finally {
      this.checking = false;
    }
  }

  @Builder
  private DismissOffer() {
    if (this.store.canDismissHostUpdate(this.hostId)) {
      Button(hostAdminStrings(this.strings.language).updateDismiss)
        .height(42).padding({ left: 14, right: 14 }).borderRadius(12).fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
        .enabled(!this.store.hostUpdateBusy(this.hostId))
        .onClick(this.update('dismiss'));
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).updatesTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (!this.supported()) {
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'terminal', iconSize: 18, tint: this.palette.ink3 });
              Text(hostAdminStrings(this.strings.language).updateManualDaemon)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .padding(14).borderRadius(14).backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line }).width('100%');
          } else {
            // Version & status hero card
            Column({ space: 12 }) {
              Row() {
                Column({ space: 2 }) {
                  Text(hostAdminStrings(this.strings.language).updateCurrentVersion)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  Text(`v${this.status()?.current || this.store.hostById(this.hostId)?.version || '–'}`)
                    .fontSize(scaledFont(20, this.store.textSizeIndex)).fontWeight(600)
                    .fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (!this.restartTimedOut && (this.store.hostUpdateAccepted(this.hostId) ||
                  trackerIsRestarting(this.tracker()) || this.checking ||
                  this.status()?.stateKind === 'checking' || this.status()?.stateKind === 'downloading')) {
                  TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 18 });
                }
              }
              .width('100%');

              if (this.tracker().completedUpdate !== undefined) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'check-circle', iconSize: 17, tint: this.palette.success });
                  Text(`${hostAdminStrings(this.strings.language).updateCompleted}: v${this.tracker().completedUpdate!.fromVersion} → v${this.tracker().completedUpdate!.toVersion}`)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.success).layoutWeight(1);
                  Text(hostAdminStrings(this.strings.language).updateDismiss)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.control)
                    .enabled(!this.store.hostUpdateBusy(this.hostId))
                    .onClick(this.update('dismissCompleted'));
                }
                .padding(10).borderRadius(10).backgroundColor(this.palette.successTint).width('100%');
              }

              if (this.status() !== undefined) {
                if (this.restartTimedOut) {
                  Text(updateCheckComputerText(this.strings.language))
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
                  if (!this.store.hostOnline(this.hostId)) {
                    Button(this.strings.hostsReconnect)
                      .width('100%').height(42).borderRadius(12).fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                      .onClick(this.retryRestartConnection());
                  }
                } else if (this.store.hostUpdateAccepted(this.hostId)) {
                  Text(updateProcessingText(this.strings.language))
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                } else if (effectiveUpdatePhase(this.status()!) === 'restarting' || trackerIsRestarting(this.tracker())) {
                  Text(hostAdminStrings(this.strings.language).updateRestarting)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                } else if (this.status()!.stateKind === 'off') {
                  Text(this.status()!.offReason === 'development'
                    ? hostAdminStrings(this.strings.language).updateOffDev
                    : hostAdminStrings(this.strings.language).updateOffPkg)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                } else if (this.status()!.stateKind === 'downloading') {
                  Column({ space: 6 }) {
                    Text(`${hostAdminStrings(this.strings.language).updateDownloading} v${updateTargetVersion(this.status()!) ?? ''} · ${Math.round(updateDownloadPercent(this.status()!) ?? 0)}%`)
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                    Stack({ alignContent: Alignment.Start }) {
                      Row().width('100%').height(6).borderRadius(3).backgroundColor(this.palette.subtle);
                      Row().width(`${Math.round(updateDownloadPercent(this.status()!) ?? 0)}%`).height(6).borderRadius(3).backgroundColor(this.palette.control);
                    }.width('100%');
                  }.alignItems(HorizontalAlign.Start).width('100%');
                } else if (this.status()!.confirmation !== undefined) {
                  Column({ space: 8 }) {
                    Text(hostAdminStrings(this.strings.language).updateAwaitingConfirm)
                      .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.att);
                    if (this.status()!.confirmation!.busy.unsavedFiles > 0) {
                      Text(hostAdminStrings(this.strings.language).updateUnsavedWarning)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
                    }
                    Row({ space: 8 }) {
                      if (this.status()!.confirmation!.choices.includes('whenIdle')) {
                        Button(hostAdminStrings(this.strings.language).updateRestartWhenIdle)
                          .height(36).borderRadius(10).layoutWeight(1).fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                          .enabled(!this.store.hostUpdateBusy(this.hostId))
                          .onClick(this.update('whenIdle'));
                      }
                      if (this.status()!.confirmation!.choices.includes('now')) {
                        Button(hostAdminStrings(this.strings.language).updateRestartNow)
                          .height(36).borderRadius(10).layoutWeight(1).fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                          .enabled(!this.store.hostUpdateBusy(this.hostId))
                          .onClick(this.update('now'));
                      }
                    }.width('100%');
                  }.alignItems(HorizontalAlign.Start).width('100%');
                } else if (this.status()!.hostConfirmation !== undefined) {
                  Text(this.status()!.hostConfirmation!.kind === 'windows_system'
                    ? hostAdminStrings(this.strings.language).updateHostConfirmWindows
                    : hostAdminStrings(this.strings.language).updateHostConfirmMac)
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.att);
                } else if (this.status()!.restartWhenIdle !== undefined) {
                  Text(hostAdminStrings(this.strings.language).updateWaitingIdle)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                } else if (this.status()!.stateKind === 'ready') {
                  Column({ space: 10 }) {
                    Text(`${hostAdminStrings(this.strings.language).updateReadyLabel}: v${this.status()!.readyVersion ?? ''}`)
                      .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.success);
                    Row({ space: 10 }) {
                      Button(hostAdminStrings(this.strings.language).updateRestartToInstall)
                        .height(42).borderRadius(12).layoutWeight(1).fontSize(scaledFont(14, this.store.textSizeIndex))
                        .fontWeight(600).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                        .enabled(!this.store.hostUpdateBusy(this.hostId))
                        .onClick(this.update('restart'));
                      this.DismissOffer();
                    }.width('100%');
                  }.alignItems(HorizontalAlign.Start).width('100%');
                } else if (this.status()!.stateKind === 'available') {
                  Column({ space: 10 }) {
                    Text(`${hostAdminStrings(this.strings.language).updateAvailableLabel}: v${this.status()!.availableVersion ?? ''}`)
                      .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.control);
                    if ((this.status()!.availableMode ?? 'install') === 'install') {
                      Button(hostAdminStrings(this.strings.language).updateDownloadNow)
                        .width('100%').height(42).borderRadius(12).fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(600).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                        .enabled(!this.store.hostUpdateBusy(this.hostId))
                        .onClick(this.update('download'));
                    } else {
                      Text(hostAdminStrings(this.strings.language).updateLinkOnly)
                        .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                    }
                    this.DismissOffer();
                  }.alignItems(HorizontalAlign.Start).width('100%');
                } else if (this.status()!.stateKind === 'error') {
                  Text(this.status()!.errorMessage ?? yuyuUiCopy(this.strings.language).updateFailed)
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
                } else {
                  Text(hostAdminStrings(this.strings.language).updateUpToDate)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                }

                if (!this.store.hostUpdateAccepted(this.hostId) &&
                  updateCanCancel(this.status()!, this.store.deviceIdForHost(this.hostId)) &&
                  (this.status()!.confirmation === undefined || this.status()!.confirmation!.choices.includes('cancel'))) {
                  Button(hostAdminStrings(this.strings.language).updateCancel)
                    .width('100%').height(38).borderRadius(12).fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                    .enabled(!this.store.hostUpdateBusy(this.hostId))
                    .onClick(this.update('cancel'));
                }
              }

              Button(this.checking ? hostAdminStrings(this.strings.language).updateChecking : hostAdminStrings(this.strings.language).updateCheckNow)
                .width('100%').height(42).borderRadius(12)
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                .enabled(!this.checking && !this.store.hostUpdateBusy(this.hostId) &&
                  (!this.restartTimedOut || this.store.hostOnline(this.hostId)))
                .onClick((): void => { void this.runCheck(); });
            }
            .alignItems(HorizontalAlign.Start)
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%');

            // Release notes card
            if (this.releaseNotes().length > 0) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).updateReleaseNotes)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.ink3).padding({ left: 4 });
                Column({ space: 6 }) {
                  ForEach(this.releaseNotes(), (line: string, idx: number) => {
                    Text(`• ${line}`)
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .width('100%');
                  }, (_line: string, idx: number): string => `${idx}`);
                }
                .padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }
              .alignItems(HorizontalAlign.Start).width('100%');
            }

            if ((this.settings()?.updates.automatic ?? '').length > 0) {
              Column({ space: 10 }) {
                Text(hostAdminStrings(this.strings.language).updateAutomatic)
                  .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                SettingChoices({
                  choices: [
                    { value: 'download', label: hostAdminStrings(this.strings.language).updateAutomaticDownload },
                    { value: 'restart', label: hostAdminStrings(this.strings.language).updateAutomaticRestart },
                    { value: 'notify', label: hostAdminStrings(this.strings.language).updateAutomaticNotify },
                    { value: 'off', label: hostAdminStrings(this.strings.language).updateAutomaticOff },
                  ],
                  value: this.settings()?.updates.automatic ?? '',
                  palette: this.palette, textStep: this.store.textSizeIndex,
                  onPick: async (automatic: string): Promise<void> => {
                    await this.store.updateHostSettingsPatch(this.hostId, { updates: { automatic } });
                  },
                });
              }
              .alignItems(HorizontalAlign.Start)
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }
          }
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
