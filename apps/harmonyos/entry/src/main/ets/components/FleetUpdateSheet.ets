// Multi-host Fleet Update banner & sheet (1:1 port of FleetUpdateSheet.swift, iOS PR #46).

import type {
  FleetHostSnapshot,
  FleetUpdateStrategy,
  FleetUpdateSummary,
  UpdateConfirmationAction,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { showAppAlert } from '../state/AppAlert';
import type { AgentUpdateGroup, AgentUpdateTarget } from '../yuyu/parity/YuyuAgentUpdates';
import { computersWords } from '../yuyu/parity/YuyuComputersText';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { downloadOnlyUnsupportedText, supportedFleetStrategy, updateProcessingText } from '../yuyu/YuyuUpdateBatch';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

@Component
export struct FleetUpdateBanner {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenSheet: () => void = () => {};

  private summary(): FleetUpdateSummary {
    const _rev = this.store.hostUpdatesRevision;
    void _rev;
    return this.store.fleetUpdateSummary();
  }

  private visible(): boolean {
    const sum = this.summary();
    return sum.overallPhase !== 'idle' || sum.primaryHosts.length > 0;
  }

  private headline(): string {
    const s = hostAdminStrings(this.language);
    const sum = this.summary();
    if (sum.overallPhase === 'checking') return s.updateChecking;
    if (sum.overallPhase === 'attention') return s.fleetBannerAttention;
    if (sum.overallPhase === 'running') return s.fleetBannerRunning;
    if (sum.overallPhase === 'done') return s.fleetBannerDone;
    const ver = sum.highestTargetVersion !== undefined ? ` v${sum.highestTargetVersion}` : '';
    return `${s.fleetBannerAvailable}${ver}`;
  }

  private subtitle(): string {
    const sum = this.summary();
    const total = sum.primaryHosts.length;
    if (this.language === 'zh-CN') {
      if (sum.overallPhase === 'done') return `${sum.updatedCount} 台电脑已更新`;
      if (sum.attentionCount > 0) return `${sum.attentionCount} 台需要确认`;
      return `${total} 台电脑可更新`;
    }
    if (sum.overallPhase === 'done') return `${sum.updatedCount} updated`;
    if (sum.attentionCount > 0) return `${sum.attentionCount} need confirmation`;
    return `${total} computer${total === 1 ? '' : 's'}`;
  }

  build() {
    if (this.visible()) {
      Row({ space: 10 }) {
        if (this.summary().overallPhase === 'running' || this.summary().overallPhase === 'checking') {
          TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 16 });
        } else {
          YuyuIcon({
            icon: this.summary().overallPhase === 'done' ? 'check-circle'
              : this.summary().overallPhase === 'attention' ? 'alert' : 'download',
            iconSize: 18,
            tint: this.summary().overallPhase === 'done' ? this.palette.success
              : this.summary().overallPhase === 'attention' ? this.palette.att : this.palette.control,
          });
        }
        Column({ space: 2 }) {
          Text(this.headline())
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Text(this.subtitle())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
      }
      .padding({ left: 14, right: 14, top: 11, bottom: 11 })
      .borderRadius(14)
      .backgroundColor(this.summary().overallPhase === 'attention' ? this.palette.attTint
        : this.summary().overallPhase === 'done' ? this.palette.successTint : this.palette.controlTint)
      .border({
        width: 0.5,
        color: this.summary().overallPhase === 'attention' ? this.palette.attRing
          : this.summary().overallPhase === 'done' ? this.palette.success : this.palette.control,
      })
      .width('100%')
      .onClick((): void => this.onOpenSheet());
    }
  }
}

@Component
export struct FleetUpdateSheet {
  @ObjectLink store: AppStore;
  @Prop showAgentUpdates: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onClose: () => void = () => {};

  @State showSkipped: boolean = false;
  @State private agentCheckError: string = '';
  private asking?: AgentUpdateGroup;

