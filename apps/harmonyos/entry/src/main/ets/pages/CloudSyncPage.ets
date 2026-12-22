// Cloud Sync management page (`g11-computers`) — 1:1 parity with mobile hi-fi & iOS PR #222.
// Displays E2EE sync status, Sync Now (TurnDots), 6-digit SAS key transfer verification,
// executable config approvals, encrypted vault storage bar & fingerprint, and all 13 synced domains (including Memory).

import { pasteboard } from '@kit.BasicServicesKit';
import type {
  HostConfigSyncState,
  HostSummary,
  HostSyncConflict,
  HostSyncKeyHandoffRequest,
  HostSyncPendingApproval,
} from '@yuyu/kit';
import {
  formatDiskBytes,
  SYNC_APPROVALS_FEATURE,
  SYNC_CORE_DOMAIN_KEYS,
  SYNC_OPTIONAL_DOMAIN_KEYS,
  syncActiveHandoff,
  syncFullCommandLine,
  syncPendingApprovals,
  syncPendingAttentionCount,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import {
  answerCloudSyncKeyHandoff,
  fetchCloudSyncStatus,
  isSyncRpcRestrictedError,
  requestCloudSyncHandoff,
  resolveCloudSyncGateItems,
  SyncRpcCaller,
  triggerCloudSyncNow,
} from '../state/RemoteFilesSyncProtocol';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings, syncDomainLabel } from '../theme/ProvidersThemesStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

@Component
export struct CloudSyncPage {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textScaleIndex: number = 2;
  onBack: () => void = () => {};

  @State loading: boolean = false;
  @State syncingNow: boolean = false;
  @State loadError: string = '';
  @State syncState: HostConfigSyncState | null = null;

  // Executable approval sheet
  @State execSheetOpen: boolean = false;
  @State selectedGateIds: string[] = [];
  @State busyApproval: boolean = false;

  // SAS key transfer sheet
  @State sasSheetOpen: boolean = false;
  @State requestingHandoff: boolean = false;

  aboutToAppear(): void {
    void this.reload();
  }

