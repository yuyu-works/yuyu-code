// Remote Access, Pairing & 30-day Device Activity Page (1:1 port of RemotePages.swift):
// - Create/close pairing link + verification code copy (`remote.pair` / `remote.closePairing`)
// - Approve/deny pending pairing requests (`remote.answerPairing`)
// - Paired devices list with rename & revoke (`remote.renameDevice` / `remote.removeDevice`)
// - Connection tools: Retry LAN, Retry Relay, Measure Relays, Own Relay shortcut
// - 30-day remote device activity log (`remote.activity`)
// - Reset remote identity (`remote.reset`)

import { pasteboard } from '@kit.BasicServicesKit';
import {
  sanitizeOfficialRegionLabel,
} from '@yuyu/kit';
import type {
  DeviceActivityEntry,
  HostPairingLinkState,
  HostRemoteOverview,
  PairedDeviceInfo,
  PendingPairingRequest,
  RemoteAccessStatusData,
  RemoteOfficialRegionItem,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct HostRemoteActivityPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onOpenOwnRelay: () => void = () => {};

  @State loading: boolean = true;
  @State pairingLink: HostPairingLinkState | null = null;
  @State activity: DeviceActivityEntry[] = [];
  @State regionsExpanded: boolean = false;
  @State probing: boolean = false;
  @State busy: boolean = false;
  @State confirmReset: boolean = false;
  @State renamingDeviceId: string = '';
  @State renameDeviceDraft: string = '';

  aboutToAppear(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    try {
      const ov = await this.store.refreshHostRemoteOverview(this.hostId);
      if (ov?.pairing !== undefined) {
        this.pairingLink = ov.pairing;
      }
      await this.store.loadHostRemoteAccess(this.hostId).catch((): void => {});
      this.activity = await this.store.fetchHostDeviceActivity(this.hostId, 30).catch((): DeviceActivityEntry[] => []);
    } catch {
      // Ignore on offline/older hosts.
    } finally {
      this.loading = false;
    }
  }

  private overview(): HostRemoteOverview | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostRemoteOverviewByHost[this.hostId];
  }

  private remoteStatus(): RemoteAccessStatusData | undefined {
    const _rev = this.store.remoteAccessRevision;
    void _rev;
    return this.store.remoteStatusForHost(this.hostId);
  }

  private officialStatusDotColor(): string {
    const st = this.remoteStatus()?.officialState ?? 'off';
    if (st === 'off' || st === 'disabled') return this.palette.faint;
    if (st === 'connected' || st === 'ready' || st === 'running') return this.palette.online;
    if (st === 'error' || st === 'unreachable' || st === 'failed' || st === 'refused' || st === 'retrying') {
      return this.palette.danger;
    }
    return this.palette.warning;
  }

  private regionDotColor(region: RemoteOfficialRegionItem): string {
    if (region.active) return this.palette.online;
    if (region.state === 'connecting' || region.state === 'conflict') return this.palette.warning;
    if (region.state === 'retrying' || region.state === 'refused' ||
      region.state === 'error' || region.state === 'unreachable' || region.state === 'failed') {
      return this.palette.danger;
    }
    return this.palette.faint;
  }

  private regionStatusLabel(region: RemoteOfficialRegionItem): string {
    let base = this.strings.raRegionStandby;
    if (region.active) {
      base = this.strings.raRegionOnline;
    } else if (region.state === 'connecting' || region.state === 'conflict') {
      base = this.strings.connReconnecting;
    } else if (region.state === 'retrying' || region.state === 'refused' ||
      region.state === 'error' || region.state === 'unreachable' || region.state === 'failed') {
      base = this.strings.connStatusUnreachable;
    }
    return region.rtt !== null ? `${base} · ${region.rtt} ms` : base;
  }

  private copyValue(val: string): void {
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, val);
      void board.setData(data).then((): void => {
        showAppToast(hostAdminStrings(this.strings.language).copied, '', undefined, 'copy');
      }).catch((): void => {});
    } catch {
      // Clipboard unavailable.
    }
  }

  private formatTime(ts: number): string {
    if (ts <= 0) return '';
    const d = new Date(ts);
    const mo = d.getMonth() + 1;
    const da = d.getDate();
    const hh = d.getHours() < 10 ? `0${d.getHours()}` : `${d.getHours()}`;
    const mm = d.getMinutes() < 10 ? `0${d.getMinutes()}` : `${d.getMinutes()}`;
    return `${mo}/${da} ${hh}:${mm}`;
  }

  private async togglePairing(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.pairingLink !== null) {
        await this.store.closeHostPairingLink(this.hostId);
        this.pairingLink = null;
      } else {
        this.pairingLink = await this.store.startHostPairingLink(this.hostId);
      }
    } catch {
      // Ignore error.
    } finally {
      this.busy = false;
    }
  }

  private async runMeasureRelays(): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    try {
      await this.store.measureHostRemoteRelays(this.hostId);
    } catch {
      // Ignore error.
    } finally {
      this.probing = false;
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).remoteActivityTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (this.loading) {
            Row() {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
            }.padding({ top: 32 }).justifyContent(FlexAlign.Center).width('100%');
          } else {
            // Pairing link section
            Column({ space: 10 }) {
              if (this.pairingLink !== null) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'link', iconSize: 16, tint: this.palette.control });
                  Text(this.pairingLink.url)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink).maxLines(2).layoutWeight(1);
                }.width('100%');

                if (this.pairingLink.code !== undefined) {
                  Text(`${hostAdminStrings(this.strings.language).remotePairingCode}: ${this.pairingLink.code}`)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                    .fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.control);
                }

                Row({ space: 8 }) {
                  Button(hostAdminStrings(this.strings.language).remoteCopyPairingLink)
                    .height(36).borderRadius(10).layoutWeight(1)
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor('#FFFFFF').backgroundColor(this.palette.control)
                    .onClick((): void => this.copyValue(this.pairingLink!.url));
                  Button(hostAdminStrings(this.strings.language).remoteClosePairing)
                    .height(36).padding({ left: 12, right: 12 }).borderRadius(10)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
                    .onClick((): void => { void this.togglePairing(); });
                }.width('100%');
              } else {
                Button(hostAdminStrings(this.strings.language).remotePairNewDevice)
                  .width('100%').height(42).borderRadius(12)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor('#FFFFFF').backgroundColor(this.palette.control)
                  .enabled(!this.busy)
                  .onClick((): void => { void this.togglePairing(); });
              }
            }
            .alignItems(HorizontalAlign.Start)
            .padding(14).borderRadius(14).backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line }).width('100%');

            // Pending pairing approvals
            if ((this.overview()?.pendingRequests.length ?? 0) > 0) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).remotePendingApprovals)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.warning).padding({ left: 4 });
                ForEach(this.overview()!.pendingRequests, (req: PendingPairingRequest) => {
                  Column({ space: 8 }) {
                    Text(`${req.deviceName} (${req.deviceModel})`)
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
                    if (req.code !== undefined) {
                      Text(`${hostAdminStrings(this.strings.language).remotePairingCode}: ${req.code}`)
                        .fontSize(scaledFont(13, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.control);
                    }
                    Row({ space: 8 }) {
                      Button(hostAdminStrings(this.strings.language).remoteApprove)
                        .height(34).borderRadius(10).layoutWeight(1)
                        .fontSize(scaledFont(13, this.store.textSizeIndex)).fontWeight(600)
                        .fontColor('#FFFFFF').backgroundColor(this.palette.success)
                        .onClick((): void => { void this.store.answerHostPairing(this.hostId, req.id, true); });
                      Button(hostAdminStrings(this.strings.language).remoteDeny)
                        .height(34).borderRadius(10).layoutWeight(1)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                        .onClick((): void => { void this.store.answerHostPairing(this.hostId, req.id, false); });
                    }.width('100%');
                  }
                  .alignItems(HorizontalAlign.Start)
                  .padding(12).borderRadius(12).backgroundColor(this.palette.warningTint)
                  .border({ width: 0.5, color: this.palette.warning }).width('100%');
                }, (req: PendingPairingRequest): string => req.id);
              }.alignItems(HorizontalAlign.Start).width('100%');
            }

            // Paired devices
            if (this.overview() !== undefined) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).remoteDevicesTitle)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.ink3).padding({ left: 4 });
                Column() {
                  ForEach(this.overview()!.devices, (dev: PairedDeviceInfo, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      Column({ space: 6 }) {
                        Row({ space: 8 }) {
                          Column().width(7).height(7).borderRadius(4)
                            .backgroundColor(dev.online ? this.palette.online : this.palette.ink3);
                          Column({ space: 2 }) {
                            Row({ space: 6 }) {
                              Text(dev.name).fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                              if (dev.thisDevice) {
                                Text(hostAdminStrings(this.strings.language).remoteThisDevice)
                                  .fontSize(scaledFont(11, this.store.textSizeIndex)).fontColor(this.palette.control)
                                  .padding({ left: 6, right: 6, top: 1, bottom: 1 }).borderRadius(8)
                                  .backgroundColor(this.palette.controlTint);
                              }
                            }
                            Text([dev.model, dev.osVersion, dev.via].filter((p?: string): boolean => p !== undefined && p.length > 0).join(' · '))
                              .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3).maxLines(1);
                          }.alignItems(HorizontalAlign.Start).layoutWeight(1);

                          if (this.renamingDeviceId !== dev.id) {
                            Button(hostAdminStrings(this.strings.language).remoteRenameDevice)
                              .height(28).padding({ left: 8, right: 8 }).borderRadius(10)
                              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                              .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
                              .onClick((): void => {
                                this.renamingDeviceId = dev.id;
                                this.renameDeviceDraft = dev.name;
                              });
                            if (!dev.thisDevice) {
                              Button(hostAdminStrings(this.strings.language).remoteRemoveDevice)
                                .height(28).padding({ left: 8, right: 8 }).borderRadius(10)
                                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                                .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                                .onClick((): void => {
                                  void this.store.removeHostPairedDevice(this.hostId, dev.id)
                                    .then((): Promise<HostRemoteOverview | undefined> => this.store.refreshHostRemoteOverview(this.hostId));
                                });
                            }
                          }
                        }.width('100%');

                        if (this.renamingDeviceId === dev.id) {
                          Row({ space: 6 }) {
                            TextInput({ text: this.renameDeviceDraft })
                              .height(34).borderRadius(8).backgroundColor(this.palette.subtle)
                              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1)
                              .onChange((v: string): void => { this.renameDeviceDraft = v; });
                            Button(hostAdminStrings(this.strings.language).save)
                              .height(34).padding({ left: 10, right: 10 }).borderRadius(8)
                              .fontSize(scaledFont(12, this.store.textSizeIndex))
                              .fontColor('#FFFFFF').backgroundColor(this.palette.control)
                              .onClick((): void => {
                                const name = this.renameDeviceDraft.trim();
                                this.renamingDeviceId = '';
                                if (name.length > 0) {
                                  void this.store.renameHostPairedDevice(this.hostId, dev.id, name)
                                    .then((): Promise<HostRemoteOverview | undefined> => this.store.refreshHostRemoteOverview(this.hostId));
                                }
                              });
                          }.width('100%');
                        }
                      }
                      .padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
                    }
                  }, (dev: PairedDeviceInfo): string => `${dev.id}:${dev.name}:${dev.online}`);
                }
                .borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }.alignItems(HorizontalAlign.Start).width('100%');
            }

            // Official Kettu relay status & automatic regions + Connection tools
            Column({ space: 8 }) {
              Text(this.strings.raRelaysSection)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });

              Column({ space: 10 }) {
                Row({ space: 10 }) {
                  Column()
                    .width(8)
                    .height(8)
                    .borderRadius(4)
                    .backgroundColor(this.officialStatusDotColor());
                  Column({ space: 2 }) {
                    Text(this.strings.raOfficialRelayTitle)
                      .fontSize(scaledFont(15, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    Text(this.strings.raOfficialAutoNote)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(2);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%');

                Row({ space: 10 }) {
                  Row({ space: 5 }) {
                    Text(this.regionsExpanded
                      ? this.strings.raRegionsCollapse
                      : this.strings.raRegionsExpand.replace('%d', String(this.remoteStatus()?.officialRegions.length ?? 0)))
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2);
                    YuyuIcon({
                      icon: this.regionsExpanded ? 'chevron-up' : 'chevron-down',
                      iconSize: 13,
                      tint: this.palette.ink3,
                    });
                  }
                  .padding({ top: 4, bottom: 4 })
                  .onClick((): void => {
                    this.regionsExpanded = !this.regionsExpanded;
                  });

                  Blank();

                  Row({ space: 5 }) {
                    if (this.probing) {
                      TurnDots({
                        color: this.palette.control,
                        dotGridSize: 12,
                        reduceMotion: this.store.reduceMotion,
                      });
                    } else {
                      YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.control });
                    }
                    Text(this.probing ? this.strings.raProbing : this.strings.raProbeSpeed)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.probing ? this.palette.disabled : this.palette.control);
                  }
                  .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(999)
                  .enabled(!this.probing)
                  .onClick((): void => { void this.runMeasureRelays(); });
                }
                .width('100%');

                if (this.regionsExpanded) {
                  Column({ space: 0 }) {
                    if ((this.remoteStatus()?.officialRegions.length ?? 0) === 0) {
                      Text(this.strings.raNoRegions)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .padding({ top: 4, bottom: 4 })
                        .width('100%');
                    } else {
                      ForEach(this.remoteStatus()?.officialRegions ?? [], (region: RemoteOfficialRegionItem) => {
                        Row({ space: 10 }) {
                          Column()
                            .width(6)
                            .height(6)
                            .borderRadius(3)
                            .backgroundColor(this.regionDotColor(region));
                          Text(sanitizeOfficialRegionLabel(region.label, this.strings.hostsRouteOfficialBadge))
                            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                            .layoutWeight(1);
                          Text(this.regionStatusLabel(region))
                            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                            .fontFamily(region.rtt !== null ? MONO_FONT_FAMILY : '')
                            .fontColor(this.palette.ink3);
                        }
                        .width('100%')
                        .padding({ top: 5, bottom: 5 });
                      }, (region: RemoteOfficialRegionItem): string => `${region.id}/${region.label}/${region.state}/${region.rtt ?? ''}`);
                    }
                  }
                  .width('100%');
                }

                Divider().color(this.palette.lineSubtle);

                Row({ space: 8 }) {
                  Button(hostAdminStrings(this.strings.language).remoteRetryDirect)
                    .height(36).borderRadius(10).layoutWeight(1).fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                    .onClick((): void => { void this.store.retryHostRemoteDirect(this.hostId); });
                  Button(hostAdminStrings(this.strings.language).remoteRetryRelay)
                    .height(36).borderRadius(10).layoutWeight(1).fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                    .onClick((): void => { void this.store.retryHostRemoteRelay(this.hostId); });
                }.width('100%');

                Divider().color(this.palette.lineSubtle);
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'relay', iconSize: 17, tint: this.palette.control });
                  Text(hostAdminStrings(this.strings.language).ownRelayTitle)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
                }.width('100%').onClick((): void => this.onOpenOwnRelay());
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }.alignItems(HorizontalAlign.Start).width('100%');

            // 30-day activity log
            Column({ space: 8 }) {
              Text(hostAdminStrings(this.strings.language).remoteActivityLogTitle)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.ink3).padding({ left: 4 });
              Column() {
                if (this.activity.length === 0) {
                  Text(hostAdminStrings(this.strings.language).remoteActivityEmpty)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3).padding(14);
                } else {
                  ForEach(this.activity.slice(0, 30), (entry: DeviceActivityEntry, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      Row({ space: 8 }) {
                        Column({ space: 2 }) {
                          Text(entry.deviceName ? `${entry.deviceName} · ${entry.kind}` : entry.kind)
                            .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
                          if (entry.detail !== undefined) {
                            Text(entry.detail).fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3).maxLines(1);
                          }
                        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                        Text(this.formatTime(entry.time))
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                      }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
                    }
                  }, (entry: DeviceActivityEntry): string => entry.id);
                }
              }
              .borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }.alignItems(HorizontalAlign.Start).width('100%');

            // Reset remote identity
            if (this.confirmReset) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).remoteResetConfirm)
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                Row({ space: 10 }) {
                  Button(hostAdminStrings(this.strings.language).cancel)
                    .height(36).borderRadius(10).layoutWeight(1)
                    .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                    .onClick((): void => { this.confirmReset = false; });
                  Button(hostAdminStrings(this.strings.language).remoteResetAction)
                    .height(36).borderRadius(10).layoutWeight(1)
                    .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                    .onClick((): void => {
                      this.confirmReset = false;
                      void this.store.resetHostRemote(this.hostId);
                    });
                }
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder }).width('100%');
            } else {
              Button(hostAdminStrings(this.strings.language).remoteResetAction)
                .width('100%').height(42).borderRadius(12)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.dangerBorder })
                .onClick((): void => { this.confirmReset = true; });
            }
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
