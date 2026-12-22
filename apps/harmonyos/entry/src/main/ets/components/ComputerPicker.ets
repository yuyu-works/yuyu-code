// Computer scope capsule, system sheet (ComputerPickerSheet), and long-press quick menu,
// ported 1:1 from Kettu for iOS ComputerPicker.swift.

import type { HostSignal, HostSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { ConnectionMark } from './ConnectionMark';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { OFFICIAL_INSTANCE_ID, TEAM_INSTANCES } from '@yuyu/kit';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';

export function hostNeedsKettuUpdate(host: HostSummary): boolean {
  return host.connectionReason === 'update_host';
}

function hostSignalOf(host: HostSummary): HostSignal {
  return host.signal ?? (host.connection !== 'offline' ? 'connected' : 'offline');
}

function formatOfflineDuration(sinceMs: number | undefined, lang: AppLanguage, nowMs: number): string {
  if (sinceMs === undefined || sinceMs <= 0) return '';
  const diffMin = Math.max(0, Math.floor((nowMs - sinceMs) / 60000));
  if (diffMin < 1) return lang === 'zh-CN' ? '刚刚' : 'just now';
  if (diffMin < 60) return lang === 'zh-CN' ? `${diffMin} 分钟` : `${diffMin} min`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return lang === 'zh-CN' ? `${hrs} 小时` : `${hrs}h`;
  const d = new Date(sinceMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** Live reach subtitle matching unified hi-fi wording ("Local network", "Official relay · Region", "Your relay", "Update Kettu to connect"). */
export function pickerConnectionText(
  host: HostSummary,
  offlineSince: number | undefined,
  lang: AppLanguage,
  nowMs: number,
): string {
  const ps = projectStrings(lang);
  if (hostNeedsKettuUpdate(host)) {
    return ps.needsKettuUpdate;
  }
  const sig = hostSignalOf(host);
  if (sig === 'connected') {
    if (host.connection === 'direct') {
      return ps.sameNetwork;
    }
    if (host.connection === 'relay') {
      if (host.relayIsOwn === true) {
        return ps.yourRelay;
      }
      if (host.relayRegion !== undefined && host.relayRegion.length > 0) {
        return ps.kettuRelayRegion.replace('{region}', host.relayRegion);
      }
      return ps.kettuRelay;
    }
    return ps.sameNetwork;
  }
  if (sig === 'connecting') {
    return ps.connectingDots;
  }
  if (sig === 'reconnecting') {
    const dur = formatOfflineDuration(offlineSince, lang, nowMs);
    return dur.length > 0 ? `${ps.reconnectingDots} · ${dur}` : ps.reconnectingDots;
  }
  const since = formatOfflineDuration(offlineSince, lang, nowMs);
  return since.length > 0 ? ps.offlineSince.replace('{when}', since) : ps.offline;
}

/** Live signal dot, or amber update-needed dot when the computer runs an outdated Kettu version. */
@Component
export struct ComputerDot {
  @Prop host: HostSummary;
  @Prop palette: ThemePalette;
  @Prop dotSize: number = 7;

  build() {
    if (hostNeedsKettuUpdate(this.host)) {
      Column()
        .width(this.dotSize)
        .height(this.dotSize)
        .borderRadius(this.dotSize / 2)
        .backgroundColor(this.palette.limitWarn)
        .accessibilityLevel('no');
    } else {
      ConnectionMark({
        signal: hostSignalOf(this.host),
        palette: this.palette,
        dotSize: this.dotSize,
      });
    }
  }
}

/**
 * Liquid Glass Computer Scope capsule beside the Account avatar.
 * Tap opens ComputerPickerSheet; long press opens native inline quick-switch menu.
 */
@Component
export struct ComputerScopeCapsule {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenSheet: () => void = () => {};
  onAddComputer: () => void = () => {};
  onManageComputers: () => void = () => {};
  onPickHost: (hostId: string | null) => void = () => {};

  private selectedHost(): HostSummary | undefined {
    if (this.store.selectedHostId === null) return undefined;
    return this.store.hostById(this.store.selectedHostId);
  }

  private runningCountFor(hostId: string): number {
    let count = 0;
    for (let i = 0; i < this.store.sessions.length; i++) {
      const s = this.store.sessions[i];
      if (s.hostId === hostId && s.archivedAt === undefined && s.phase === 'running') count++;
    }
    return count;
  }

  private needsCountFor(hostId: string | null): number {
    if (hostId === null) return this.store.globalNeedItems().length;
    return this.store.globalNeedItems([hostId]).length;
  }

  private menuSubtitle(host: HostSummary): string {
    const reach = pickerConnectionText(host, this.store.hostOfflineSince[host.id], this.lang, Date.now());
    const running = this.runningCountFor(host.id);
    const needs = this.needsCountFor(host.id);
    const parts: string[] = [reach];
    if (running > 0) parts.push(projectStrings(this.lang).runningCount.replace('{n}', String(running)));
    if (needs > 0) parts.push(projectStrings(this.lang).needsYouCount.replace('{n}', String(needs)));
    return parts.join(' · ');
  }

  @Builder
  private QuickMenu() {
    Menu() {
      MenuItem({
        content: projectStrings(this.lang).all,
        labelInfo: this.store.selectedHostId === null ? '✓' : '',
      })
        .onClick((): void => this.onPickHost(null));

      ForEach(this.store.hosts, (host: HostSummary) => {
        MenuItem({
          content: host.name,
          labelInfo: this.store.selectedHostId === host.id ? '✓' : this.menuSubtitle(host),
        })
          .onClick((): void => this.onPickHost(host.id));
      }, (host: HostSummary): string =>
        `${host.id}:${host.name}:${host.signal ?? ''}:${host.connection}:${host.relayOrigin ?? ''}:${host.relayRegion ?? ''}:${host.relayIsOwn === true ? 1 : 0}:${host.relayPreference ?? 'auto'}`);

      MenuItemGroup() {
        MenuItem({ content: projectStrings(this.lang).addComputerEllipsis })
          .onClick((): void => this.onAddComputer());
        MenuItem({ content: projectStrings(this.lang).manageComputersEllipsis })
          .onClick((): void => this.onManageComputers());
      }
    }
  }

  build() {
    Row({ space: 6 }) {
      if (this.selectedHost() === undefined) {
        YuyuIcon({ icon: 'layers', iconSize: 14, tint: this.palette.ink2 });
        Text(projectStrings(this.lang).all)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1);
      } else {
        HostIcon({
          platform: this.selectedHost()!.platform,
          iconSize: 13,
          tint: this.palette.ink2,
        });
        Text(this.selectedHost()!.name)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: 132 });
        ComputerDot({
          host: this.selectedHost()!,
          palette: this.palette,
          dotSize: 6.5,
        });
      }
      YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 });
    }
    .padding({ left: 11, right: 10 })
    .height(34)
    .alignItems(VerticalAlign.Center)
    .borderRadius(999)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
    .shadow({ radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
    .onClick((): void => this.onOpenSheet())
    .bindContextMenu(this.QuickMenu, ResponseType.LongPress);
  }
}