  private host(): HostSummary | undefined {
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.hosts[i].id === this.hostId) return this.store.hosts[i];
    }
    return undefined;
  }

  private isOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  /** Whether this computer takes approvals from a phone. Without it they are confirmed on the computer. */
  private canApprove(): boolean {
    return this.store.hostWelcomeFeatures(this.hostId).includes(SYNC_APPROVALS_FEATURE);
  }

  private rpc(): SyncRpcCaller {
    return (method: string, params: Object | null): Promise<Object | null> =>
      this.store.requestHost(this.hostId, method, params);
  }

  private async reload(): Promise<void> {
    if (!this.isOnline()) return;
    this.loading = true;
    this.loadError = '';
    try {
      this.syncState = await fetchCloudSyncStatus(this.rpc());
    } catch (err) {
      this.loadError = (err as Error).message;
    } finally {
      this.loading = false;
    }
  }

  private async runSyncNow(): Promise<void> {
    if (this.syncingNow || !this.isOnline()) return;
    this.syncingNow = true;
    try {
      this.syncState = await triggerCloudSyncNow(this.rpc());
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.syncingNow = false;
    }
  }

  private async startKeyTransfer(): Promise<void> {
    if (this.requestingHandoff || !this.isOnline()) return;
    this.requestingHandoff = true;
    try {
      const handoff = await requestCloudSyncHandoff(this.rpc());
      await this.reload();
      if (handoff !== undefined) {
        this.openKeyTransfer();
      }
    } catch (err) {
      const msg = (err as Error).message;
      this.store.showToast(
        isSyncRpcRestrictedError(msg) ? providersThemesStrings(this.lang).syncLocalOnlyHint : msg,
        '',
        undefined,
        'alert',
      );
    } finally {
      this.requestingHandoff = false;
    }
  }

  private async answerHandoff(h: HostSyncKeyHandoffRequest, approve: boolean): Promise<void> {
    if (this.busyApproval) return;
    this.busyApproval = true;
    try {
      this.syncState = await answerCloudSyncKeyHandoff(this.rpc(), h.id, approve);
      this.sasSheetOpen = false;
    } catch (err) {
      const msg = (err as Error).message;
      this.store.showToast(
        isSyncRpcRestrictedError(msg) ? providersThemesStrings(this.lang).syncLocalOnlyHint : msg,
        '',
        undefined,
        'alert',
      );
    } finally {
      this.busyApproval = false;
    }
  }

  private openKeyTransfer(): void {
    if (this.canApprove()) this.sasSheetOpen = true;
  }

  private openExecutableReview(): void {
    if (this.syncState === null || !this.canApprove()) return;
    const items = syncPendingApprovals(this.syncState);
    const ids: string[] = [];
    for (let i = 0; i < items.length; i++) ids.push(items[i].id);
    this.selectedGateIds = ids;
    this.execSheetOpen = true;
  }

  private toggleGateId(id: string): void {
    if (this.selectedGateIds.includes(id)) {
      this.selectedGateIds = this.selectedGateIds.filter((x: string) => x !== id);
    } else {
      const next = this.selectedGateIds.slice();
      next.push(id);
      this.selectedGateIds = next;
    }
  }

  private async resolveGate(approve: boolean): Promise<void> {
    if (this.busyApproval || this.selectedGateIds.length === 0) return;
    this.busyApproval = true;
    try {
      this.syncState = await resolveCloudSyncGateItems(
        this.rpc(),
        approve ? this.selectedGateIds : [],
        approve ? [] : this.selectedGateIds,
      );
      this.execSheetOpen = false;
    } catch (err) {
      const msg = (err as Error).message;
      this.store.showToast(
        isSyncRpcRestrictedError(msg) ? providersThemesStrings(this.lang).syncLocalOnlyHint : msg,
        '',
        undefined,
        'alert',
      );
    } finally {
      this.busyApproval = false;
    }
  }

  private domainEnabled(s: HostConfigSyncState, key: string): boolean {
    if (s.domains.includes(key)) return true;
    if (s.coreDomains !== undefined) {
      for (let i = 0; i < s.coreDomains.length; i++) {
        if (s.coreDomains[i].key === key) return s.coreDomains[i].enabled;
      }
    }
    if (s.optionalDomains !== undefined) {
      for (let i = 0; i < s.optionalDomains.length; i++) {
        if (s.optionalDomains[i].key === key) return s.optionalDomains[i].enabled;
      }
    }
    return false;
  }

  private storageRatio(s: HostConfigSyncState): number {
    if (s.quotaBytes === undefined || s.quotaBytes <= 0) return 0;
    return Math.min(1, Math.max(0.02, s.usedBytes / s.quotaBytes));
  }

  private formatSasCode(raw: string): string {
    const digits = raw.replace(/\s+/g, '');
    if (digits.length === 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
    return raw;
  }

  private statusLabel(s: HostConfigSyncState): string {
    const copy = providersThemesStrings(this.lang);
    if (!s.hasKey) return copy.syncStatusUninitialized;
    if (!s.enabled) return copy.syncStatusDisabled;
    if (s.error !== undefined && s.error.length > 0) return copy.syncStatusError;
    if (s.status === 'syncing') return copy.syncStatusSyncing;
    return copy.syncStatusSynced;
  }

  private statusColor(s: HostConfigSyncState): string {
    if (!s.hasKey || (s.error !== undefined && s.error.length > 0)) return this.palette.danger;
    if (!s.enabled) return this.palette.ink3;
    if (s.status === 'syncing') return this.palette.fox;
    return this.palette.success;
  }

  private statusTint(s: HostConfigSyncState): string {
    if (!s.hasKey || (s.error !== undefined && s.error.length > 0)) return this.palette.dangerTint;
    if (!s.enabled) return this.palette.subtle;
    if (s.status === 'syncing') return this.palette.attTint;
    return this.palette.successTint;
  }

  private copyFingerprint(fp: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, fp);
      void pasteboard.getSystemPasteboard().setData(data);
      this.store.showToast(providersThemesStrings(this.lang).copied, '', undefined, 'copy');
    } catch {
      // Ignore clipboard failures.
    }
  }

  @Builder
  private ExecutableReviewSheet() {
    Column({ space: 14 }) {
      Text(providersThemesStrings(this.lang).syncExecutableReviewTitle)
        .fontSize(scaledFont(17, this.textScaleIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%')

      Text(providersThemesStrings(this.lang).syncExecutableReviewBody)
        .fontSize(scaledFont(13.5, this.textScaleIndex))
        .fontColor(this.palette.ink2)
        .width('100%')

      if (this.syncState !== null) {
        Scroll() {
          Column({ space: 10 }) {
            ForEach(syncPendingApprovals(this.syncState), (item: HostSyncPendingApproval) => {
              Column({ space: 6 }) {
                Row({ space: 10 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    if (this.selectedGateIds.includes(item.id)) {
                      YuyuIcon({ icon: 'check', iconSize: 12, tint: '#FFFFFF' })
                    }
                  }
                  .width(20)
                  .height(20)
                  .borderRadius(6)
                  .backgroundColor(this.selectedGateIds.includes(item.id) ? this.palette.switchOn : this.palette.card)
                  .border({
                    width: 1,
                    color: this.selectedGateIds.includes(item.id) ? this.palette.switchOn : this.palette.lineStrong,
                  })
                  .onClick(() => this.toggleGateId(item.id))

                  Column({ space: 2 }) {
                    Text(item.name)
                      .fontSize(scaledFont(14.5, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                    Text(`${syncDomainLabel(item.domain, this.lang)}${item.sourceDevice !== undefined ? ` · ${item.sourceDevice}` : ''}`)
                      .fontSize(scaledFont(12, this.textScaleIndex))
                      .fontColor(this.palette.ink3)
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)
                }
                .width('100%')

                Text(syncFullCommandLine(item))
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .width('100%')
                  .padding(8)
                  .borderRadius(8)
                  .backgroundColor(this.palette.subtle)
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.desk)
            }, (item: HostSyncPendingApproval) => item.id)
          }
          .width('100%')
        }
        .constraintSize({ maxHeight: 280 })
      }

      Row({ space: 10 }) {
        Button(providersThemesStrings(this.lang).syncRejectSelected)
          .layoutWeight(1)
          .height(42)
          .borderRadius(12)
          .fontColor(this.palette.danger)
          .backgroundColor(this.palette.dangerTint)
          .enabled(this.selectedGateIds.length > 0 && !this.busyApproval)
          .onClick(() => { void this.resolveGate(false); })

        Button() {
          if (this.busyApproval) {
            TurnDots({ phase: 'fetch', color: '#FFFFFF', dotGridSize: 14 })
          } else {
            Text(providersThemesStrings(this.lang).syncApproveSelected)
              .fontSize(scaledFont(14.5, this.textScaleIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFF')
          }
        }
        .layoutWeight(1)
        .height(42)
        .borderRadius(12)
        .backgroundColor(this.palette.control)
        .enabled(this.selectedGateIds.length > 0 && !this.busyApproval)
        .onClick(() => { void this.resolveGate(true); })
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: Math.max(24, this.bottomInset + 16) })
    .backgroundColor(this.palette.card)
  }

  @Builder
  private SasVerificationSheet() {
    Column({ space: 16 }) {
      if (this.syncState !== null && syncActiveHandoff(this.syncState) !== undefined) {
        Text(providersThemesStrings(this.lang).syncSasTitle)
          .fontSize(scaledFont(17, this.textScaleIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .width('100%')

        Text(providersThemesStrings(this.lang).syncSasBody
          .replace('{device}', (syncActiveHandoff(this.syncState) as HostSyncKeyHandoffRequest).fromDeviceName || yuyuUiCopy(this.lang).syncAnotherDevice))
          .fontSize(scaledFont(14, this.textScaleIndex))
          .fontColor(this.palette.ink2)
          .width('100%')

        Text(this.formatSasCode((syncActiveHandoff(this.syncState) as HostSyncKeyHandoffRequest).sasCode))
          .fontSize(32)
          .fontWeight(FontWeight.Bold)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.control)
          .letterSpacing(4)
          .width('100%')
          .textAlign(TextAlign.Center)
          .padding({ top: 18, bottom: 18 })
          .borderRadius(14)
          .backgroundColor(this.palette.primaryBg)

        Row({ space: 10 }) {
          Button(providersThemesStrings(this.lang).syncSasReject)
            .layoutWeight(1)
            .height(44)
            .borderRadius(12)
            .fontColor(this.palette.danger)
            .backgroundColor(this.palette.dangerTint)
            .enabled(!this.busyApproval)
            .onClick(() => {
              const h = this.syncState !== null ? syncActiveHandoff(this.syncState) : undefined;
              if (h !== undefined) void this.answerHandoff(h, false);
            })
          Button() {
            if (this.busyApproval) {
              TurnDots({ phase: 'fetch', color: '#FFFFFF', dotGridSize: 14 })
            } else {
              Text(providersThemesStrings(this.lang).syncSasApprove)
                .fontSize(scaledFont(15, this.textScaleIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor('#FFFFFF')
            }
          }
          .layoutWeight(1)
          .height(44)
          .borderRadius(12)
          .backgroundColor(this.palette.control)
          .enabled(!this.busyApproval)
          .onClick(() => {
            const h = this.syncState !== null ? syncActiveHandoff(this.syncState) : undefined;
            if (h !== undefined) void this.answerHandoff(h, true);
          })
        }
        .width('100%')
      }
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: Math.max(24, this.bottomInset + 16) })
    .backgroundColor(this.palette.card)
  }

  build() {
    Column() {
      // Top bar
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'chevron-left', iconSize: 18, tint: this.palette.ink })
        }
        .width(36)
        .height(36)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .onClick(() => this.onBack())

        Column({ space: 2 }) {
          Text(providersThemesStrings(this.lang).syncTitle)
            .fontSize(scaledFont(17, this.textScaleIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
          if (this.host() !== undefined) {
            Row({ space: 5 }) {
              HostIcon({ platform: (this.host() as HostSummary).platform, iconSize: 12, tint: this.palette.ink3 })
              Text((this.host() as HostSummary).name)
                .fontSize(scaledFont(12, this.textScaleIndex))
                .fontColor(this.palette.ink3)
            }
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        if (this.isOnline()) {
          Button({ type: ButtonType.Circle }) {
            if (this.loading) {
              TurnDots({ phase: 'fetch', color: this.palette.control, dotGridSize: 13 })
            } else {
              YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 })
            }
          }
          .width(34)
          .height(34)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick(() => { void this.reload(); })
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 10 })

      Scroll() {
        Column({ space: 14 }) {
          if (!this.instanceState.policy.allowCloudSync || !this.isOnline()) {
            Text(
              this.instanceState.policy.allowCloudSync
                ? providersThemesStrings(this.lang).offlineHint
                : yuyuInstanceCopy(this.lang).managedCloudSyncOff,
            )
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontColor(this.palette.ink2)
              .width('100%')
              .padding(16)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
          } else if (this.loading && this.syncState === null) {
            Row({ space: 10 }) {
              TurnDots({ phase: 'fetch', color: this.palette.fox, dotGridSize: 14 })
              Text(providersThemesStrings(this.lang).loading)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontColor(this.palette.ink2)
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding(28)
          } else if (this.syncState !== null) {
            // Status summary card
            Column({ space: 12 }) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'cloud', iconSize: 20, tint: this.statusColor(this.syncState) })
                Column({ space: 2 }) {
                  Text(providersThemesStrings(this.lang).syncStatusCardTitle)
                    .fontSize(scaledFont(15.5, this.textScaleIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink)
                  if (this.syncState.error !== undefined && this.syncState.error.length > 0) {
                    Text(this.syncState.error)
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.danger)
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)

                Text(this.statusLabel(this.syncState))
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.statusColor(this.syncState))
                  .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                  .borderRadius(999)
                  .backgroundColor(this.statusTint(this.syncState))
              }
              .width('100%')

              if (!this.syncState.hasKey) {
                Column({ space: 8 }) {
                  Text(providersThemesStrings(this.lang).syncKeyTransferHint)
                    .fontSize(scaledFont(13, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                    .width('100%')
                  Button() {
                    if (this.requestingHandoff) {
                      TurnDots({ phase: 'fetch', color: '#FFFFFF', dotGridSize: 14 })
                    } else {
                      Text(providersThemesStrings(this.lang).syncKeyTransferCta)
                        .fontSize(scaledFont(14, this.textScaleIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor('#FFFFFF')
                    }
                  }
                  .width('100%')
                  .height(42)
                  .borderRadius(12)
                  .backgroundColor(this.palette.control)
                  .onClick(() => { void this.startKeyTransfer(); })
                }
                .width('100%')
              } else {
                Button() {
                  if (this.syncingNow) {
                    TurnDots({ phase: 'fetch', color: '#FFFFFF', dotGridSize: 14 })
                  } else {
                    Text(providersThemesStrings(this.lang).syncNowBtn)
                      .fontSize(scaledFont(14.5, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor('#FFFFFF')
                  }
                }
                .width('100%')
                .height(42)
                .borderRadius(12)
                .backgroundColor(this.palette.control)
                .enabled(this.syncState.enabled && !this.syncingNow)
                .onClick(() => { void this.runSyncNow(); })
              }
            }
            .width('100%')
            .padding(16)
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })

            // Waiting for local approval section
            if (syncPendingAttentionCount(this.syncState) > 0) {
              Column({ space: 8 }) {
                Text(providersThemesStrings(this.lang).syncPendingSection)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.fox)
                  .padding({ left: 4 })

                if (syncActiveHandoff(this.syncState) !== undefined) {
                  Row({ space: 10 }) {
                    YuyuIcon({ icon: 'key', iconSize: 18, tint: this.palette.control })
                    Column({ space: 2 }) {
                      Text(providersThemesStrings(this.lang).syncSasTitle)
                        .fontSize(scaledFont(14.5, this.textScaleIndex))
                        .fontWeight(600)
                        .fontColor(this.palette.ink)
                      Text((syncActiveHandoff(this.syncState) as HostSyncKeyHandoffRequest).fromDeviceName || yuyuUiCopy(this.lang).syncAnotherDevice)
                        .fontSize(scaledFont(12.5, this.textScaleIndex))
                        .fontColor(this.palette.ink2)
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    Text(this.formatSasCode((syncActiveHandoff(this.syncState) as HostSyncKeyHandoffRequest).sasCode))
                      .fontSize(scaledFont(14, this.textScaleIndex))
                      .fontWeight(FontWeight.Bold)
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.control)
                  }
                  .width('100%')
                  .padding(14)
                  .borderRadius(14)
                  .backgroundColor(this.palette.primaryBg)
                  .onClick(() => this.openKeyTransfer())
                }

                if (syncPendingApprovals(this.syncState).length > 0) {
                  Row({ space: 10 }) {
                    YuyuIcon({ icon: 'shield', iconSize: 18, tint: this.palette.fox })
                    Column({ space: 2 }) {
                      Text(`${providersThemesStrings(this.lang).syncExecutableReviewTitle} (${syncPendingApprovals(this.syncState).length})`)
                        .fontSize(scaledFont(14.5, this.textScaleIndex))
                        .fontWeight(600)
                        .fontColor(this.palette.ink)
                      Text(providersThemesStrings(this.lang).syncExecutableReviewBody)
                        .fontSize(scaledFont(12.5, this.textScaleIndex))
                        .fontColor(this.palette.ink2)
                        .maxLines(2)
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)
                    if (this.canApprove()) {
                      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
                    }
                  }
                  .width('100%')
                  .padding(14)
                  .borderRadius(14)
                  .backgroundColor(this.palette.attTint)
                  .onClick(() => this.openExecutableReview())
                }

                if (!this.canApprove() &&
                  (syncActiveHandoff(this.syncState) !== undefined || syncPendingApprovals(this.syncState).length > 0)) {
                  Text(providersThemesStrings(this.lang).syncLocalOnlyHint)
                    .fontSize(scaledFont(12.5, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                    .padding({ left: 4 })
                }

                if (this.syncState.conflicts !== undefined && this.syncState.conflicts.length > 0) {
                  Column({ space: 4 }) {
                    Text(providersThemesStrings(this.lang).syncConflictsTitle)
                      .fontSize(scaledFont(14, this.textScaleIndex))
                      .fontWeight(600)
                      .fontColor(this.palette.warning)
                    Text(providersThemesStrings(this.lang).syncConflictsBody
                      .replace('{n}', `${this.syncState.conflicts.length}`))
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.ink2)
                    ForEach(this.syncState.conflicts, (c: HostSyncConflict) => {
                      Text(c.path)
                        .fontSize(scaledFont(11.5, this.textScaleIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3)
                    }, (c: HostSyncConflict) => c.id)
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                  .padding(14)
                  .borderRadius(14)
                  .backgroundColor(this.palette.warningTint)
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
            }

            // Encrypted vault info card
            Column({ space: 10 }) {
              Text(providersThemesStrings(this.lang).syncVaultSection)
                .fontSize(scaledFont(13.5, this.textScaleIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink)
                .width('100%')

              Row() {
                Text(providersThemesStrings(this.lang).syncBackendLabel)
                  .fontSize(scaledFont(14, this.textScaleIndex))
                  .fontColor(this.palette.ink2)
                Blank()
                Text(this.syncState.backend)
                  .fontSize(scaledFont(14, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
              }
              .width('100%')

              if (this.syncState.keyFingerprint !== undefined && this.syncState.keyFingerprint.length > 0) {
                Row({ space: 8 }) {
                  Text(providersThemesStrings(this.lang).syncFingerprintLabel)
                    .fontSize(scaledFont(14, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                  Blank()
                  Text(this.syncState.keyFingerprint)
                    .fontSize(scaledFont(12.5, this.textScaleIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                    .borderRadius(8)
                    .backgroundColor(this.palette.subtle)
                    .onClick(() => {
                      if (this.syncState?.keyFingerprint !== undefined) {
                        this.copyFingerprint(this.syncState.keyFingerprint);
                      }
                    })
                }
                .width('100%')
              }

              // Storage bar
              Column({ space: 6 }) {
                Row() {
                  Text(providersThemesStrings(this.lang).syncStorageLabel)
                    .fontSize(scaledFont(14, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                  Blank()
                  Text(this.syncState.quotaBytes !== undefined
                    ? `${formatDiskBytes(this.syncState.usedBytes)} / ${formatDiskBytes(this.syncState.quotaBytes)}`
                    : formatDiskBytes(this.syncState.usedBytes))
                    .fontSize(scaledFont(13, this.textScaleIndex))
                    .fontColor(this.palette.ink)
                }
                .width('100%')

                if (this.syncState.quotaBytes !== undefined && this.syncState.quotaBytes > 0) {
                  Stack({ alignContent: Alignment.Start }) {
                    Column()
                      .width('100%')
                      .height(6)
                      .borderRadius(3)
                      .backgroundColor(this.palette.track)
                    Column()
                      .width(`${Math.round(this.storageRatio(this.syncState) * 100)}%`)
                      .height(6)
                      .borderRadius(3)
                      .backgroundColor(this.palette.control)
                  }
                  .width('100%')
                }
              }
              .width('100%')

              if (this.syncState.objectCount !== undefined) {
                Row() {
                  Text(providersThemesStrings(this.lang).syncObjectsLabel)
                    .fontSize(scaledFont(14, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                  Blank()
                  Text(`${this.syncState.objectCount}`)
                    .fontSize(scaledFont(14, this.textScaleIndex))
                    .fontColor(this.palette.ink)
                }
                .width('100%')
              }
            }
            .width('100%')
            .padding(16)
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })

            // Synced domains (13 domains: 10 Core including Memory + 3 Optional)
            Column({ space: 6 }) {
              Text(providersThemesStrings(this.lang).syncDomainsSection)
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 })

              Column() {
                Text(providersThemesStrings(this.lang).syncCoreDomainsLabel)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .padding({ left: 16, right: 16, top: 12, bottom: 6 })

                ForEach(SYNC_CORE_DOMAIN_KEYS, (key: string, idx: number) => {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                  }
                  Row() {
                    Text(syncDomainLabel(key, this.lang))
                      .fontSize(scaledFont(14.5, this.textScaleIndex))
                      .fontColor(this.palette.ink)
                      .layoutWeight(1)
                    Text(this.domainEnabled(this.syncState as HostConfigSyncState, key)
                      ? providersThemesStrings(this.lang).on
                      : providersThemesStrings(this.lang).off)
                      .fontSize(scaledFont(12, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.domainEnabled(this.syncState as HostConfigSyncState, key)
                        ? this.palette.success
                        : this.palette.ink3)
                      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                      .borderRadius(999)
                      .backgroundColor(this.domainEnabled(this.syncState as HostConfigSyncState, key)
                        ? this.palette.successTint
                        : this.palette.subtle)
                  }
                  .width('100%')
                  .padding({ left: 16, right: 14, top: 11, bottom: 11 })
                }, (key: string) => `core-${key}`)

                Divider().color(this.palette.line)

                Text(providersThemesStrings(this.lang).syncOptionalDomainsLabel)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .padding({ left: 16, right: 16, top: 12, bottom: 6 })

                ForEach(SYNC_OPTIONAL_DOMAIN_KEYS, (key: string, idx: number) => {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                  }
                  Row() {
                    Text(syncDomainLabel(key, this.lang))
                      .fontSize(scaledFont(14.5, this.textScaleIndex))
                      .fontColor(this.palette.ink)
                      .layoutWeight(1)
                    Text(this.domainEnabled(this.syncState as HostConfigSyncState, key)
                      ? providersThemesStrings(this.lang).on
                      : providersThemesStrings(this.lang).off)
                      .fontSize(scaledFont(12, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.domainEnabled(this.syncState as HostConfigSyncState, key)
                        ? this.palette.success
                        : this.palette.ink3)
                      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                      .borderRadius(999)
                      .backgroundColor(this.domainEnabled(this.syncState as HostConfigSyncState, key)
                        ? this.palette.successTint
                        : this.palette.subtle)
                  }
                  .width('100%')
                  .padding({ left: 16, right: 14, top: 11, bottom: 11 })
                }, (key: string) => `opt-${key}`)
              }
              .width('100%')
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })

              Text(providersThemesStrings(this.lang).syncManageOnDesktopFooter)
                .fontSize(scaledFont(12, this.textScaleIndex))
                .fontColor(this.palette.ink3)
                .padding({ left: 4, top: 2 })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          } else if (this.loadError.length > 0) {
            Text(this.loadError)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontColor(this.palette.danger)
              .width('100%')
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.dangerTint)
          }
        }
        .padding({ left: 16, right: 16, top: 6, bottom: Math.max(28, this.bottomInset + 20) })
      }
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Off)

      Column().width(0).height(0).bindSheet($$this.execSheetOpen, this.ExecutableReviewSheet, {
        height: SheetSize.MEDIUM,
        dragBar: true,
        backgroundColor: this.palette.card,
        showClose: false,
      })
      Column().width(0).height(0).bindSheet($$this.sasSheetOpen, this.SasVerificationSheet, {
        height: SheetSize.MEDIUM,
        dragBar: true,
        backgroundColor: this.palette.card,
        showClose: false,
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
  }
}
