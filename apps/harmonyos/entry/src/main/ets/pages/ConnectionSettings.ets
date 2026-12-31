// Connection settings page (Frame 7, 3-platform unified mobile IA):
// - Official Kettu relay switch with inline isolation note when OFF (own-relay stays active)
// - Compact official relay region summary row tapping into a pure-official region selector sheet
//   containing ONLY Automatic + official Kettu regions (never own relays, zero hostname/IP leaks)
// - Connected computers live route status summary
// - End-to-end encryption privacy summary

import {
  AccountViewState,
  localizedRegionName,
  RdNode,
  groupClientCloudRelays,
  GroupedCloudRelayNodes,
  initialAccountState,
  officialPreferenceSummary,
  officialRegionsForPicker,
  OwnRelayEndpoint,
  PRO_RELAY,
  RELAY_URL,
  resolveGlobalOfficialPreference,
  safeOfficialRegionName,
  sanitizeOfficialRegionLabel,
  formatSponsorRouteLabel,
} from '@yuyu/kit';
import type { HostSummary } from '@yuyu/kit';
import { desktopStrings } from '../yuyu/RemoteDesktopStrings';
import { connectionSponsorStrings } from '../yuyu/ConnectionStrings';
import { accountUnreachableText } from '../yuyu/YuyuRemoteText';
import { ACCOUNT_STATE_KEY } from '../state/AccountState';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { formatInstanceTemplate, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import {
  emptyRelaySnapshot,
  RELAY_REGION_STATE_KEY,
  relayRegions,
  RelayRegionRow,
  RelayRegionSnapshot,
} from '../state/RelayRegionStore';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { relayComboStrings } from '../theme/RelayComboStrings';
import type { YuyuStrings } from '../theme/Strings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { OwnRelayDiscoveryCard } from '../components/OwnRelayDiscoveryCard';
import { TurnDots } from '../components/TurnDots';

@Component
export struct ConnectionSettings {
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(RELAY_REGION_STATE_KEY) regions: RelayRegionSnapshot = emptyRelaySnapshot();
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @State pickerOpen: boolean = false;

  aboutToDisappear(): void {
    relayRegions.cancelMeasurements();
  }

  private regionName(row: RelayRegionRow): string {
    return safeOfficialRegionName(
      row.name,
      row.names,
      this.strings.language,
      row.origin,
      this.strings.connMainRelay,
      this.strings.hostsRouteOfficialBadge,
    );
  }

  private sponsorDisplayName(row: RelayRegionRow, fallbackRegion: string = ''): string {
    const safeName = this.regionName(row);
    return safeName === this.strings.hostsRouteOfficialBadge
      ? sanitizeOfficialRegionLabel(fallbackRegion, '') : safeName;
  }

  private selectedSponsorRow(): RelayRegionRow | undefined {
    if (this.regions.officialOnly || !this.regions.preference.startsWith('official:')) {
      return undefined;
    }
    const id = this.regions.preference.slice('official:'.length);
    return this.regions.sponsorRows.find((row: RelayRegionRow): boolean => row.id === id);
  }

  private effectiveOfficialPreference(): string {
    const sponsor = this.selectedSponsorRow();
    if (sponsor !== undefined) {
      return `official:${sponsor.id}`;
    }
    const raw = this.regions.preference;
    const available = raw === 'official:main' ||
      this.officialRegionRows().some((row: RelayRegionRow): boolean => this.rowPreference(row) === raw);
    return available ? resolveGlobalOfficialPreference(raw, this.regions.rows) : 'auto';
  }

  private officialRegionRows(): RelayRegionRow[] {
    const ownOrigins = new Set<string>(this.regions.ownRows.map((row: RelayRegionRow): string => row.origin));
    const sponsorOrigins = new Set<string>(this.regions.sponsorRows.map((row: RelayRegionRow): string => row.origin));
    const usedOfficial: string[] = [];
    for (const host of this.store.hosts) {
      if (host.connection !== 'relay' || host.relayOrigin === undefined || host.relayIsOwn === true ||
        sponsorOrigins.has(host.relayOrigin)) {
        continue;
      }
      if (host.relayIsOwn !== false && ownOrigins.has(host.relayOrigin)) {
        continue;
      }
      if (!usedOfficial.includes(host.relayOrigin)) {
        usedOfficial.push(host.relayOrigin);
      }
    }
    return officialRegionsForPicker(
      this.regions.rows,
      usedOfficial,
      this.strings.connMainRelay,
      this.strings.hostsRouteOfficialBadge,
    );
  }

  private selectedOfficialSummary(): string {
    if (!this.regions.relayOn) {
      return this.strings.youOff;
    }
    const sponsor = this.selectedSponsorRow();
    if (sponsor !== undefined) {
      const copy = connectionSponsorStrings(this.strings.language);
      const name = this.sponsorDisplayName(sponsor);
      return name.length > 0 ? name : copy.sponsorNode;
    }
    return officialPreferenceSummary(
      this.effectiveOfficialPreference(),
      this.regions.rows,
      this.strings.language,
      this.strings.connAutomatic,
      this.strings.connMainRelay,
      this.strings.hostsRouteOfficialBadge,
    );
  }

  private inUseOrigins(): string[] {
    const origins: string[] = [];
    for (const host of this.store.hosts) {
      if (host.connection === 'relay' && host.relayOrigin !== undefined && !origins.includes(host.relayOrigin)) {
        origins.push(host.relayOrigin);
      }
    }
    return origins;
  }

  private groupedPickerRows(): GroupedCloudRelayNodes<RelayRegionRow> {
    return groupClientCloudRelays(this.officialRegionRows());
  }

  private sponsorPickerRows(): RelayRegionRow[] {
    const usedSponsorOrigins: string[] = [];
    for (const origin of this.inUseOrigins()) {
      if (this.regions.sponsorRows.some((row: RelayRegionRow): boolean => row.origin === origin)) {
        usedSponsorOrigins.push(origin);
      }
    }
    const sorted = officialRegionsForPicker(
      this.regions.sponsorRows,
      usedSponsorOrigins,
      this.strings.connMainRelay,
      this.strings.hostsRouteOfficialBadge,
    );
    const rows: RelayRegionRow[] = [];
    for (const sortedRow of sorted) {
      const original = this.regions.sponsorRows.find((row: RelayRegionRow): boolean => row.origin === sortedRow.origin);
      if (original !== undefined) {
        rows.push(original);
      }
    }
    return rows;
  }

  private reachLabel(host: HostSummary): string {
    if (host.connection === 'direct') {
      return this.strings.connLan;
    }
    if (host.connection === 'relay') {
      const origin = host.relayOrigin ?? '';
      const hostStatus = typeof relayRegions.hostRelayStatus === 'function'
        ? relayRegions.hostRelayStatus(host.id)
        : null;
      const hostCaps = typeof this.store.hostRelayCapabilities === 'function'
        ? this.store.hostRelayCapabilities(host.id)
        : null;
      const hostOwnList: OwnRelayEndpoint[] = hostCaps?.ownRelays ?? hostStatus?.ownRelays ?? [];
      const hostOwnOrigin = hostCaps?.ownOrigin ?? hostStatus?.ownOrigin ?? null;
      const matchesHostOwn = hostOwnList.length > 0
        ? hostOwnList.some((ep: OwnRelayEndpoint): boolean => ep.url === origin)
        : (hostOwnOrigin !== null && hostOwnOrigin === origin);
      const isOwn = host.relayIsOwn === true || (
        host.relayIsOwn !== false &&
        origin.length > 0 &&
        (hostOwnList.length > 0 || hostOwnOrigin !== null
          ? matchesHostOwn
          : this.regions.ownRows.some((row: RelayRegionRow): boolean => row.origin === origin))
      );
      if (isOwn) {
        return this.strings.hostsRouteOwnBadge;
      }
      const sponsor = this.regions.sponsorRows.find((row: RelayRegionRow): boolean => row.origin === origin);
      if (sponsor !== undefined) {
        const sponsorName = this.sponsorDisplayName(sponsor, host.relayRegion);
        const sponsorCopy = connectionSponsorStrings(this.strings.language);
        return formatSponsorRouteLabel(sponsorName, sponsorCopy.sponsorNode, sponsorCopy.sponsorNodeRegion);
      }
      if (origin.length > 0) {
        if (origin === RELAY_URL) {
          return this.strings.hostsRouteOfficialRegionBadge.replace('%s', this.strings.connMainRelay);
        }
        for (const row of this.regions.rows) {
          if (row.state !== 'own' && row.origin === origin) {
            return this.strings.hostsRouteOfficialRegionBadge.replace('%s', this.regionName(row));
          }
        }
      }
      const cleanRegion = sanitizeOfficialRegionLabel(host.relayRegion, '');
      if (cleanRegion.length > 0) {
        return this.strings.hostsRouteOfficialRegionBadge.replace('%s', cleanRegion);
      }
      return this.strings.hostsRouteOfficialBadge;
    }
    if (host.signal === 'connecting' || host.signal === 'reconnecting') {
      return this.strings.connReconnecting;
    }
    const relayStatus = relayRegions.hostRelayStatus(host.id);
    if (!this.regions.relayOn && relayStatus !== null && relayStatus.usesOfficial && relayStatus.ownOrigin === null) {
      return this.strings.connPausedLanOnly;
    }
    if (host.signal === 'unreachable' && host.connectionReason === 'company_relay') {
      return yuyuInstanceCopy(this.strings.language).ownRelayDenied;
    }
    if (host.signal === 'unreachable' && host.connectionReason === 'account_unreachable') {
      return accountUnreachableText(this.strings.language);
    }
    return this.strings.connectionOffline;
  }

  /** The relay summary shown on the Settings > Connection entry row. */
  static summaryOf(account: AccountViewState, snapshot: RelayRegionSnapshot,
    hosts: HostSummary[], strings: YuyuStrings): string {
    const relayed = hosts.some((host: HostSummary): boolean => host.connection === 'relay');
    if (relayed) {
      return strings.connStatusConnected;
    }
    if (snapshot.relayOn && account.status === 'signedIn' && hosts.some((host: HostSummary): boolean =>
      host.connection === 'offline' && host.signal === 'unreachable' && host.connectionReason === 'account_unreachable')) {
      return accountUnreachableText(strings.language);
    }
    const unreachable = hosts.some((host: HostSummary): boolean => {
      if (host.connection !== 'offline' || host.signal !== 'unreachable') {
        return false;
      }
      const relay = relayRegions.hostRelayStatus(host.id);
      return relay !== null && (relay.ownOrigin !== null ||
        (relay.usesOfficial && account.status === 'signedIn' && snapshot.relayOn));
    });
    if (unreachable) {
      return strings.connStatusUnreachable;
    }
    if (snapshot.ownRows.length === 0) {
      if (account.status !== 'signedIn') {
        return strings.youNeedsAccount;
      }
      if (!snapshot.relayOn) {
        return strings.youOff;
      }
    }
    return strings.connStatusStandby;
  }

  private rowPreference(row: RelayRegionRow): string {
    return `official:${row.origin === RELAY_URL ? 'main' : row.id}`;
  }

  private rowKey(row: RelayRegionRow): string {
    // ArkUI V1 keeps the ordinary-object builder closure until its ForEach key changes.
    return JSON.stringify([row, this.effectiveOfficialPreference(), this.nodeState(row), this.strings.language]);
  }

  private hostKey(host: HostSummary): string {
    const hostOwnOrigin = typeof relayRegions.hostRelayStatus === 'function'
      ? (relayRegions.hostRelayStatus(host.id)?.ownOrigin ?? '')
      : '';
    return JSON.stringify([host.id, host.name, host.connection, host.signal,
      host.relayOrigin, host.relayRegion, host.relayIsOwn, host.relayPreference,
      hostOwnOrigin, this.regions.relayOn, this.reachLabel(host), this.strings.language]);
  }

  private nodeState(row: RelayRegionRow): string {
    if (this.inUseOrigins().includes(row.origin)) {
      return 'inUse';
    }
    return 'standby';
  }

  private nodeStateLabel(row: RelayRegionRow): string {
    const base = this.nodeState(row) === 'inUse' ? this.strings.connInUse : this.strings.connStandby;
    return row.rtt !== null ? `${base} · ${row.rtt} ms` : base;
  }

  @Builder
  private DesktopNodes() {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        Column({ space: 4 }) {
          Text(desktopStrings(this.strings.language).rdOfficialOnly)
            .fontSize(scaledFont(15.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
          Text(desktopStrings(this.strings.language).rdDisable)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        Toggle({ type: ToggleType.Switch, isOn: this.regions.officialOnly })
          .selectedColor(this.palette.switchOn)
          .onChange((value: boolean): void => relayRegions.setOfficialOnly(value));
      }.width('100%');
      if (!this.regions.officialOnly && this.regions.rdNodes.length > 0) {
        ForEach(this.regions.rdNodes, (node: RdNode) => {
          Row({ space: 8 }) {
            Text(localizedRegionName(node.name, node.names, this.strings.language))
              .fontSize(14).fontColor(this.palette.ink).layoutWeight(1)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(desktopStrings(this.strings.language).rdBadge).fontSize(12).fontColor(this.palette.ink3);
          }.width('100%');
        }, (node: RdNode): string => node.id + JSON.stringify(node.names) + node.name);
        Text(desktopStrings(this.strings.language).rdHint).fontSize(13).fontColor(this.palette.ink2);
      }
    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 }).alignItems(HorizontalAlign.Start);
  }

  private isOfficialEnabled(): boolean {
    return this.account.status === 'signedIn' && this.regions.relayOn;
  }

  build() {
    Column({ space: 14 }) {
      // Official Kettu relay switch + compact pure-official region selector row (disabled on private company servers).
      if (!this.instanceState.policy.allowOfficialRelay) {
        Row({ space: 12 }) {
          Stack() {
            YuyuIcon({ icon: 'shield', iconSize: 20, tint: this.palette.iconInk });
          }
          .width(24);
          Column({ space: 3 }) {
            Text(this.strings.connOfficialTitle)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(
              this.instanceState.policy.isPrivateInstance
                ? formatInstanceTemplate(
                  yuyuInstanceCopy(this.strings.language).disabledRelayText,
                  'server',
                  this.instanceState.activeInstance.name,
                )
                : yuyuInstanceCopy(this.strings.language).managedRelayOff,
            )
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .lineHeight(scaledFont(18.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(15)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line });
      } else {
      Column({ space: 10 }) {
        Column() {
          Row({ space: 12 }) {
            Stack() {
              YuyuIcon({ icon: 'relay', iconSize: 20, tint: this.palette.iconInk });
            }
            .width(24);
            Column({ space: 2 }) {
              Text(this.account.status === 'signedIn' ? this.strings.connOfficialTitle : this.strings.connOfficialAccountNeeded)
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1);
              Text(this.account.status === 'signedIn' ?
                (this.regions.relayOn ? this.strings.connOfficialOnNote : this.regions.ownRows.length > 0 ?
                  this.strings.connOfficialOffOwnNote : this.strings.connOfficialOffNote) :
                this.strings.connOfficialOnNote)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(2);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            if (this.account.status === 'signedIn') {
              Toggle({ type: ToggleType.Switch, isOn: this.regions.relayOn })
                .selectedColor(this.palette.switchOn)
                .onChange((on: boolean) => {
                  relayRegions.setRelayOn(on);
                });
            } else {
              Text(this.strings.youNeedsAccount)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 });

          if (this.account.status === 'signedIn') {
            Divider()
              .color(this.palette.lineSubtle)
              .strokeWidth(0.5)
              .margin({ left: 50 });

            if (this.regions.relayOn) {
              this.DesktopNodes();
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            }
            // Compact summary row for official relay region preference (taps into pure-official modal).
            Row({ space: 12 }) {
              Stack() {
                YuyuIcon({
                  icon: 'globe',
                  iconSize: 19,
                  tint: this.regions.relayOn ? this.palette.iconInk : this.palette.disabled,
                });
              }
              .width(24);
              Text(this.strings.connOfficialRegionRow)
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontColor(this.regions.relayOn ? this.palette.ink : this.palette.disabled)
                .maxLines(1)
                .layoutWeight(1);
              Row({ space: 5 }) {
                if (this.regions.measuring && this.regions.relayOn) {
                  TurnDots({
                    color: this.palette.ink3,
                    dotGridSize: 12,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(this.selectedOfficialSummary())
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.regions.relayOn ? this.palette.ink2 : this.palette.disabled)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                YuyuIcon({
                  icon: 'chevron-right',
                  iconSize: 15,
                  tint: this.regions.relayOn ? this.palette.faint : this.palette.disabled,
                });
              }
              .alignItems(VerticalAlign.Center);
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .opacity(this.regions.relayOn ? 1 : 0.6)
            .enabled(this.regions.relayOn)
            .stateStyles({
              pressed: { .backgroundColor(this.palette.hover) },
              normal: { .backgroundColor(Color.Transparent) },
            })
            .onClick(() => {
              if (this.isOfficialEnabled()) {
                this.pickerOpen = true;
              }
            });
          }
        }
        .groupCard();

        // Inline isolation note when official relay is turned OFF: confirms own relays stay active.
        if (this.account.status === 'signedIn' && !this.regions.relayOn) {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.warning });
            Text(this.strings.connOfficialOffIsolationNote)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .lineHeight(scaledFont(18.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top)
          .padding({ left: 14, right: 14, top: 11, bottom: 11 })
          .backgroundColor(this.palette.warningTint)
          .borderRadius(14)
          .border({ width: 0.5, color: this.palette.lineSubtle });
        }

        if (this.account.status !== 'signedIn') {
          Text(this.regions.ownRows.length > 0 ? this.strings.connNeedsAccountOwnFooter : this.strings.connNeedsAccountFooter)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.Center)
            .padding({ left: 12, right: 12, top: 2 })
            .width('100%');
        }
      }
      .width('100%');
      }

      OwnRelayDiscoveryCard({
        store: this.store,
        palette: this.palette,
        strings: this.strings,
        compact: false,
      });

      // Connected computers route status summary.
      if (this.store.hosts.length > 0) {
        Column() {
          Text(this.strings.connEachComputer)
            .fontSize(scaledFont(YuyuType.section.size + 0.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 6, right: 6, bottom: 7 })
            .width('100%');
          Column() {
            ForEach(this.store.hosts, (host: HostSummary, index: number) => {
              if (index > 0) {
                Divider()
                  .color(this.palette.lineSubtle)
                  .strokeWidth(0.5)
                  .margin({ left: 50 });
              }
              Row({ space: 12 }) {
                Stack() {
                  YuyuIcon({
                    icon: 'computer',
                    iconSize: 19,
                    tint: host.connection === 'offline' ? this.palette.ink3 : this.palette.iconInk,
                  });
                }
                .width(24);
                Text(host.name)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                Text(this.reachLabel(host))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(host.connection === 'offline' ? this.palette.ink3 : this.palette.success)
                  .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
                  .backgroundColor(host.connection === 'offline' ? this.palette.subtle : this.palette.successTint)
                  .borderRadius(999)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: '45%' });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 });
            }, (host: HostSummary) => this.hostKey(host));
          }
          .groupCard();
          Text(`${this.strings.connMoveNote} ${this.strings.connPerHostRouteNote}`)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.Center)
            .padding({ left: 12, right: 12, top: 8 })
            .width('100%');
        }
        .width('100%');
      }

      // What the relay sees and what it never sees.
      Column() {
        Column() {
          Row() {
            this.SeerColumn(true);
            Column()
              .width(0.5)
              .height('100%')
              .backgroundColor(this.palette.line);
            this.SeerColumn(false);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);
        }
        .groupCard();
        Text(this.strings.connE2eNote)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .lineHeight(scaledFont(17, this.store.textSizeIndex))
          .fontColor(this.palette.faint)
          .textAlign(TextAlign.Center)
          .padding({ left: 12, right: 12, top: 8 })
          .width('100%');
      }
      .width('100%');

      // Pure-official relay region selector sheet anchor.
      Column()
        .width(0)
        .height(0)
        .hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.pickerOpen, this.OfficialRegionPickerSheet, {
          detents: [SheetSize.MEDIUM, SheetSize.LARGE],
          dragBar: true,
          showClose: false,
          scrollSizeMode: ScrollSizeMode.CONTINUOUS,
          backgroundColor: this.palette.desk,
          onDisappear: () => {
            this.pickerOpen = false;
          },
        });
    }
    .width('100%');
  }

  @Builder
  private OfficialRegionPickerSheet() {
    Column({ space: 0 }) {
      // Fixed sheet header with title, Test speeds action (TurnDots), and close button so
      // scrolling the region list never clips or overlaps the system close chrome.
      Row({ space: 10 }) {
        Text(this.strings.connPickerTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        Row({ space: 6 }) {
          if (this.regions.measuring) {
            TurnDots({
              color: this.palette.ink3,
              dotGridSize: 13,
              reduceMotion: this.store.reduceMotion,
            });
          } else {
            YuyuIcon({ icon: 'refresh', iconSize: 14, tint: this.palette.control });
          }
          Text(this.regions.measuring ? this.strings.connTesting : this.strings.connTestSpeeds)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.regions.measuring ? this.palette.disabled : this.palette.control);
        }
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.palette.card)
        .borderRadius(999)
        .border({ width: 0.5, color: this.palette.line })
        .enabled(!this.regions.measuring)
        .accessibilityGroup(true)
        .accessibilityText(this.regions.measuring ? this.strings.connTesting : this.strings.connTestSpeeds)
        .onClick(() => {
          if (!this.regions.measuring) {
            void relayRegions.measureAll();
          }
        });

        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .backgroundColor(this.palette.subtle)
        .accessibilityText(this.strings.actionDone)
        .onClick(() => {
          this.pickerOpen = false;
        });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .padding({ left: 20, right: 16, top: 14, bottom: 12 });

      Scroll() {
        Column({ space: 14 }) {
          // Automatic selection card
          Column() {
            this.AutomaticRow();
          }
          .groupCard();

          if (PRO_RELAY && this.groupedPickerRows().official.length > 0) {
            Column({ space: 6 }) {
              Row({ space: 6 }) {
                Text(relayComboStrings(this.strings.language).pickerOfficialSection)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(this.strings.language === 'zh-CN' ? '专属' : 'Dedicated')
                  .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(999);
              }
              .width('100%')
              .padding({ left: 6, right: 6 })
              .alignItems(VerticalAlign.Center);

              Column() {
                ForEach(this.groupedPickerRows().official, (row: RelayRegionRow, index: number) => {
                  if (index > 0) {
                    Divider()
                      .color(this.palette.lineSubtle)
                      .strokeWidth(0.5)
                      .margin({ left: 48 });
                  }
                  this.OfficialRegionRow(row);
                }, (row: RelayRegionRow) => this.rowKey(row));
              }
              .groupCard();
            }
            .width('100%');
          }

          // The free official relay includes the main fallback.
          if (this.groupedPickerRows().community.length > 0) {
            Column({ space: 6 }) {
              Row({ space: 6 }) {
                Text(relayComboStrings(this.strings.language).pickerCommunitySection)
                  .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(relayComboStrings(this.strings.language).communityBadgeFree)
                  .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.success)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .backgroundColor(this.palette.successTint)
                  .borderRadius(999);
              }
              .width('100%')
              .padding({ left: 6, right: 6 })
              .alignItems(VerticalAlign.Center);

              Column() {
                ForEach(this.groupedPickerRows().community, (row: RelayRegionRow, index: number) => {
                  if (index > 0) {
                    Divider()
                      .color(this.palette.lineSubtle)
                      .strokeWidth(0.5)
                      .margin({ left: 48 });
                  }
                  this.OfficialRegionRow(row);
                }, (row: RelayRegionRow) => this.rowKey(row));
              }
              .groupCard();
            }
            .width('100%');
          }

          if (!this.regions.officialOnly && this.sponsorPickerRows().length > 0) {
            Column({ space: 6 }) {
              Text(connectionSponsorStrings(this.strings.language).sectionTitle)
                .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 6, right: 6 });
              Column() {
                ForEach(this.sponsorPickerRows(), (row: RelayRegionRow, index: number) => {
                  if (index > 0) {
                    Divider()
                      .color(this.palette.lineSubtle)
                      .strokeWidth(0.5)
                      .margin({ left: 48 });
                  }
                  this.OfficialRegionRow(row);
                }, (row: RelayRegionRow) => this.rowKey(row));
              }
              .groupCard();
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%');
          }

          Text(this.strings.connPickerFooter)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.Center)
            .padding({ left: 12, right: 12 })
            .width('100%');
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 32 });
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private AutomaticRow() {
    Row({ space: 12 }) {
      this.Radio('auto');
      Column({ space: 2 }) {
        Row({ space: 6 }) {
          Text(this.strings.connAutomatic)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1);
          Text(this.strings.connRecommended)
            .fontSize(scaledFont(11, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(999);
        }
        .alignItems(VerticalAlign.Center);
        Text(this.strings.connPickerAutoNote)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(2);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .stateStyles({
      pressed: { .backgroundColor(this.palette.hover) },
      normal: { .backgroundColor(Color.Transparent) },
    })
    .onClick(() => {
      relayRegions.setPreference({ kind: 'auto' });
      this.pickerOpen = false;
    });
  }

  @Builder
  private OfficialRegionRow(row: RelayRegionRow) {
    Row({ space: 12 }) {
      this.Radio(this.rowPreference(row));
      Text(this.regionName(row))
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Row({ space: 6 }) {
        Text(this.nodeStateLabel(row))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontFamily(row.rtt !== null ? MONO_FONT_FAMILY : '')
          .fontColor(this.nodeState(row) === 'inUse' ? this.palette.success : this.palette.ink2)
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .backgroundColor(this.nodeState(row) === 'inUse' ? this.palette.successTint : Color.Transparent)
          .borderRadius(6)
          .maxLines(1);
      }
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .accessibilityGroup(true)
    .accessibilityText(`${this.regionName(row)} · ${this.nodeStateLabel(row)}`)
    .stateStyles({
      pressed: { .backgroundColor(this.palette.hover) },
      normal: { .backgroundColor(Color.Transparent) },
    })
    .onClick(() => {
      relayRegions.setPreference({ kind: 'official', id: row.origin === RELAY_URL ? 'main' : row.id });
      this.pickerOpen = false;
    });
  }

  @Builder
  private Radio(kind: string) {
    Stack({ alignContent: Alignment.Center }) {
      Circle()
        .width(20)
        .height(20)
        .fill(this.effectiveOfficialPreference() === kind ? this.palette.control : Color.Transparent)
        .stroke(this.palette.control)
        .strokeWidth(this.effectiveOfficialPreference() === kind ? 0 : 1.5);
      if (this.effectiveOfficialPreference() === kind) {
        YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
      }
    }
    .width(22)
    .height(22);
  }

  // One column of the privacy pair: what the relay sees, or what it never sees.
  @Builder
  private SeerColumn(sees: boolean) {
    Column({ space: 5 }) {
      Row({ space: 6 }) {
        YuyuIcon({ icon: sees ? 'eye' : 'shield-check', iconSize: 15, tint: this.palette.iconInk });
        Text(sees ? this.strings.connRelaySees : this.strings.connNeverSees)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
      }
      .padding({ bottom: 3 });
      ForEach(sees ?
        [this.strings.connSeesAccount, this.strings.connSeesComputer, this.strings.connSeesWhen, this.strings.connSeesData] :
        [this.strings.connNeverSessions, this.strings.connNeverCode, this.strings.connNeverSignIns, this.strings.connNeverAnything],
        (item: string) => {
          Text(item)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');
        }, (item: string) => item);
    }
    .alignItems(HorizontalAlign.Start)
    .layoutWeight(1)
    .padding({ left: 14, right: 10, top: 12, bottom: 13 });
  }

  @Styles
  groupCard() {
    .width('100%')
    .borderRadius(15)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .clip(true)
  }
}