  aboutToAppear(): void {
    if (this.store.fleetStrategy === 'downloadOnly') {
      this.store.refreshFleetHostDetails();
    }
  }

  aboutToDisappear(): void {
    this.asking = undefined;
  }

  private agents(): AgentUpdateGroup[] {
    if (!this.showAgentUpdates) return [];
    const revision = this.store.hostAdminRevision;
    void revision;
    return this.store.agentUpdates().groups();
  }

  private canUpdateAll(): boolean {
    return this.canUpdateComputers() || this.agents().some(group => group.canUpdate);
  }

  private updateAllAction(): () => void {
    const computers = this.canUpdateComputers() ? this.store.fleetUpdateAction() : undefined;
    const agents = this.agents().filter(group => group.canUpdate);
    return (): void => {
      computers?.();
      if (agents.length) this.store.agentUpdates().start(agents);
    };
  }

  private checkAll(): void {
    void this.store.fleetCheckAll();
    if (!this.showAgentUpdates) return;
    this.agentCheckError = '';
    void this.store.agentUpdates().check().catch((error: Error): void => {
      this.agentCheckError = error.message;
    });
  }

  private agentState(row: AgentUpdateTarget): string {
    const words = computersWords(this.language);
    const admin = hostAdminStrings(this.language);
    if (row.phase === 'waiting') return admin.updateWaitingIdle;
    if (row.phase === 'updating') return words.updatingAgent;
    if (row.phase === 'failed') return row.error ? words.agentUpdateFailed + ' · ' + row.error : words.agentUpdateFailed;
    if (row.phase === 'updated') return admin.updateCompleted;
    return '';
  }

  private askUpdate(group: AgentUpdateGroup): void {
    if (this.asking || !this.showAgentUpdates) return;
    const targets = this.store.agentUpdates().eligible(group);
    if (!targets.length) return;
    const shown: AgentUpdateGroup = { name: group.name, targets, pending: group.pending,
      canUpdate: group.canUpdate, retry: group.retry };
    this.asking = shown;
    const words = computersWords(this.language);
    const admin = hostAdminStrings(this.language);
    const lines = targets.map((row: AgentUpdateTarget): string => {
      const version = (row.from || admin.unknown) + ' → ' + row.to;
      return row.computer + ' · ' + row.name + ' ' + version + (row.command ? '\n' + row.command : '');
    });
    const current = (): boolean => this.asking === shown;
    const dismiss = (): void => { if (current()) this.asking = undefined; };
    showAppAlert(this.getUIContext(), {
      title: words.confirmAgentUpdate,
      message: lines.join('\n\n') + '\n\n' + words.waitForSessions,
      primaryButton: { value: admin.cancel, action: dismiss },
      secondaryButton: { value: group.retry ? admin.retry : words.updateAgent, action: (): void => {
        dismiss();
        this.store.agentUpdates().start([shown]);
      } },
    }, current, dismiss);
  }