/** Full modal computer picker sheet opened by tapping ComputerScopeCapsule. */
@Component
export struct ComputerPickerSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onDismiss: () => void = () => {};
  onPickHost: (hostId: string | null) => void = () => {};
  onOpenHost: (hostId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onManageComputers: () => void = () => {};
  onOpenServerSwitcher: () => void = () => {};

  private onlineCount(): number {
    let n = 0;
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.isHostConnected(this.store.hosts[i].id)) n++;
    }
    return n;
  }

  private runningCountFor(hostId: string): number {
    let n = 0;
    for (let i = 0; i < this.store.sessions.length; i++) {
      const s = this.store.sessions[i];
      if (s.hostId === hostId && s.archivedAt === undefined && s.phase === 'running') n++;
    }
    return n;
  }

  private needsCountFor(hostId: string | null): number {
    if (hostId === null) return this.store.globalNeedItems().length;
    return this.store.globalNeedItems([hostId]).length;
  }

  private allSubtitle(): string {
    const ps = projectStrings(this.lang);
    const total = this.store.hosts.length;
    const online = this.onlineCount();
    if (total === 0) return this.lang === 'zh-CN' ? '尚未配对电脑' : 'No computers paired';
    return ps.ofOnline.replace('{online}', String(online)).replace('{total}', String(total));
  }

  private hostReachSubtitle(host: HostSummary): string {
    const reach = pickerConnectionText(host, this.store.hostOfflineSince[host.id], this.lang, Date.now());
    const running = this.runningCountFor(host.id);
    if (running > 0) {
      return `${reach} · ${projectStrings(this.lang).runningCount.replace('{n}', String(running))}`;
    }
    return reach;
  }

  @Builder
  private HostPickerRow(host: HostSummary) {
    Row({ space: 8 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          HostIcon({
            platform: host.platform,
            iconSize: 18,
            tint: this.store.isHostConnected(host.id) ? this.palette.ink : this.palette.ink3,
          });
        }
        .width(38)
        .height(38)
        .borderRadius(11)
        .backgroundColor(this.palette.subtle);

        Column({ space: 2 }) {
          Row({ space: 7 }) {
            Text(host.name)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            ComputerDot({ host, palette: this.palette, dotSize: 7 });
          }
          .alignItems(VerticalAlign.Center);

          Row({ space: 6 }) {
            Text(this.hostReachSubtitle(host))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(hostNeedsKettuUpdate(host) ? this.palette.limitWarn : this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            if (this.needsCountFor(host.id) > 0) {
              Text(projectStrings(this.lang).needsYouCount.replace('{n}', String(this.needsCountFor(host.id))))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (this.store.selectedHostId === host.id) {
          YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
        }
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        this.onPickHost(host.id);
        this.onDismiss();
      });

      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'settings', iconSize: 16, tint: this.palette.ink3 });
      }
      .width(36)
      .height(36)
      .borderRadius(18)
      .backgroundColor(this.palette.card)
      .onClick((): void => {
        this.onDismiss();
        this.onOpenHost(host.id);
      });
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.store.selectedHostId === host.id ? this.palette.selected : this.palette.subtle)
    .opacity(this.store.isHostConnected(host.id) || this.store.selectedHostId === host.id ? 1 : 0.65);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => this.onDismiss());

      Column({ space: 0 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10, bottom: 10 });

        Row({ space: 8 }) {
          Text(projectStrings(this.lang).computersTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .accessibilityText(projectStrings(this.lang).addComputer)
          .onClick((): void => {
            this.onDismiss();
            this.onAddComputer();
          });
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 20, right: 16, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        List({ space: 6 }) {
          // Active server entry (hidden behind TEAM_INSTANCES default-off feature flag until team rollout)
          if (TEAM_INSTANCES) {
            ListItem() {
            Row({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({
                  icon: this.instanceState.certAlert !== null
                    ? 'alert'
                    : (this.instanceState.activeId === OFFICIAL_INSTANCE_ID ? 'globe' : 'shield-check'),
                  iconSize: 18,
                  tint: this.instanceState.certAlert !== null ? this.palette.dangerStrong : this.palette.control,
                });
              }
              .width(38)
              .height(38)
              .borderRadius(11)
              .backgroundColor(this.instanceState.certAlert !== null ? this.palette.dangerTint : this.palette.controlTint);

              Column({ space: 2 }) {
                Text(
                  this.instanceState.activeId === OFFICIAL_INSTANCE_ID
                    ? yuyuInstanceCopy(this.lang).serverOfficialName
                    : this.instanceState.activeInstance.name,
                )
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(
                  this.instanceState.certAlert !== null
                    ? yuyuInstanceCopy(this.lang).serverStatusCertChanged
                    : (this.instanceState.activeId === OFFICIAL_INSTANCE_ID
                      ? yuyuInstanceCopy(this.lang).serverOfficialSubtitle
                      : yuyuInstanceCopy(this.lang).serverStatusSignedOut),
                )
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.instanceState.certAlert !== null ? this.palette.dangerStrong : this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 12, right: 14, top: 10, bottom: 10 })
            .borderRadius(14)
            .backgroundColor(this.palette.subtle)
            .accessibilityGroup(true)
            .onClick((): void => {
              this.onDismiss();
              this.onOpenServerSwitcher();
            });
            }
          }

          // Fixed "All" row (never reordered)
          ListItem() {
            Row({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'layers', iconSize: 18, tint: this.palette.ink2 });
              }
              .width(38)
              .height(38)
              .borderRadius(11)
              .backgroundColor(this.palette.subtle);

              Column({ space: 2 }) {
                Text(projectStrings(this.lang).allComputers)
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Row({ space: 6 }) {
                  Text(this.allSubtitle())
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  if (this.needsCountFor(null) > 0) {
                    Text(projectStrings(this.lang).needsYouCount.replace('{n}', String(this.needsCountFor(null))))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.att);
                  }
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              if (this.store.selectedHostId === null) {
                YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
              }
            }
            .width('100%')
            .padding({ left: 12, right: 14, top: 10, bottom: 10 })
            .borderRadius(14)
            .backgroundColor(this.store.selectedHostId === null ? this.palette.selected : this.palette.subtle)
            .onClick((): void => {
              this.onPickHost(null);
              this.onDismiss();
            });
          }

          // Paired computers: direct hold-and-drag reorder in place when more than one host is paired
          if (this.store.hosts.length > 1) {
            ForEach(this.store.hosts, (host: HostSummary) => {
              ListItem() {
                this.HostPickerRow(host);
              }
            }, (host: HostSummary): string =>
              `${host.id}:${host.name}:${host.signal ?? ''}:${host.connection}:${host.relayOrigin ?? ''}:${host.relayRegion ?? ''}:${host.relayIsOwn === true ? 1 : 0}:${host.relayPreference ?? 'auto'}`)
              .onMove((from: number, to: number): void => {
                this.store.moveHosts(from, to);
              });
          } else {
            ForEach(this.store.hosts, (host: HostSummary) => {
              ListItem() {
                this.HostPickerRow(host);
              }
            }, (host: HostSummary): string =>
              `${host.id}:${host.name}:${host.signal ?? ''}:${host.connection}:${host.relayOrigin ?? ''}:${host.relayRegion ?? ''}:${host.relayIsOwn === true ? 1 : 0}:${host.relayPreference ?? 'auto'}`);
          }

          // Fixed footer explanatory text
          ListItem() {
            Column({ space: 3 }) {
              Text(this.store.hosts.length > 1
                ? projectStrings(this.lang).pickerFooterMulti
                : projectStrings(this.lang).pickerFooterSingle)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
              if (this.store.hosts.length > 1) {
                Text(homeNewSessionStrings(this.lang).holdDragHint)
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontColor(this.palette.faint)
                  .width('100%');
              }
            }
            .width('100%')
            .padding({ left: 4, right: 4, top: 6, bottom: 4 });
          }
        }
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring)
        .padding({ left: 16, right: 16, bottom: 12 })
        .constraintSize({ maxHeight: 360 })
        .width('100%');

        // Footer actions: Add a computer + Manage computers
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.ink });
              Text(projectStrings(this.lang).addComputer)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .layoutWeight(1)
          .height(42)
          .borderRadius(13)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            this.onDismiss();
            this.onAddComputer();
          });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'settings', iconSize: 15, tint: this.palette.ink2 });
              Text(projectStrings(this.lang).manageComputers)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .layoutWeight(1)
          .height(42)
          .borderRadius(13)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            this.onDismiss();
            this.onManageComputers();
          });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 10, bottom: 24 + this.bottomInset })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: -6 })
      .onClick((): void => {});
    }
    .width('100%')
    .height('100%');
  }
}
