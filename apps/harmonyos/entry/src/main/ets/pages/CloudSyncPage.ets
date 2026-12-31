// Cloud Sync management page (`g11-computers`) — 1:1 parity with mobile hi-fi & iOS PR #222.
// Displays E2EE sync status, Sync Now (TurnDots), what waits for an answer on the computer (key transfers, held
// executable config, conflicts), encrypted vault storage bar & fingerprint, and the synced domains.

import { pasteboard } from '@kit.BasicServicesKit';
import type {
  HostConfigSyncState,
  HostSummary,
  HostSyncConflict,
  HostSyncIssue,
  HostSyncKeyHandoffRequest,
  HostSyncOnlinePeer,
  HostSyncPendingApproval,
} from '@yuyu/kit';
import {
  formatDiskBytes,
  SYNC_CORE_DOMAIN_KEYS,
  SYNC_OPTIONAL_DOMAIN_KEYS,
  syncActiveHandoff,
  syncFullCommandLine,
  syncPendingApprovals,
  syncPendingAttentionCount,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import { formatCount } from '../state/CountWords';
import {
  fetchCloudSyncStatus,
  isSyncRpcRestrictedError,
  requestCloudSyncHandoff,
  SyncRpcCaller,
  triggerCloudSyncNow,
} from '../state/RemoteFilesSyncProtocol';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import {
  syncApprovalName,
  syncBackendName,
  syncConfirmThereText,
  syncConflictName,
  syncDetail,
  syncDomainName,
  syncIssueName,
  syncIssueReason,
  syncIssues,
  syncIssuesDetail,
  syncIssuesText,
  syncNoPeerText,
  syncNotSyncedText,
  syncRequestKeyText,
  syncStanding,
  syncUnknownText,
  syncWaitingText,
} from '../yuyu/YuyuCloudSyncText';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow } from '../components/BackStep';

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

  @State issuesSheetOpen: boolean = false;

  // The computer asked for the key, empty when the host picks one.
  @State requestingFrom: string | null = null;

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
      this.loadError = friendlyErrorWords(err, this.lang);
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
      this.store.showToast(friendlyErrorWords(err, this.lang), '', undefined, 'alert');
    } finally {
      this.syncingNow = false;
    }
  }

  private async startKeyTransfer(targetHostId: string): Promise<void> {
    if (this.requestingFrom !== null || !this.isOnline()) return;
    this.requestingFrom = targetHostId;
    try {
      this.syncState = await requestCloudSyncHandoff(this.rpc(), targetHostId);
    } catch (err) {
      const msg = (err as Error).message;
      this.store.showToast(
        isSyncRpcRestrictedError(msg) ? providersThemesStrings(this.lang).syncLocalOnlyHint : friendlyErrorWords(err, this.lang),
        '',
        undefined,
        'alert',
      );
    } finally {
      this.requestingFrom = null;
    }
  }

  private handoff(): HostSyncKeyHandoffRequest | undefined {
    return this.syncState !== null ? syncActiveHandoff(this.syncState) : undefined;
  }

  private handoffDevice(): string {
    const name = this.handoff()?.peerDeviceName ?? '';
    return name.length > 0 ? name : yuyuUiCopy(this.lang).syncAnotherDevice;
  }

  /** Whether this computer asked for the key, so that the other one confirms. */
  private confirmsThere(): boolean {
    return this.handoff()?.direction === 'outgoing';
  }

  /** Undefined when the host did not say. */
  private domainSwitch(key: string): boolean | undefined {
    return this.syncState?.coreDomains.get(key) ?? this.syncState?.optionalDomains.get(key);
  }

  private domainSwitchLabel(key: string): string {
    const on = this.domainSwitch(key);
    if (on === undefined) return syncUnknownText(this.lang);
    return on ? providersThemesStrings(this.lang).on : providersThemesStrings(this.lang).off;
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
    switch (syncStanding(s)) {
      case 'synced': return copy.syncStatusSynced;
      case 'syncing': return copy.syncStatusSyncing;
      case 'notSynced': return syncNotSyncedText(this.lang);
      case 'waiting': return syncWaitingText(this.lang);
      case 'off': return copy.syncStatusDisabled;
      case 'noKey': return copy.syncStatusUninitialized;
      case 'error': return copy.syncStatusError;
      default: return syncUnknownText(this.lang);
    }
  }

  private statusColor(s: HostConfigSyncState): string {
    switch (syncStanding(s)) {
      case 'synced': return this.palette.success;
      case 'syncing': return this.palette.ink3;
      case 'waiting': return this.palette.att;
      case 'noKey':
      case 'error': return this.palette.danger;
      default: return this.palette.ink3;
    }
  }

  private statusTint(s: HostConfigSyncState): string {
    switch (syncStanding(s)) {
      case 'synced': return this.palette.successTint;
      case 'syncing': return this.palette.subtle;
      case 'waiting': return this.palette.attTint;
      case 'noKey':
      case 'error': return this.palette.dangerTint;
      default: return this.palette.subtle;
    }
  }

  private canSyncNow(): boolean {
    return this.syncState !== null && this.syncState.enabled && !this.syncingNow &&
      syncStanding(this.syncState) !== 'waiting';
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
  private IssuesSheet() {
    Column({ space: 14 }) {
      Text(syncIssuesText('dialogTitle', this.lang))
        .fontSize(scaledFont(17, this.textScaleIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%')

      Text(syncIssuesText('dialogBody', this.lang))
        .fontSize(scaledFont(13.5, this.textScaleIndex))
        .fontColor(this.palette.ink2)
        .width('100%')

      if (this.syncState !== null) {
        Scroll() {
          Column({ space: 10 }) {
            // The computer may list two folders of a kind alike, so the place is part of the key.
            ForEach(syncIssues(this.syncState), (issue: HostSyncIssue) => {
              Column({ space: 4 }) {
                Text(syncIssueName(issue, this.lang))
                  .fontSize(scaledFont(14.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                Text(syncIssueReason(issue, this.lang))
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontColor(this.palette.ink2)
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.desk)
            }, (issue: HostSyncIssue, index: number) =>
              `${index} ${issue.domain} ${issue.itemId} ${issue.title} ${issue.reason}`)
          }
          .width('100%')
          .padding({ bottom: Math.max(24, this.bottomInset + 16) })
        }
        .width('100%')
        .layoutWeight(1)
        .align(Alignment.TopStart)
        .scrollBar(BarState.Off)
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 20, right: 20, top: 20 })
    .backgroundColor(this.palette.card)
  }

  @Builder
  private RequestKeyButton(hostId: string, name: string) {
    Button() {
      if (this.requestingFrom === hostId) {
        TurnDots({ phase: 'fetch', color: this.palette.onFill, dotGridSize: 14 })
      } else {
        Text(name.length > 0
          ? syncRequestKeyText(name, this.lang)
          : providersThemesStrings(this.lang).syncKeyTransferCta)
          .fontSize(scaledFont(14, this.textScaleIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.onFill)
      }
    }
    .width('100%')
    .height(42)
    .borderRadius(12)
    .backgroundColor(this.palette.control)
    .onClick(() => { void this.startKeyTransfer(hostId); })
  }

  @Builder
  private DomainRows(keys: string[]) {
    ForEach(keys, (key: string, idx: number) => {
      if (idx > 0) {
        Divider().color(this.palette.lineSubtle).margin({ left: 16 })
      }
      Row() {
        Text(syncDomainName(key, this.lang))
          .fontSize(scaledFont(14.5, this.textScaleIndex))
          .fontColor(this.palette.ink)
          .layoutWeight(1)
        Text(this.domainSwitchLabel(key))
          .fontSize(scaledFont(12, this.textScaleIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.domainSwitch(key) === true ? this.palette.success : this.palette.ink3)
          .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .borderRadius(999)
          .backgroundColor(this.domainSwitch(key) === true ? this.palette.successTint : this.palette.subtle)
      }
      .width('100%')
      .padding({ left: 16, right: 14, top: 11, bottom: 11 })
    }, (key: string) => key)
  }

  build() {
    Column() {
      // Top bar
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          BackArrow({ icon: 'chevron-left', iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() })
        }
        .width(36)
        .height(36)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.lang === 'zh-CN' ? '返回' : 'Back')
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
              TurnDots({ phase: 'fetch', color: this.palette.ink2, dotGridSize: 13 })
            } else {
              YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 })
                .accessibilityLevel('no-hide-descendants')
            }
          }
          .width(36)
          .height(36)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.lang === 'zh-CN' ? '刷新' : 'Refresh')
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
              TurnDots({ phase: 'fetch', color: this.palette.ink3, dotGridSize: 14 })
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
                  if (syncDetail(this.syncState, this.lang).length > 0) {
                    Text(syncDetail(this.syncState, this.lang))
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.statusColor(this.syncState))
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

              if (syncStanding(this.syncState) === 'noKey') {
                Column({ space: 8 }) {
                  Text(providersThemesStrings(this.lang).syncKeyTransferHint)
                    .fontSize(scaledFont(13, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                    .width('100%')
                  if (this.syncState.onlinePeers === undefined) {
                    this.RequestKeyButton('', '')
                  } else if (this.syncState.onlinePeers.length === 0) {
                    Text(syncNoPeerText(this.lang))
                      .fontSize(scaledFont(13, this.textScaleIndex))
                      .fontColor(this.palette.ink2)
                      .width('100%')
                  } else {
                    ForEach(this.syncState.onlinePeers, (peer: HostSyncOnlinePeer) => {
                      this.RequestKeyButton(peer.hostId, peer.name)
                    }, (peer: HostSyncOnlinePeer) => `${peer.hostId} ${peer.name}`)
                  }
                }
                .width('100%')
              } else if (this.syncState.keyInitialized) {
                Button() {
                  if (this.syncingNow) {
                    TurnDots({ phase: 'fetch', color: this.palette.onFill, dotGridSize: 14 })
                  } else {
                    Text(providersThemesStrings(this.lang).syncNowBtn)
                      .fontSize(scaledFont(14.5, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.onFill)
                  }
                }
                .width('100%')
                .height(42)
                .borderRadius(12)
                .backgroundColor(this.palette.control)
                .enabled(this.canSyncNow())
                .onClick(() => { void this.runSyncNow(); })
              }
            }
            .width('100%')
            .padding(16)
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })

            if (syncIssues(this.syncState).length > 0) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.palette.warning })
                Column({ space: 2 }) {
                  Text(syncIssuesText('title', this.lang, syncIssues(this.syncState).length))
                    .fontSize(scaledFont(14.5, this.textScaleIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink)
                  if (syncIssuesDetail(this.syncState, this.lang).length > 0) {
                    Text(syncIssuesDetail(this.syncState, this.lang))
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.ink2)
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)
                YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
              }
              .width('100%')
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.warningTint)
              .onClick(() => { this.issuesSheetOpen = true; })
            }

            // Waiting for local approval section
            if (syncPendingAttentionCount(this.syncState) > 0) {
              Column({ space: 8 }) {
                Text(providersThemesStrings(this.lang).syncPendingSection)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.att)
                  .padding({ left: 4 })

                if (this.handoff() !== undefined) {
                  Row({ space: 10 }) {
                    YuyuIcon({ icon: 'key', iconSize: 18, tint: this.palette.iconInk })
                    Column({ space: 2 }) {
                      Text(providersThemesStrings(this.lang).syncSasTitle)
                        .fontSize(scaledFont(14.5, this.textScaleIndex))
                        .fontWeight(600)
                        .fontColor(this.palette.ink)
                      Text(this.confirmsThere()
                        ? syncConfirmThereText(this.handoffDevice(), this.lang)
                        : providersThemesStrings(this.lang).syncSasIncoming.replace('{device}', this.handoffDevice()))
                        .fontSize(scaledFont(12.5, this.textScaleIndex))
                        .fontColor(this.palette.ink2)
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    Text(this.formatSasCode((syncActiveHandoff(this.syncState) as HostSyncKeyHandoffRequest).sasCode))
                      .fontSize(scaledFont(14, this.textScaleIndex))
                      .fontWeight(FontWeight.Bold)
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                  }
                  .width('100%')
                  .padding(14)
                  .borderRadius(14)
                  .backgroundColor(this.palette.primaryBg)
                }

                if (syncPendingApprovals(this.syncState).length > 0) {
                  Column({ space: 8 }) {
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: 'shield', iconSize: 18, tint: this.palette.fox })
                      Text(`${providersThemesStrings(this.lang).syncExecutableReviewTitle} (${syncPendingApprovals(this.syncState).length})`)
                        .fontSize(scaledFont(14.5, this.textScaleIndex))
                        .fontWeight(600)
                        .fontColor(this.palette.ink)
                        .layoutWeight(1)
                    }
                    .width('100%')
                    Text(providersThemesStrings(this.lang).syncExecutableReviewBody)
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.ink2)
                    ForEach(syncPendingApprovals(this.syncState), (item: HostSyncPendingApproval) => {
                      Column({ space: 4 }) {
                        Text(`${syncDomainName(item.domain, this.lang)}${item.sourceDevice !== undefined ? ` · ${item.sourceDevice}` : ''}`)
                          .fontSize(scaledFont(12, this.textScaleIndex))
                          .fontColor(this.palette.ink3)
                        Text(syncApprovalName(item, this.lang))
                          .fontSize(scaledFont(13, this.textScaleIndex))
                          .fontColor(this.palette.ink)
                        Text(syncFullCommandLine(item))
                          .fontSize(scaledFont(12, this.textScaleIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink)
                      }
                      .width('100%')
                      .alignItems(HorizontalAlign.Start)
                    }, (item: HostSyncPendingApproval) => `${item.id}:${this.lang}:${JSON.stringify(item)}`)
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                  .padding(14)
                  .borderRadius(14)
                  .backgroundColor(this.palette.attTint)
                }

                if (this.syncState.conflicts.length > 0) {
                  Column({ space: 4 }) {
                    Text(providersThemesStrings(this.lang).syncConflictsTitle)
                      .fontSize(scaledFont(14, this.textScaleIndex))
                      .fontWeight(600)
                      .fontColor(this.palette.warning)
                    Text(formatCount(
                      this.syncState.conflicts.length,
                      providersThemesStrings(this.lang).syncConflictsBodyOne,
                      providersThemesStrings(this.lang).syncConflictsBody,
                    ))
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.ink2)
                    ForEach(this.syncState.conflicts, (c: HostSyncConflict) => {
                      Text(syncConflictName(c, this.lang))
                        .fontSize(scaledFont(12, this.textScaleIndex))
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
                Text(syncBackendName(this.syncState, this.lang))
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

            // Synced domains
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

                this.DomainRows(SYNC_CORE_DOMAIN_KEYS)

                Divider().color(this.palette.line)

                Text(providersThemesStrings(this.lang).syncOptionalDomainsLabel)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .padding({ left: 16, right: 16, top: 12, bottom: 6 })

                this.DomainRows(SYNC_OPTIONAL_DOMAIN_KEYS)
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

      Column().width(0).height(0).bindSheet($$this.issuesSheetOpen, this.IssuesSheet, {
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