  @Builder
  private AgentRow(group: AgentUpdateGroup) {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        Text(group.name)
          .fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).layoutWeight(1);
        if (group.canUpdate) {
          Button(group.retry ? hostAdminStrings(this.language).retry : computersWords(this.language).updateAgent)
            .height(34).padding({ left: 14, right: 14 })
            .fontSize(scaledFont(13, this.textSizeIndex)).fontWeight(600)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint).borderRadius(17)
            .onClick((): void => this.askUpdate(group));
        }
      }.width('100%');
      ForEach(group.targets, (target: AgentUpdateTarget) => {
        Column({ space: 3 }) {
          Text(target.computer)
            .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink);
          Text(`${target.from || hostAdminStrings(this.language).unknown} → ${target.to}`)
            .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
          if (target.phase !== 'available') {
            Text(this.agentState(target))
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(target.phase === 'failed' ? this.palette.dangerStrong : this.palette.ink2);
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }, (target: AgentUpdateTarget): string => JSON.stringify(target));
    }
    .width('100%').padding(12).borderRadius(12)
    .backgroundColor(this.palette.subtle);
  }

  private summary(): FleetUpdateSummary {
    const _rev = this.store.hostUpdatesRevision;
    void _rev;
    return this.store.fleetUpdateSummary();
  }

  /** Computers whose last request failed, without those whose own row says why. */
  private failures(): FleetHostSnapshot[] {
    return this.summary().hosts.filter((host: FleetHostSnapshot): boolean => {
      const reason = this.store.hostUpdateErrorByHost[host.id];
      return reason !== undefined && !(host.phase === 'failed' && host.error === reason);
    });
  }

  private update(id: string, action: 'download' | 'downloadOnly' | 'restart' | UpdateConfirmationAction): () => void {
    const send = this.store.updateAction(id, action);
    return (): void => { void send().catch((): void => {}); };
  }

  private canUpdateComputers(): boolean {
    return supportedFleetStrategy(this.store.fleetStrategy) && this.summary().triggerableCount > 0;
  }

  private canCheck(): boolean {
    return this.summary().hosts.some((item: FleetHostSnapshot): boolean =>
      this.store.hostOnline(item.id) && !this.store.hostUpdateBusy(item.id) && this.store.hostUpdateSupportedByHost[item.id] !== false);
  }

  private phaseLabel(host: FleetHostSnapshot): string {
    const s = hostAdminStrings(this.language);
    if (host.phase === 'downloading' && this.store.hostUpdateAccepted(host.id)) return updateProcessingText(this.language);
    switch (host.phase) {
      case 'checking': return s.updateChecking;
      case 'available': return host.targetVersion ? `v${host.targetVersion}` : s.updateAvailableLabel;
      case 'downloading': return `${s.updateDownloading} ${host.downloadPercent}%`;
      case 'ready': return s.updateReadyLabel;
      case 'awaitingConfirmation': return s.updateAwaitingConfirm;
      case 'waitingForIdle': return s.updateWaitingIdle;
      case 'awaitingHostConfirmation': return s.updateAwaitingHostConfirm;
      case 'restarting': return host.restartTimedOut ? s.updateRestartTimedOut : s.updateRestarting;
      case 'updated': return `${s.updateCompleted} · v${host.currentVersion}`;
      case 'failed': return host.error ?? s.unknown;
      case 'upToDate': return s.updateUpToDate;
      case 'skipped': {
        if (host.skipReason === 'offline') return s.offline;
        if (host.skipReason === 'development') return s.updateOffDev;
        if (host.skipReason === 'packageManager') return s.updateOffPkg;
        if (host.skipReason === 'manualDaemon') return s.updateManualDaemon;
        if (host.skipReason === 'linkOnly') return s.updateLinkOnly;
        return s.updateUpToDate;
      }
      default: return s.unknown;
    }
  }

  @Builder
  private StrategyPill(strategy: FleetUpdateStrategy, label: string) {
    Button(label)
      .height(30)
      .padding({ left: 10, right: 10 })
      .fontSize(scaledFont(12, this.textSizeIndex))
      .fontWeight(this.store.fleetStrategy === strategy ? 600 : FontWeight.Normal)
      .fontColor(this.store.fleetStrategy === strategy ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(this.store.fleetStrategy === strategy ? this.palette.control : this.palette.subtle)
      .borderRadius(15)
      .onClick((): void => this.store.setFleetUpdateStrategy(strategy));
  }

  @Builder
  private HostRow(item: FleetHostSnapshot) {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(item.name)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .maxLines(1);
            Text(`v${item.currentVersion}`)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
          }
          Text(this.phaseLabel(item))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(item.phase === 'failed' ? this.palette.dangerStrong
              : item.phase === 'awaitingConfirmation' || item.phase === 'awaitingHostConfirmation' ? this.palette.att
                : item.phase === 'updated' ? this.palette.success : this.palette.ink2);
          if (item.downloadOnlyUnsupported) {
            Text(downloadOnlyUnsupportedText(this.language))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (item.phase === 'downloading' || item.phase === 'restarting' || item.phase === 'checking') {
          TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 16 });
        } else if (item.phase === 'ready') {
          Button(hostAdminStrings(this.language).updateRestartNow)
            .height(28).padding({ left: 10, right: 10 })
            .fontSize(scaledFont(12, this.textSizeIndex)).fontWeight(600)
            .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(14)
            .enabled(!this.store.hostUpdateBusy(item.id))
            .onClick(this.update(item.id, 'restart'));
        } else if ((item.phase === 'available' || item.phase === 'failed') && !item.downloadOnlyUnsupported) {
          Button(hostAdminStrings(this.language).updateDownloadNow)
            .height(28).padding({ left: 10, right: 10 })
            .fontSize(scaledFont(12, this.textSizeIndex)).fontWeight(600)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint).borderRadius(14)
            .enabled(!this.store.hostUpdateBusy(item.id))
            .onClick(this.update(item.id, this.store.fleetStrategy === 'downloadOnly' ? 'downloadOnly' : 'download'));
        }
      }
      .width('100%');

      if (item.phase === 'downloading' && !this.store.hostUpdateAccepted(item.id)) {
        Stack({ alignContent: Alignment.Start }) {
          Row().width('100%').height(4).borderRadius(2).backgroundColor(this.palette.subtle);
          Row().width(`${item.downloadPercent}%`).height(4).borderRadius(2).backgroundColor(this.palette.control);
        }
        .width('100%');
      }

      if (item.phase === 'awaitingConfirmation' && item.confirmation !== undefined) {
        Column({ space: 6 }) {
          if (item.unsavedFiles > 0) {
            Text(hostAdminStrings(this.language).updateUnsavedWarning)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.warning);
          }
          Row({ space: 8 }) {
            if (item.confirmation.choices.includes('whenIdle')) {
              Button(hostAdminStrings(this.language).updateRestartWhenIdle)
                .height(30).padding({ left: 10, right: 10 }).fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                .enabled(!this.store.hostUpdateBusy(item.id))
                .onClick(this.update(item.id, 'whenIdle'));
            }
            if (item.confirmation.choices.includes('now')) {
              Button(hostAdminStrings(this.language).updateRestartNow)
                .height(30).padding({ left: 10, right: 10 }).fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
                .enabled(!this.store.hostUpdateBusy(item.id))
                .onClick(this.update(item.id, 'now'));
            }
            if (item.confirmation.choices.includes('cancel')) {
              Button(hostAdminStrings(this.language).cancel)
                .height(30).padding({ left: 10, right: 10 }).fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint).borderRadius(12)
                .enabled(!this.store.hostUpdateBusy(item.id))
                .onClick(this.update(item.id, 'cancel'));
            }
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%');
      }

      if (item.phase === 'awaitingHostConfirmation' && item.hostConfirmation !== undefined) {
        Text(item.hostConfirmation.kind === 'windows_system'
          ? hostAdminStrings(this.language).updateHostConfirmWindows
          : hostAdminStrings(this.language).updateHostConfirmMac)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.att);
      }

      if (item.phase === 'waitingForIdle' || (item.phase === 'downloading' && !this.store.hostUpdateAccepted(item.id))) {
        Row() {
          Text(hostAdminStrings(this.language).updateCancel)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.dangerStrong)
            .enabled(!this.store.hostUpdateBusy(item.id))
            .onClick(this.update(item.id, 'cancel'));
        }
        .width('100%');
      }
    }
    .padding(12)
    .borderRadius(12)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .width('100%');
  }

  build() {
    Column({ space: 14 }) {
      // Header
      Row() {
        Text(this.showAgentUpdates ? hostAdminStrings(this.language).hostManageUpdates :
          hostAdminStrings(this.language).fleetSheetTitle)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Blank();
        Button(hostAdminStrings(this.language).close)
          .height(32).padding({ left: 12, right: 12 })
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle).borderRadius(16)
          .onClick((): void => this.onClose());
      }
      .width('100%');

      // Strategy row
      Row({ space: 8 }) {
        Text(hostAdminStrings(this.language).fleetStrategyLabel)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3);
        this.StrategyPill('whenIdle', hostAdminStrings(this.language).fleetStrategyWhenIdle);
        this.StrategyPill('now', hostAdminStrings(this.language).fleetStrategyNow);
        this.StrategyPill('downloadOnly', hostAdminStrings(this.language).fleetStrategyDownloadOnly);
      }
      .width('100%');

      // Action buttons
      Row({ space: 10 }) {
        Button(hostAdminStrings(this.language).fleetCheckAll)
          .height(38)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .enabled(!this.store.fleetCheckingAll && this.canCheck())
          .layoutWeight(1)
          .onClick((): void => this.checkAll());

        Button(hostAdminStrings(this.language).fleetUpdateAll)
          .height(38)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.canUpdateAll() ? this.palette.onFill : this.palette.ink)
          .backgroundColor(this.canUpdateAll() ? this.palette.control : this.palette.disabled)
          .borderRadius(12)
          .enabled(this.canUpdateAll())
          .layoutWeight(1)
          .onClick(this.updateAllAction());
      }
      .width('100%');

      // The sheet covers the toasts, so what failed is said here.
      ForEach(this.failures(), (item: FleetHostSnapshot) => {
        Text(`${item.name}: ${this.store.hostUpdateErrorByHost[item.id]}`)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }, (item: FleetHostSnapshot): string => `${item.id}:${this.store.hostUpdateErrorByHost[item.id]}`);

      Scroll() {
        Column({ space: 10 }) {
          ForEach(this.summary().primaryHosts, (item: FleetHostSnapshot) => {
            this.HostRow(item);
          }, (item: FleetHostSnapshot): string => `${item.id}:${item.phase}:${item.downloadPercent}:${this.store.hostUpdatesRevision}`);

          if (this.showAgentUpdates && (this.agents().length || this.agentCheckError)) {
            Text(computersWords(this.language).agentUpdates)
              .fontSize(scaledFont(14, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink2)
              .width('100%').padding({ top: 6 });
            if (this.agentCheckError) {
              Text(this.agentCheckError)
                .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.dangerStrong).width('100%');
            }
            ForEach(this.agents(), (group: AgentUpdateGroup) => {
              this.AgentRow(group);
            }, (group: AgentUpdateGroup): string => JSON.stringify(group));
          }

          if (this.summary().skippedHosts.length > 0) {
            Row({ space: 6 }) {
              Text(`${hostAdminStrings(this.language).fleetSkippedSection} (${this.summary().skippedHosts.length})`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink3);
              Blank();
              YuyuIcon({ icon: this.showSkipped ? 'chevron-up' : 'chevron-down', iconSize: 13, tint: this.palette.ink3 });
            }
            .width('100%')
            .padding({ top: 6, bottom: 4 })
            .onClick((): void => { this.showSkipped = !this.showSkipped; });

            if (this.showSkipped) {
              ForEach(this.summary().skippedHosts, (item: FleetHostSnapshot) => {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(item.name).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
                    Text(this.phaseLabel(item)).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                  Text(`v${item.currentVersion}`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3);
                }
                .padding(11)
                .borderRadius(12)
                .backgroundColor(this.palette.subtle)
                .width('100%');
              }, (item: FleetHostSnapshot): string => `skip:${item.id}:${item.phase}`);
            }
          }
        }
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .padding(16)
    .backgroundColor(this.palette.desk)
    .width('100%')
    .height('100%');
  }
}
