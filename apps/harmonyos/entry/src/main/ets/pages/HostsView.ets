// Paired computers (hosts) management page modeled after Kettu for iOS (HostsView.swift):
// Online and Offline grouped hairline cards, OS system tiles, live connection route & session
// activity, optional load bars, subtle per-host actions & detail sheet, and Add a computer.

import type { UIContext } from '@kit.ArkUI';
import type {
  HostActiveRouteInfo,
  HostRelayCapabilities,
  HostRelayChainItem,
  HostRelayPreferenceUi,
  HostRelayRoutePreference,
  HostRemoteDesktopPath,
  HostSignal,
  HostSummary,
  DeviceJoinNotice, PendingPairingCard,
  SessionSummary,
} from '@yuyu/kit';
import {
  buildHostRelayChain,
  directOnlyUnreachableDetailText,
  classifyHostActiveRoute,
  effectiveHostRelayPreference,
  formatHostRouteDisplay,
  formatSponsorRouteLabel,
  hostRelayRouteFromSlot,
  hostRemoteDesktopPath,
  IOS_PARITY_UI,
  isDualRelayHost,
  normalizedDeviceName,
  ownRelayDisplayName,
  parseHostRelayRouteUi,
  PRO_RELAY,
  RELAY_URL,
  safeOfficialRegionName,
  sanitizeOfficialRegionLabel,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { computerRemoval } from '../yuyu/parity/YuyuComputersActions';
import type { ComputerRemoval } from '../yuyu/parity/YuyuComputersActions';
import { formatAppActionFailure, runSheetSubmit } from '../state/ActionFeedback';
import { SettingSwitch } from '../components/SettingSwitch';
import {
  emptyRelaySnapshot,
  RELAY_REGION_STATE_KEY,
  relayRegions,
  RelayRegionRow,
  RelayRegionSnapshot,
} from '../state/RelayRegionStore';
import type { ThemePalette } from '../theme/Palette';
import { formatCount } from '../state/CountWords';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import { relayComboStrings } from '../theme/RelayComboStrings';
import { desktopStrings } from '../yuyu/RemoteDesktopStrings';
import { connectionSponsorStrings } from '../yuyu/ConnectionStrings';
import { showAppToast } from '../components/ToastOverlay';
import { sessionCardText } from '../yuyu/YuyuSessionCardText';
import { hostRenamedText } from '../yuyu/YuyuHostText';
import { isUnknownMethodError, rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { accountUnreachableText } from '../yuyu/YuyuRemoteText';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AccountComputersSection } from '../components/AccountComputersSection';
import { ConnectionMark } from '../components/ConnectionMark';
import { FleetUpdateBanner, FleetUpdateSheet } from '../components/FleetUpdateSheet';
import { HostMarkTile, platformDisplayName } from '../components/HostIcon';
import { HostLoadLine } from '../components/HostLoadParts';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { YuyuIcon } from '../components/YuyuIcon';
import { pairingText } from '../yuyu/YuyuPairingText';
import { DamagedPairingsCard } from '../components/DamagedPairingsCard';
import { PageTitleBar } from '../components/PageTitleBar';
import { RemoteAccessPage } from './RemoteAccessPage';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from '../components/Scrim';

interface HostRowStats {
  running: number;
  needsYou: number;
  projects: number;
  totalSessions: number;
}

function resolveSignal(host: HostSummary): HostSignal {
  if (host.signal !== undefined) {
    return host.signal;
  }
  return host.connection === 'offline' ? 'offline' : 'connected';
}

function isOfflineGroupHost(host: HostSummary): boolean {
  const signal = resolveSignal(host);
  return signal === 'offline' || signal === 'unreachable';
}

function formatSystemLine(host: HostSummary): string {
  const os = platformDisplayName(host.platform);
  const parts: string[] = [];
  if (os.length > 0) {
    parts.push(os);
  }
  if (host.version.length > 0) {
    parts.push(`Yuyu Code ${host.version}`);
  }
  return parts.join(' · ');
}

function formatRelayName(
  host: HostSummary,
  regions: RelayRegionSnapshot,
  strings: YuyuStrings,
  caps?: HostRelayCapabilities,
): string {
  const origin = host.relayOrigin ?? '';
  const isOwn = origin.length > 0 && (
    (caps !== undefined && caps.ownOrigin !== null && caps.ownOrigin === origin) ||
    regions.ownRows.some((row: RelayRegionRow): boolean => row.origin === origin)
  );
  if (isOwn) {
    return strings.hostsRouteOwnBadge;
  }
  const sponsor = regions.sponsorRows.find((row: RelayRegionRow): boolean => row.origin === origin);
  if (sponsor !== undefined) {
    const safeName = safeOfficialRegionName(
      sponsor.name, sponsor.names, strings.language, sponsor.origin, strings.connMainRelay, strings.hostsRouteOfficialBadge,
    );
    const sponsorName = safeName === strings.hostsRouteOfficialBadge
      ? sanitizeOfficialRegionLabel(host.relayRegion, '') : safeName;
    const copy = connectionSponsorStrings(strings.language);
    return formatSponsorRouteLabel(sponsorName, copy.sponsorNode, copy.sponsorNodeRegion);
  }
  if (origin.length > 0) {
    if (origin === RELAY_URL) {
      return strings.hostsRouteOfficialRegionBadge.replace('%s', strings.connMainRelay);
    }
    for (let i = 0; i < regions.rows.length; i++) {
      const row = regions.rows[i];
      if (row.state !== 'own' && row.origin === origin) {
        const cleanName = safeOfficialRegionName(
          row.name,
          row.names,
          strings.language,
          row.origin,
          strings.connMainRelay,
          strings.hostsRouteOfficialBadge,
        );
        return cleanName === strings.hostsRouteOfficialBadge
          ? strings.hostsRouteOfficialBadge
          : strings.hostsRouteOfficialRegionBadge.replace('%s', cleanName);
      }
    }
  }
  const safeRegion = sanitizeOfficialRegionLabel(host.relayRegion, '');
  if (safeRegion.length > 0) {
    return strings.hostsRouteOfficialRegionBadge.replace('%s', safeRegion);
  }
  return strings.hostsRouteOfficialBadge;
}

function computeHostStats(store: AppStore, hostId: string): HostRowStats {
  let running = 0;
  let needsYou = 0;
  let totalSessions = 0;
  const projectSet: Set<string> = new Set<string>();
  const sessions: SessionSummary[] = store.sessions;
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    if (s.hostId !== hostId || s.archivedAt !== undefined) {
      continue;
    }
    totalSessions += 1;
    if (s.phase === 'running') {
      running += 1;
    } else if (s.phase === 'needs_you') {
      needsYou += 1;
    }
    if (s.projectPath.length > 0) {
      projectSet.add(s.projectPath);
    }
  }
  const liveProjects = store.hostProjectsByHost[hostId];
  const projects = liveProjects !== undefined && liveProjects.length > 0 ? liveProjects.length : projectSet.size;
  return {
    running: running,
    needsYou: needsYou,
    projects: projects,
    totalSessions: totalSessions,
  };
}

function clampPercent(value: number): number {
  if (value < 0) {
    return 0;
  }
  if (value > 100) {
    return 100;
  }
  return Math.round(value);
}

@Component
struct CountedSectionHeader {
  @Prop title: string = '';
  @Prop count: number = 0;
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;

  build() {
    Row({ space: 6 }) {
      Text(this.title)
        .fontSize(scaledFont(YuyuType.section.size, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);
      Text(`${this.count}`)
        .fontSize(scaledFont(YuyuType.section.size, this.textSizeIndex))
        .fontWeight(FontWeight.Regular)
        .fontColor(this.palette.faint);
    }
    .width('100%')
    .padding({ left: 14, right: 14, bottom: 7 });
  }
}

@Component
struct LoadMeterItem {
  @Prop label: string = '';
  @Prop percent: number = 0;
  @Prop fillColor: string = '#2A78D6';
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;

  build() {
    Row({ space: 6 }) {
      Text(this.label)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink3);
      Stack({ alignContent: Alignment.Start }) {
        Row()
          .width(38)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.ringTrack);
        Row()
          .width(`${Math.max(4, clampPercent(this.percent))}%`)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.fillColor);
      }
      .width(38)
      .height(4)
      .clip(true);
      Text(`${clampPercent(this.percent)}%`)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink);
    }
    .alignItems(VerticalAlign.Center);
  }
}

@Component
struct DetailInfoRowItem {
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop mono: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;

  build() {
    Row({ space: 12 }) {
      Text(this.label)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink);
      Blank();
      Text(this.value)
        .fontSize(scaledFont(14.5, this.textSizeIndex))
        .fontFamily(this.mono ? MONO_FONT_FAMILY : '')
        .fontColor(this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: '62%' });
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 });
  }
}

@Component
struct DetailFigureCellItem {
  @Prop value: number = 0;
  @Prop label: string = '';
  @Prop attention: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;

  build() {
    Column({ space: 2 }) {
      Text(`${this.value}`)
        .fontSize(scaledFont(23, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.attention && this.value > 0 ? this.palette.att : this.palette.ink);
      Text(this.label)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: 14, right: 14, top: 11, bottom: 11 });
  }
}

@Component
struct HostLoadLineRow {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: 'en' | 'zh-CN' = 'en';

  build() {
    if (this.store.hostLoadRevision >= 0 && this.store.hostLoadByHost[this.hostId] !== undefined) {
      Row() {
        HostLoadLine({
          load: this.store.hostLoadByHost[this.hostId].load,
          palette: this.palette,
          language: this.language,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .padding({ left: 66, right: 14, bottom: 10 })
      .width('100%');
    }
  }
}

@Component
struct ComputerRowItem {
  @ObjectLink store: AppStore;
  @Prop host: HostSummary;
  @Prop runningCount: number = 0;
  @Prop needsYouCount: number = 0;
  @Prop projectCount: number = 0;
  @Prop totalSessionCount: number = 0;
  @Prop connectionText: string = '';
  @Prop routeBadgeText: string = '';
  @Prop isDualRelay: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  onInspect: () => void = () => {};
  onRetry: () => void = () => {};
  onRequestRemove: () => void = () => {};

  private liveHost(): HostSummary {
    return this.store.hostById(this.host.id) ?? this.host;
  }

  private signal(): HostSignal {
    return resolveSignal(this.liveHost());
  }

  private isAway(): boolean {
    return this.signal() === 'offline';
  }

  private isFailed(): boolean {
    return this.signal() === 'unreachable';
  }

  private isConnected(): boolean {
    return this.liveHost().connection !== 'offline';
  }

  private savedSessionsText(): string {
    if (this.totalSessionCount === 1) {
      return this.strings.hostsSavedOne;
    }
    return this.strings.hostsSavedMany.replace('%d', `${this.totalSessionCount}`);
  }

  private memoryBarColor(percent: number): string {
    if (percent >= 90) {
      return this.palette.limitBad;
    }
    if (percent >= 75) {
      return this.palette.limitWarn;
    }
    return this.palette.violet;
  }

  @Builder
  private RowMenu() {
    Menu() {
      if (!this.isConnected()) {
        MenuItem({ content: this.strings.hostsReconnect })
          .onClick(() => {
            this.onRetry();
          });
      }
      MenuItem({ content: this.strings.hostsDetails })
        .onClick(() => {
          this.onInspect();
        });
      MenuItem({ content: this.strings.unpairHost })
        .contentFontColor(this.palette.dangerStrong)
        .onClick(() => {
          this.onRequestRemove();
        });
    }
  }

  build() {
    Row({ space: 12 }) {
      HostMarkTile({
        platform: this.host.platform,
        palette: this.palette,
        tileSize: 40,
        tileRadius: 11,
        iconSize: 20,
        dimmed: this.isAway(),
      });

      Column({ space: 0 }) {
        // Row 1: Display name + optional latency badge + subtle overflow menu
        Row({ space: 8 }) {
          Text(this.host.name)
            .fontSize(scaledFont(16.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.isAway() ? this.palette.faint : this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (this.isConnected() && this.liveHost().latencyMs !== null) {
            Text(`${this.liveHost().latencyMs} ms`)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .backgroundColor(this.palette.subtle)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(999);
          }

          Button() {
            YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.faint });
          }
          .width(36)
          .height(32)
          .backgroundColor(Color.Transparent)
          .accessibilityText(sessionStrings(this.strings.language).more)
          .bindMenu(this.RowMenu);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        // Row 2: System & Kettu version ("Windows · Kettu 0.1.43")
        if (formatSystemLine(this.host).length > 0) {
          Text(formatSystemLine(this.host))
            .fontSize(scaledFont(YuyuType.facts.size, this.textSizeIndex))
            .fontColor(this.isAway() ? this.palette.faint : this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .margin({ top: 1 });
        }

        // Row 3: Connection status dot + route badge + dual-relay hint
        Row({ space: 6 }) {
          ConnectionMark({
            signal: this.signal(),
            palette: this.palette,
            dotSize: 8,
          });
          Text(this.routeBadgeText.length > 0 ? this.routeBadgeText : this.connectionText)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(this.isConnected() ? FontWeight.Medium : FontWeight.Regular)
            .fontColor(this.isAway() ? this.palette.ink3 : this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);
          if (this.isConnected() && this.isDualRelay) {
            Text(this.strings.hostsDualRelaySubtitle)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(999);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .margin({ top: 7 });

        // Row 4: Activity summary ("2 running · 1 needs you · 6 projects") or cached session count
        if (this.isConnected()) {
          Text() {
            if (this.runningCount > 0) {
              Span(`${this.runningCount}`)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Span(this.strings.hostsRunningSuffix)
                .fontColor(this.palette.ink2);
            }
            if (this.needsYouCount > 0) {
              if (this.runningCount > 0) {
                Span(' · ').fontColor(this.palette.ink3);
              }
              Span(`${this.needsYouCount}${this.needsYouCount === 1 ? this.strings.hostsNeedsYouSuffix : this.strings.hostsNeedYouSuffix}`)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att);
            }
            if (this.projectCount > 0) {
              if (this.runningCount > 0 || this.needsYouCount > 0) {
                Span(' · ').fontColor(this.palette.ink3);
              }
              Span(`${this.projectCount}`)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Span(this.projectCount === 1 ? this.strings.hostsProjectOne : this.strings.hostsProjectMany)
                .fontColor(this.palette.ink2);
            } else if (this.runningCount === 0 && this.needsYouCount === 0) {
              Span(`${this.totalSessionCount}`)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Span(this.totalSessionCount === 1 ? this.strings.hostsSessionOne : this.strings.hostsSessionMany)
                .fontColor(this.palette.ink2);
            }
          }
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 3 });
        } else {
          Text(this.savedSessionsText())
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.isAway() ? this.palette.ink3 : this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .margin({ top: 3 });
        }

        // Row 5: Live CPU & memory mini-bars when host load is available
        if (this.isConnected() && this.liveHost().cpuPercent !== undefined && this.liveHost().memoryPercent !== undefined) {
          Row({ space: 14 }) {
            LoadMeterItem({
              label: 'CPU',
              percent: this.liveHost().cpuPercent!,
              fillColor: this.palette.primaryInk,
              textSizeIndex: this.textSizeIndex,
              palette: this.palette,
            });
            LoadMeterItem({
              label: this.strings.hostsMemLabel,
              percent: this.liveHost().memoryPercent!,
              fillColor: this.memoryBarColor(this.liveHost().memoryPercent!),
              textSizeIndex: this.textSizeIndex,
              palette: this.palette,
            });
          }
          .margin({ top: 8 });
        }

        // Row 6: Compact secondary Retry button when connection failed (1:1 with iOS)
        if (this.isFailed()) {
          Row() {
            Text(this.strings.retry)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .padding({ left: 13, right: 13, top: 6, bottom: 6 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(8)
              .border({ width: 0.5, color: this.palette.line })
              .stateStyles({
                pressed: {
                  .backgroundColor(this.palette.hover)
                },
                normal: {
                  .backgroundColor(this.palette.subtle)
                },
              })
              .onClick(() => {
                this.onRetry();
              });
          }
          .margin({ top: 9 });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .id('hosts-row:' + this.host.id)
    .alignItems(VerticalAlign.Top)
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
      normal: {
        .backgroundColor(Color.Transparent)
      },
    })
    .onClick(() => {
      this.onInspect();
    });
  }
}

// Use the measured section rather than guessing a height for each translated row.
export function revealComputerSection(ui: UIContext, scroller: Scroller, viewport: string, target: string,
  current: () => boolean, available: () => boolean, missing: () => void): () => void {
  const observer = ui.getUIObserver();
  let pending = true;
  const cancel = (): void => {
    if (!pending) return;
    pending = false;
    observer.off('didLayout', reveal);
  };
  const reveal = (): void => {
    if (!pending) return;
    cancel();
    if (!current()) return;
    if (!available()) {
      missing();
      return;
    }
    const components = ui.getComponentUtils();
    const row = components.getRectangleById(target);
    const view = components.getRectangleById(viewport);
    if (row.size.height <= 0 || view.size.height <= 0) {
      missing();
      return;
    }
    const offset = scroller.currentOffset().yOffset + ui.px2vp(row.windowOffset.y - view.windowOffset.y);
    scroller.scrollTo({ xOffset: 0, yOffset: Math.max(0, offset - 12) });
  };
  observer.on('didLayout', reveal);
  return cancel;
}

@Component
export struct HostsView {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageLink(RELAY_REGION_STATE_KEY) regions: RelayRegionSnapshot = emptyRelaySnapshot();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  @Link remoteAccessHostId: string;
  onBack: () => void = () => {};
  onOpenHost?: (hostId: string) => void;
  initialPanel: '' | 'damaged' | 'otherAccounts' | 'updates' = '';
  onInitialConsumed?: () => void;
  private readonly scroller: Scroller = new Scroller();
  private cancelPanel?: () => void;

  @State detailOpen: boolean = false;
  @State detailHostId: string = '';
  @State fleetSheetOpen: boolean = false;
  @State confirmRemoveId: string = '';
  @State confirmRemoveName: string = '';
  private removal?: ComputerRemoval;
  private watchedLoadHosts: string[] = [];

  aboutToAppear(): void {
    void this.store.refreshDevices();
    const online = this.onlineHosts();
    const watched: string[] = [];
    for (let i = 0; i < online.length; i++) {
      const h = online[i];
      if (this.store.isHostLoadSupported(h.id)) {
        this.store.startWatchingHostLoad(h.id);
        watched.push(h.id);
      }
    }
    this.watchedLoadHosts = watched;
    this.openInitialPanel();
  }

  private openInitialPanel(): void {
    const panel = this.initialPanel;
    if (!panel) return;
    this.initialPanel = '';
    const current = this.store.pageEntryGuard();
    this.onInitialConsumed?.();
    if (!current() || this.remoteAccessHostId) return;
    const missing = (): void => this.store.showToast(sessionCardText(this.strings.language === 'zh-CN').unavailable);
    if (panel === 'updates') {
      if (!this.store.hosts.some((h: HostSummary): boolean => h.connectionReason !== 'other_account' &&
        h.connectionReason !== 'removed' && h.connectionReason !== 'rejected' && h.connection !== 'offline' &&
        this.store.hostOnline(h.id) && this.store.hostUpdateSupportedByHost[h.id] === true)) {
        missing();
        return;
      }
      this.fleetSheetOpen = true;
      this.cancelPanel = (): void => { this.fleetSheetOpen = false; };
      return;
    }
    const damaged = (): boolean => this.store.hostsUnread || this.store.unreadableHostIds.length > 0;
    let target = 'hosts-damaged';
    let available = damaged;
    if (panel === 'otherAccounts') {
      const host = this.store.hosts.find((h: HostSummary): boolean => h.connectionReason === 'other_account');
      if (!host) {
        missing();
        return;
      }
      const id = host.id;
      const pairedAt = host.pairedAt;
      target = 'hosts-row:' + id;
      available = (): boolean => {
        const row = this.store.hostById(id);
        return row !== undefined && row.pairedAt === pairedAt && row.connectionReason === 'other_account';
      };
    } else if (!damaged()) {
      if (!this.store.hostStorageError) {
        missing();
        return;
      }
      target = 'hosts-storage';
      available = (): boolean => this.store.hostStorageError;
    }
    this.cancelPanel = revealComputerSection(this.getUIContext(), this.scroller, 'hosts-list', target,
      current, available, missing);
  }

  aboutToDisappear(): void {
    this.removal = undefined;
    this.cancelPanel?.();
    this.cancelPanel = undefined;
    for (let i = 0; i < this.watchedLoadHosts.length; i++) {
      this.store.stopWatchingHostLoad(this.watchedLoadHosts[i]);
    }
    this.watchedLoadHosts = [];
  }

  private onlineHosts(): HostSummary[] {
    return this.store.hosts.filter((host: HostSummary): boolean => !isOfflineGroupHost(host));
  }

  private offlineHosts(): HostSummary[] {
    return this.store.hosts.filter((host: HostSummary): boolean => isOfflineGroupHost(host));
  }

  private inspectedHost(): HostSummary | undefined {
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.hosts[i].id === this.detailHostId) {
        return this.store.hosts[i];
      }
    }
    return undefined;
  }

  private openDetail(host: HostSummary): void {
    if (this.onOpenHost !== undefined) {
      this.onOpenHost(host.id);
      return;
    }
    this.detailHostId = host.id;
    this.detailOpen = true;
  }

  @Builder
  private FleetUpdateSheetModal() {
    FleetUpdateSheet({
      store: this.store,
      palette: this.palette,
      language: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onClose: (): void => { this.fleetSheetOpen = false; },
    });
  }

  private askRemove(host: HostSummary): void {
    if (IOS_PARITY_UI) {
      const target = computerRemoval(this.store, host.id);
      if (!target || target.name !== host.name) return;
      this.removal = target;
    }
    this.detailOpen = false;
    this.confirmRemoveId = host.id;
    this.confirmRemoveName = host.name;
  }

  private hostKey(host: HostSummary): string {
    const stats = computeHostStats(this.store, host.id);
    const caps = this.store.hostRelayCapabilities(host.id);
    return `${host.id}/${host.name}/${host.connection}/${host.signal ?? ''}/${host.connectionReason ?? ''}/${host.relayOrigin ?? ''}/${host.relayRegion ?? ''}/${host.relayIsOwn === true ? 1 : 0}/${host.relayPreference ?? 'auto'}/${caps.hasOfficial}/${caps.hasOwn}/${caps.ownOrigin ?? ''}/${stats.running}/${stats.needsYou}/${stats.projects}/${stats.totalSessions}/${this.strings.language}`;
  }

  private routeBadgeForHost(host: HostSummary): string {
    const copy = sessionStrings(this.strings.language);
    const caps = this.store.hostRelayCapabilities(host.id);
    const display = formatHostRouteDisplay(host, this.regions.rows, this.regions.ownRows, caps, {
      language: this.strings.language,
      direct: this.strings.hostsRouteDirectBadge,
      officialBadge: this.strings.hostsRouteOfficialBadge,
      officialRegionBadge: this.strings.hostsRouteOfficialRegionBadge,
      ownBadge: this.strings.hostsRouteOwnBadge,
      mainRelay: this.strings.connMainRelay,
      connecting: copy.connecting,
      reconnecting: copy.reconnecting,
      offline: this.strings.connectionOffline,
      unreachable: host.connectionReason === 'company_relay' ? yuyuInstanceCopy(this.strings.language).ownRelayDenied :
        host.connectionReason === 'account_unreachable'
        ? accountUnreachableText(this.strings.language) : this.strings.connStatusUnreachable,
      removed: copy.removed,
      updateClient: copy.updateClient,
      updateHost: copy.updateHost,
      otherAccount: copy.otherAccount,
      lanHost: this.strings.hostsLanHost,
      sponsorBadge: connectionSponsorStrings(this.strings.language).sponsorNode,
      sponsorRegionBadge: connectionSponsorStrings(this.strings.language).sponsorNodeRegion,
    }, this.regions.sponsorRows);
    return display.badge;
  }

  private channelsLabel(hostId: string): string {
    const caps = this.store.hostRelayCapabilities(hostId);
    const hasCloud = PRO_RELAY ? caps.hasOfficial : (caps.hasCommunity ?? caps.hasOfficial);
    if (hasCloud && caps.hasOwn) {
      return caps.ownPinned ? this.strings.hostChannelsDualPinned : this.strings.hostChannelsDual;
    }
    if (hasCloud) {
      return this.strings.hostChannelsOfficial;
    }
    if (caps.hasOwn) {
      return caps.ownPinned ? this.strings.hostChannelsOwnPinned : this.strings.hostChannelsOwn;
    }
    return this.strings.hostChannelsDirectOnly;
  }

  private routePreferenceDesc(pref: HostRelayRoutePreference): string {
    const c = relayComboStrings(this.strings.language);
    if (pref === 'auto') {
      return c.routeOverrideAutoDesc;
    }
    if (pref === 'follow') {
      return c.routeOverrideFollowDesc;
    }
    return c.routeOverridePreferDesc;
  }

  private hostRelayChainFor(host: HostSummary): HostRelayChainItem[] {
    const relay = this.store.savedHostRelay(host.id);
    const live = typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(host.id)
      : null;
    return buildHostRelayChain(host, relay, this.regions.rows, this.regions.ownRows, live);
  }

  private hostActiveRouteFor(host: HostSummary): HostActiveRouteInfo {
    const relay = this.store.savedHostRelay(host.id);
    const live = typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(host.id)
      : null;
    return classifyHostActiveRoute(host, relay, this.regions.rows, this.regions.ownRows, live);
  }

  private hostRdPathFor(host: HostSummary): HostRemoteDesktopPath {
    const relay = this.store.savedHostRelay(host.id);
    const live = typeof relayRegions.hostRelayStatus === 'function'
      ? relayRegions.hostRelayStatus(host.id)
      : null;
    const eligible = !!relay && this.regions.rdNodes.length > 0 && relayRegions.allowsRdRelay(host.id, relay);
    return hostRemoteDesktopPath(host, relay, this.regions.rows, this.regions.ownRows, live, eligible);
  }

  private hostRouteUiFor(host: HostSummary): HostRelayPreferenceUi {
    return parseHostRelayRouteUi(host.relayPreference, this.hostRelayChainFor(host));
  }

  private chainItemShortLabel(item: HostRelayChainItem): string {
    const c = relayComboStrings(this.strings.language);
    if (item.kind === 'official') return c.officialTitle;
    if (item.kind === 'community') return c.communityTitle;
    if (item.name !== undefined && item.name.length > 0) return item.name;
    if (item.origin !== undefined && item.origin.length > 0) return ownRelayDisplayName(item.origin);
    return c.ownDefaultName;
  }

  private defaultPreferRouteFor(host: HostSummary): HostRelayRoutePreference {
    const ui = this.hostRouteUiFor(host);
    if (ui.preferredSlot !== null) {
      return hostRelayRouteFromSlot(ui.preferredSlot);
    }
    const chain = this.hostRelayChainFor(host);
    if (chain.length > 0) {
      return hostRelayRouteFromSlot(chain[0].slot);
    }
    return 'follow';
  }

  private rdPathSummaryText(host: HostSummary): string {
    const c = relayComboStrings(this.strings.language);
    const rd = this.hostRdPathFor(host);
    if (rd.directOrP2pOnly) {
      return c.routeRdDirectP2pOnly;
    }
    const labels: string[] = [];
    for (let i = 0; i < rd.relayFallbacks.length; i++) {
      labels.push(this.chainItemShortLabel(rd.relayFallbacks[i]));
    }
    if (rd.desktopNode) labels.push(desktopStrings(this.strings.language).rdNode);
    return c.routeRdViaRelays.replace('%s', labels.join(' → '));
  }

  private pendingBannerSubtitle(card: PendingPairingCard): string {
    const hostName = card.targets.length > 0 ? card.targets[0].hostName : '';
    return this.strings.hostsPendingApprovalBody
      .replace('{device}', card.device.name)
      .replace('{host}', hostName);
  }

  private detailRouteLabel(host: HostSummary): string {
    if (host.connection === 'direct') {
      return this.strings.connectionDirect;
    }
    return this.connectionLabel(host);
  }

  @Builder
  private RouteSegmentButton(hostId: string, pref: HostRelayRoutePreference, label: string, selected: boolean) {
    Row() {
      Text(label)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(selected ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(selected ? this.palette.ink : this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .layoutWeight(1)
    .height(34)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .borderRadius(9)
    .backgroundColor(selected ? this.palette.card : Color.Transparent)
    .shadow(selected ? { radius: 4, color: '#1A000000', offsetY: 1 } : { radius: 0, color: Color.Transparent })
    .onClick(() => {
      this.store.setHostRelayPreference(hostId, pref);
    });
  }

  @Styles
  groupCard() {
    .width('100%')
    .borderRadius(18)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .clip(true)
  }

  @Builder
  private HostDetailSheet() {
    Scroll() {
      Column({ space: 18 }) {
        if (this.inspectedHost() !== undefined) {
          // Hero: large OS tile, computer name, status line, system & version
          Row({ space: 14 }) {
            HostMarkTile({
              platform: this.inspectedHost()!.platform,
              palette: this.palette,
              tileSize: 56,
              tileRadius: 15,
              iconSize: 28,
              dimmed: resolveSignal(this.inspectedHost()!) === 'offline',
              raised: true,
            });
            Column({ space: 3 }) {
              Text(this.inspectedHost()!.name)
                .fontSize(scaledFont(20, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Row({ space: 7 }) {
                ConnectionMark({
                  signal: resolveSignal(this.inspectedHost()!),
                  palette: this.palette,
                  dotSize: 8,
                });
                Text(this.connectionLabel(this.inspectedHost()!))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
              .width('100%');
              if (formatSystemLine(this.inspectedHost()!).length > 0) {
                Text(formatSystemLine(this.inspectedHost()!))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1);
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 4, right: 48, top: 6 });

          if (this.store.isDirectOnlyUnreachableHost(this.inspectedHost()!.id)) {
            Column() {
              Text(directOnlyUnreachableDetailText(this.strings.language, this.store.isPhoneDevice()))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(19, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .wordBreak(WordBreak.BREAK_WORD)
                .width('100%');
            }
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .groupCard();
          }

          // 3-figure strip matching iOS HostView FigureStrip
          Row({ space: 0 }) {
            Column() {
              DetailFigureCellItem({
                value: computeHostStats(this.store, this.inspectedHost()!.id).running,
                label: this.strings.sectionRunning,
                attention: false,
                textSizeIndex: this.store.textSizeIndex,
                palette: this.palette,
              });
            }
            .layoutWeight(1);
            Divider()
              .vertical(true)
              .height(34)
              .color(this.palette.line)
              .strokeWidth(0.5);
            Column() {
              DetailFigureCellItem({
                value: computeHostStats(this.store, this.inspectedHost()!.id).needsYou,
                label: this.strings.sectionNeedsYou,
                attention: true,
                textSizeIndex: this.store.textSizeIndex,
                palette: this.palette,
              });
            }
            .layoutWeight(1);
            Divider()
              .vertical(true)
              .height(34)
              .color(this.palette.line)
              .strokeWidth(0.5);
            Column() {
              DetailFigureCellItem({
                value: computeHostStats(this.store, this.inspectedHost()!.id).totalSessions,
                label: this.strings.tabSessions,
                attention: false,
                textSizeIndex: this.store.textSizeIndex,
                palette: this.palette,
              });
            }
            .layoutWeight(1);
          }
          .groupCard();

          // Live Route & Failover Status + Per-host 3-way override (Follow host / Auto / Prefer) + RD path
          if (this.hostRelayChainFor(this.inspectedHost()!).length > 0 ||
            isDualRelayHost(this.store.hostRelayCapabilities(this.inspectedHost()!.id))) {
            Column({ space: 8 }) {
              Text(relayComboStrings(this.strings.language).routeSectionTitle)
                .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 6, right: 6 })
                .width('100%');

              Column({ space: 10 }) {
                // Active failover / primary status banner
                if (this.inspectedHost()!.connection !== 'offline') {
                  Row({ space: 8 }) {
                    Text(this.hostActiveRouteFor(this.inspectedHost()!).isFailover
                      ? relayComboStrings(this.strings.language).routeFailoverBadge
                        .replace('%d', String(this.hostActiveRouteFor(this.inspectedHost()!).activeRank ?? 2))
                      : (this.inspectedHost()!.connection === 'direct'
                        ? relayComboStrings(this.strings.language).routeBadgeDirect
                        : relayComboStrings(this.strings.language).routePrimaryOnline))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.hostActiveRouteFor(this.inspectedHost()!).isFailover
                        ? this.palette.warning
                        : this.palette.success)
                      .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
                      .backgroundColor(this.hostActiveRouteFor(this.inspectedHost()!).isFailover
                        ? this.palette.warningTint
                        : this.palette.successTint)
                      .borderRadius(999);
                    Blank();
                    if (this.inspectedHost()!.latencyMs !== null) {
                      Text(`${this.inspectedHost()!.latencyMs} ms`)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);

                  if (this.hostActiveRouteFor(this.inspectedHost()!).isFailover &&
                    this.hostActiveRouteFor(this.inspectedHost()!).primarySlot !== null) {
                    Text(relayComboStrings(this.strings.language).routeFailoverDetail.replace(
                      '%s',
                      this.chainItemShortLabel(this.hostActiveRouteFor(this.inspectedHost()!).primarySlot!),
                    ))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .lineHeight(scaledFont(17, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                      .backgroundColor(this.palette.warningTint)
                      .borderRadius(9)
                      .width('100%');
                  }
                }

                // Active host relay chain pills
                if (this.hostRelayChainFor(this.inspectedHost()!).length > 0) {
                  Flex({ wrap: FlexWrap.Wrap }) {
                    ForEach(this.hostRelayChainFor(this.inspectedHost()!), (item: HostRelayChainItem) => {
                      Text(`${item.rank !== null ? `#${item.rank} ` : ''}${this.chainItemShortLabel(item)}`)
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontWeight(item.active ? FontWeight.Medium : FontWeight.Regular)
                        .fontColor(item.active ? this.palette.primaryInk : this.palette.ink2)
                        .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                        .backgroundColor(item.active ? this.palette.primaryBg : this.palette.subtle)
                        .borderRadius(999)
                        .margin({ right: 6, bottom: 6 });
                    }, (item: HostRelayChainItem) => `${item.slot}/${item.active}/${item.rank ?? 'auto'}/${item.name ?? ''}`);
                  }
                  .width('100%');
                }

                // 3-way route override segmented control (Follow host / Auto / Prefer)
                if (this.hostRelayChainFor(this.inspectedHost()!).length >= 2 ||
                  (PRO_RELAY && isDualRelayHost(this.store.hostRelayCapabilities(this.inspectedHost()!.id)))) {
                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

                  Text(relayComboStrings(this.strings.language).routeOverrideLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .width('100%');

                  Row({ space: 3 }) {
                    this.RouteSegmentButton(
                      this.inspectedHost()!.id,
                      'follow',
                      relayComboStrings(this.strings.language).routeOverrideFollow,
                      this.hostRouteUiFor(this.inspectedHost()!).mode === 'follow',
                    );
                    this.RouteSegmentButton(
                      this.inspectedHost()!.id,
                      'auto',
                      relayComboStrings(this.strings.language).routeOverrideAuto,
                      this.hostRouteUiFor(this.inspectedHost()!).mode === 'auto',
                    );
                    this.RouteSegmentButton(
                      this.inspectedHost()!.id,
                      this.defaultPreferRouteFor(this.inspectedHost()!),
                      relayComboStrings(this.strings.language).routeOverridePrefer,
                      this.hostRouteUiFor(this.inspectedHost()!).mode === 'prefer',
                    );
                  }
                  .width('100%')
                  .padding(3)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(12);

                  if (this.hostRouteUiFor(this.inspectedHost()!).mode === 'prefer' &&
                    this.hostRelayChainFor(this.inspectedHost()!).length > 0) {
                    Flex({ wrap: FlexWrap.Wrap }) {
                      ForEach(this.hostRelayChainFor(this.inspectedHost()!), (item: HostRelayChainItem) => {
                        Text(this.chainItemShortLabel(item))
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontWeight(this.hostRouteUiFor(this.inspectedHost()!).preferredSlot === item.slot
                            ? FontWeight.Medium : FontWeight.Regular)
                          .fontColor(this.hostRouteUiFor(this.inspectedHost()!).preferredSlot === item.slot
                            ? this.palette.onFill : this.palette.ink2)
                          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                          .backgroundColor(this.hostRouteUiFor(this.inspectedHost()!).preferredSlot === item.slot
                            ? this.palette.control : this.palette.subtle)
                          .borderRadius(999)
                          .margin({ right: 6, bottom: 6 })
                          .onClick(() => {
                            this.store.setHostRelayPreference(this.inspectedHost()!.id, hostRelayRouteFromSlot(item.slot));
                          });
                      }, (item: HostRelayChainItem) => `pick/${item.slot}/${this.hostRouteUiFor(this.inspectedHost()!).preferredSlot ?? ''}`);
                    }
                    .width('100%');
                  }

                  Text(this.routePreferenceDesc(effectiveHostRelayPreference(this.inspectedHost()!.relayPreference)))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .lineHeight(scaledFont(17, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                }

                // Remote Desktop cross-network QoS path summary
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                Row({ space: 8 }) {
                  Text(relayComboStrings(this.strings.language).routeRdPathTitle)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  Blank();
                  Text(this.rdPathSummaryText(this.inspectedHost()!))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.hostRdPathFor(this.inspectedHost()!).directOrP2pOnly
                      ? this.palette.warning : this.palette.ink2)
                    .maxLines(2)
                    .textAlign(TextAlign.End)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 12, bottom: 12 })
              .groupCard();
            }
            .width('100%');
          }

          // System & connection details card
          Column() {
            DetailInfoRowItem({
              label: this.strings.hostsRouteLabel,
              value: this.detailRouteLabel(this.inspectedHost()!),
              mono: false,
              textSizeIndex: this.store.textSizeIndex,
              palette: this.palette,
            });
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            DetailInfoRowItem({
              label: this.strings.hostChannelsLabel,
              value: this.channelsLabel(this.inspectedHost()!.id),
              mono: false,
              textSizeIndex: this.store.textSizeIndex,
              palette: this.palette,
            });
            if (this.inspectedHost()!.addresses.length > 0 && this.inspectedHost()!.addresses[0].length > 0) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              DetailInfoRowItem({
                label: this.strings.hostsAddressLabel,
                value: this.inspectedHost()!.addresses[0],
                mono: true,
                textSizeIndex: this.store.textSizeIndex,
                palette: this.palette,
              });
            }
            if (this.inspectedHost()!.latencyMs !== null && this.inspectedHost()!.connection !== 'offline') {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              DetailInfoRowItem({
                label: this.strings.hostsLatencyLabel,
                value: `${this.inspectedHost()!.latencyMs} ms`,
                mono: true,
                textSizeIndex: this.store.textSizeIndex,
                palette: this.palette,
              });
            }
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            DetailInfoRowItem({
              label: this.strings.hostDeviceNameLabel,
              value: this.store.effectiveDeviceName(),
              mono: false,
              textSizeIndex: this.store.textSizeIndex,
              palette: this.palette,
            });
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            DetailInfoRowItem({
              label: this.strings.hostsSystemLabel,
              value: platformDisplayName(this.inspectedHost()!.platform) || this.inspectedHost()!.platform,
              mono: false,
              textSizeIndex: this.store.textSizeIndex,
              palette: this.palette,
            });
            if (this.inspectedHost()!.version.length > 0) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              DetailInfoRowItem({
                label: this.strings.hostsVersionLabel,
                value: this.inspectedHost()!.version,
                mono: true,
                textSizeIndex: this.store.textSizeIndex,
                palette: this.palette,
              });
            }
          }
          .groupCard();

          // Remote access management & update pairing info actions
          Column() {
            if (this.inspectedHost()!.connection !== 'offline') {
              Row({ space: 12 }) {
                Stack() {
                  YuyuIcon({ icon: 'sliders', iconSize: 19, tint: this.palette.iconInk });
                }
                .width(24);
                Column({ space: 2 }) {
                  Text(this.strings.hostRemoteAccessRow)
                    .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(this.strings.hostRemoteAccessSub)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .stateStyles({
                pressed: { .backgroundColor(this.palette.hover) },
                normal: { .backgroundColor(Color.Transparent) },
              })
              .onClick(() => {
                const target = this.inspectedHost();
                if (target !== undefined) {
                  this.detailOpen = false;
                  this.remoteAccessHostId = target.id;
                }
              });

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 50 });

              Row({ space: 12 }) {
                Stack() {
                  YuyuIcon({ icon: 'sparkles', iconSize: 19, tint: this.palette.iconInk });
                }
                .width(24);
                Column({ space: 2 }) {
                  Text(this.strings.hostPromptSuggestions)
                    .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink);
                  Text(this.strings.hostPromptSuggestionsSub)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .lineHeight(scaledFont(17, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
                SettingSwitch({
                  on: this.store.hostPromptSuggestionsEnabled(this.inspectedHost()!.id),
                  usable: this.store.isHostConnected(this.inspectedHost()!.id),
                  onColor: this.palette.switchOn,
                  language: this.strings.language,
                  onSet: async (on: boolean): Promise<boolean> => {
                    const target = this.inspectedHost();
                    if (target === undefined) return false;
                    const res = await this.store.setHostPromptSuggestionsResult(target.id, on);
                    if (!res.ok) {
                      this.store.showToast(
                        formatAppActionFailure('prompt_suggestions', res.error, this.strings.language),
                        '',
                        undefined,
                        'alert',
                        4.5,
                      );
                      return false;
                    }
                    return true;
                  },
                });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 });

              if (!this.store.isHostCloudEnabled(this.inspectedHost()!.id)) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 50 });
                Row({ space: 12 }) {
                  Stack() {
                    YuyuIcon({ icon: 'shield', iconSize: 19, tint: this.palette.ink3 });
                  }
                  .width(24);
                  Column({ space: 2 }) {
                    Text(this.strings.hostCloudOffBadge)
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2);
                    Text(this.strings.hostCloudOffNote)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .lineHeight(scaledFont(16.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 11, bottom: 11 });
              }

              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 50 });
            }

            Row({ space: 12 }) {
              Stack() {
                YuyuIcon({ icon: 'link', iconSize: 19, tint: this.palette.iconInk });
              }
              .width(24);
              Text(this.strings.hostUpdatePairing)
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .stateStyles({
              pressed: { .backgroundColor(this.palette.hover) },
              normal: { .backgroundColor(Color.Transparent) },
            })
            .onClick(() => {
              this.detailOpen = false;
              this.store.openPairingSheet();
            });
          }
          .groupCard();

          // D4 one-way pairing disclosure note (never offers reverse-pair shortcut)
          Text(this.strings.hostOneWayNote.replace(/\{host\}/g, this.inspectedHost()!.name))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .textAlign(TextAlign.Center)
            .padding({ left: 12, right: 12 })
            .width('100%');

          // Reconnect action when offline
          if (this.inspectedHost()!.connection === 'offline') {
            Column() {
              Row() {
                Text(this.strings.hostsReconnect)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 13, bottom: 13 })
              .stateStyles({
                pressed: { .backgroundColor(this.palette.hover) },
                normal: { .backgroundColor(Color.Transparent) },
              })
              .onClick(() => {
                const target = this.inspectedHost();
                if (target !== undefined) {
                  void this.store.reconnect(target.id);
                }
                this.detailOpen = false;
              });
            }
            .groupCard();
          }

          // Destructive remove card + quiet centered note (1:1 with iOS HostView)
          Column() {
            Column() {
              Row() {
                Text(this.strings.hostsRemoveFromDevice)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.dangerStrong);
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 13, bottom: 13 })
              .stateStyles({
                pressed: { .backgroundColor(this.palette.hover) },
                normal: { .backgroundColor(Color.Transparent) },
              })
              .onClick(() => {
                const target = this.inspectedHost();
                if (target !== undefined) {
                  this.askRemove(target);
                }
              });
            }
            .groupCard();
            Text(this.strings.hostsRemoveFooter)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .lineHeight(scaledFont(17, this.store.textSizeIndex))
              .fontColor(this.palette.faint)
              .textAlign(TextAlign.Center)
              .padding({ left: 14, right: 14, top: 8 })
              .width('100%');
          }
          .width('100%');
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 28 });
    }
    .width('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private RemoveConfirmDialog() {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          this.confirmRemoveId = '';
        } });

      Column({ space: 10 }) {
        Text(this.strings.hostsRemoveConfirmTitle.replace('%s', this.confirmRemoveName))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');
        Text(this.strings.hostsRemoveConfirmBody)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
        Row({ space: 4 }) {
          Blank();
          Text(this.strings.actionCancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 16, right: 16, top: 10, bottom: 10 })
            .borderRadius(10)
            .onClick(() => {
              this.confirmRemoveId = '';
            });
          Text(this.strings.hostsRemoveAction)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .padding({ left: 16, right: 10, top: 10, bottom: 10 })
            .borderRadius(10)
            .onClick(() => {
              const id = this.confirmRemoveId;
              this.confirmRemoveId = '';
              if (IOS_PARITY_UI) {
                const target = this.removal;
                this.removal = undefined;
                if (target && target.id === id && target.current()) void this.store.removeHost(id, target.samePairing);
              } else if (id.length > 0) {
                void this.store.removeHost(id);
              }
            });
        }
        .width('100%')
        .margin({ top: 6 });
      }
      .width('86%')
      .constraintSize({ maxWidth: 340 })
      .padding({ left: 20, right: 20, top: 20, bottom: 12 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {
        // Swallow taps so they never dismiss the dialog via the scrim.
      });
    }
    .width('100%')
    .height('100%');
  }

  private connectionLabel(host: HostSummary): string {
    const copy = sessionStrings(this.strings.language);
    if (host.signal === 'connecting') {
      return copy.connecting;
    }
    if (host.signal === 'reconnecting') {
      return copy.reconnecting;
    }
    if (host.connection === 'offline') {
      switch (host.connectionReason) {
        case 'removed':
        case 'rejected':
          return copy.removed;
        case 'update_client':
          return copy.updateClient;
        case 'update_host':
          return copy.updateHost;
        case 'other_account':
          return copy.otherAccount;
        case 'company_relay':
          return yuyuInstanceCopy(this.strings.language).ownRelayDenied;
        case 'account_unreachable':
          return accountUnreachableText(this.strings.language);
        default:
          return host.signal === 'unreachable' ? this.strings.connStatusUnreachable : this.strings.connectionOffline;
      }
    }
    if (host.connection === 'direct') {
      if (host.addresses !== undefined && host.addresses.length > 0 && host.addresses[0].length > 0) {
        return this.strings.hostsLanHost.replace('%s', host.addresses[0]);
      }
      return this.strings.connectionDirect;
    }
    if (host.connection === 'relay') {
      return formatRelayName(host, this.regions, this.strings, this.store?.hostRelayCapabilities(host.id));
    }
    return this.strings.connectionOffline;
  }

  build() {
    if (this.remoteAccessHostId.length > 0) {
      RemoteAccessPage({
        store: this.store,
        hostId: this.remoteAccessHostId,
        palette: this.palette,
        isDark: this.isDark,
        strings: this.strings,
        onBack: () => {
          this.remoteAccessHostId = '';
        },
      });
    } else {
    Stack() {
      Column({ space: 0 }) {
        PageTitleBar({
          title: this.strings.hostsTitle,
          backLabel: this.strings.back,
          palette: this.palette,
          isDark: this.isDark,
          textStep: this.store.textSizeIndex,
          menu: {
            value: [{
              content: {
                icon: $r('sys.symbol.plus'),
                label: this.strings.addComputer,
                action: () => this.store.openPairingSheet(),
              },
            }],
          },
          onBack: () => this.onBack(),
        });

        Scroll(this.scroller) {
          Column({ space: 20 }) {
            ForEach(this.store.deviceJoins, (notice: DeviceJoinNotice) => {
              Column({ space: 6 }) {
                Text(pairingText(this.strings.language).joined.replace('%t', new Date(notice.receivedAt).toLocaleTimeString())
                  .replace('%d', () => notice.name).replace('%h', () => notice.hosts.join(this.strings.language === 'zh-CN' ? '、' : ', ')))
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontColor(this.palette.ink);
                Text(pairingText(this.strings.language).manage)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
              .alignItems(HorizontalAlign.Start)
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.subtle)
              .borderRadius(16);
            }, (notice: DeviceJoinNotice) => JSON.stringify(notice) + this.strings.language);

            // Top pending pairing approval banner (reopens PairingRequestSheet when tapped)
            if (this.store.frontPairingRequest !== null) {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'shield', iconSize: 18, tint: this.palette.att });
                }
                .width(34)
                .height(34)
                .borderRadius(10)
                .backgroundColor(this.palette.card);

                Column({ space: 2 }) {
                  Text(formatCount(
                    Math.max(1, this.store.pendingPairingCount),
                    this.strings.hostsPendingApprovalTitle,
                    this.strings.hostsPendingApprovalTitleMany,
                  ))
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.palette.ink)
                    .maxLines(1);
                  Text(this.pendingBannerSubtitle(this.store.frontPairingRequest))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                Text(this.strings.hostsPendingReview)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.att)
                  .padding({ left: 11, right: 11, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.card)
                  .borderRadius(999)
                  .border({ width: 0.5, color: this.palette.attRing });
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .backgroundColor(this.palette.attTint)
              .borderRadius(16)
              .border({ width: 0.75, color: this.palette.attRing })
              .onClick(() => {
                this.store.reopenPairingRequestSheet();
              });
            }

            if (this.store.hostsUnread || this.store.unreadableHostIds.length > 0) {
              DamagedPairingsCard({ store: this.store, palette: this.palette, strings: this.strings })
                .id('hosts-damaged');
            }

            // Host storage warning banner, if any
            if (this.store.hostStorageError) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.palette.dangerStrong });
                Text(this.strings.hostStorageFailed)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .lineHeight(scaledFont(19, this.store.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .id('hosts-storage')
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(16)
              .border({ width: 0.5, color: this.palette.dangerBorder });
            }

            // Multi-host Fleet Update banner (iOS PR #46)
            FleetUpdateBanner({
              store: this.store,
              palette: this.palette,
              language: this.strings.language,
              textSizeIndex: this.store.textSizeIndex,
              onOpenSheet: (): void => { this.fleetSheetOpen = true; },
            });

            // Online section (connected, connecting, reconnecting)
            if (this.onlineHosts().length > 0) {
              Column({ space: 0 }) {
                CountedSectionHeader({
                  title: this.strings.hostsOnline,
                  count: this.onlineHosts().length,
                  textSizeIndex: this.store.textSizeIndex,
                  palette: this.palette,
                });
                Column() {
                  ForEach(this.onlineHosts(), (host: HostSummary, index: number) => {
                    if (index > 0) {
                      Divider()
                        .color(this.palette.lineSubtle)
                        .strokeWidth(0.5)
                        .margin({ left: 66 });
                    }
                    ComputerRowItem({
                      store: this.store,
                      host: host,
                      runningCount: computeHostStats(this.store, host.id).running,
                      needsYouCount: computeHostStats(this.store, host.id).needsYou,
                      projectCount: computeHostStats(this.store, host.id).projects,
                      totalSessionCount: computeHostStats(this.store, host.id).totalSessions,
                      connectionText: this.connectionLabel(host),
                      routeBadgeText: this.routeBadgeForHost(host),
                      isDualRelay: isDualRelayHost(this.store.hostRelayCapabilities(host.id)),
                      textSizeIndex: this.store.textSizeIndex,
                      palette: this.palette,
                      strings: this.strings,
                      onInspect: () => {
                        this.openDetail(host);
                      },
                      onRetry: () => {
                        void this.store.reconnect(host.id);
                      },
                      onRequestRemove: () => {
                        this.askRemove(host);
                      },
                    });
                    HostLoadLineRow({
                      store: this.store,
                      hostId: host.id,
                      palette: this.palette,
                      language: this.strings.language,
                    });
                  }, (host: HostSummary) => this.hostKey(host));
                }
                .groupCard();
              }
              .width('100%');
            }

            // Offline & unreachable section
            if (this.offlineHosts().length > 0) {
              Column({ space: 0 }) {
                CountedSectionHeader({
                  title: this.strings.hostsOffline,
                  count: this.offlineHosts().length,
                  textSizeIndex: this.store.textSizeIndex,
                  palette: this.palette,
                });
                Column() {
                  ForEach(this.offlineHosts(), (host: HostSummary, index: number) => {
                    if (index > 0) {
                      Divider()
                        .color(this.palette.lineSubtle)
                        .strokeWidth(0.5)
                        .margin({ left: 66 });
                    }
                    ComputerRowItem({
                      store: this.store,
                      host: host,
                      runningCount: computeHostStats(this.store, host.id).running,
                      needsYouCount: computeHostStats(this.store, host.id).needsYou,
                      projectCount: computeHostStats(this.store, host.id).projects,
                      totalSessionCount: computeHostStats(this.store, host.id).totalSessions,
                      connectionText: this.connectionLabel(host),
                      routeBadgeText: this.routeBadgeForHost(host),
                      isDualRelay: isDualRelayHost(this.store.hostRelayCapabilities(host.id)),
                      textSizeIndex: this.store.textSizeIndex,
                      palette: this.palette,
                      strings: this.strings,
                      onInspect: () => {
                        this.openDetail(host);
                      },
                      onRetry: () => {
                        void this.store.reconnect(host.id);
                      },
                      onRequestRemove: () => {
                        this.askRemove(host);
                      },
                    });
                  }, (host: HostSummary) => this.hostKey(host));
                }
                .groupCard();
              }
              .width('100%');
            }

            // Computers discovered on the signed-in Kettu account (not yet paired)
            AccountComputersSection({
              store: this.store,
              palette: this.palette,
              strings: this.strings,
            });

            // "Add a computer…" action section (1:1 with iOS HostsView)
            Column({ space: 0 }) {
              Column() {
                Row({ space: 12 }) {
                  Stack() {
                    YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.palette.control });
                  }
                  .width(24);
                  Text(this.strings.hostsAddRow)
                    .fontSize(scaledFont(16, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .maxLines(1)
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                .stateStyles({
                  pressed: {
                    .backgroundColor(this.palette.hover)
                  },
                  normal: {
                    .backgroundColor(Color.Transparent)
                  },
                })
                .onClick(() => {
                  this.store.openPairingSheet();
                });
              }
              .groupCard();

              if (this.store.hosts.length === 0) {
                Text(this.strings.hostsDaemonFooter)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .lineHeight(scaledFont(18, this.store.textSizeIndex))
                  .fontColor(this.palette.faint)
                  .padding({ left: 14, right: 14, top: 8 })
                  .width('100%');
              }
            }
            .width('100%');
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 14, bottom: 36 + this.bottomInset });
        }
        .id('hosts-list')
        .layoutWeight(1)
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .height('100%');

      // Dedicated sheet anchor for per-host detail sheet
      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.detailOpen, this.HostDetailSheet, {
          height: SheetSize.LARGE,
          dragBar: true,
          backgroundColor: this.palette.desk,
          onDisappear: () => {
            this.detailOpen = false;
          },
        });

      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.fleetSheetOpen, this.FleetUpdateSheetModal, {
          height: SheetSize.LARGE,
          dragBar: true,
          showClose: false,
          backgroundColor: this.palette.desk,
          onDisappear: (): void => { this.fleetSheetOpen = false; },
        });

      if (this.confirmRemoveId.length > 0) {
        this.RemoveConfirmDialog();
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
    }
  }
}

/**
 * Post-pairing name and notifications setup sheet (`g11-computers`).
 * Exported for direct presentation from Pairing / Integration flows after adding a new computer.
 */
@Component
export struct HostAddedSetupSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  onDismiss: () => void = () => {};

  @State nameDraft: string = '';
  @State nameError: string = '';
  @State notifyPermission: boolean = true;
  @State notifyTurnEnded: boolean = true;
  @State notifyErrors: boolean = true;
  @State saving: boolean = false;
  @State errorText: string = '';

  aboutToAppear(): void {
    this.nameDraft = this.store.hostById(this.hostId)?.name ?? '';
    this.restoreNotifications();
  }

  private restoreNotifications(): void {
    const choices = this.store.hostNotificationsByHost[this.hostId]?.choices;
    this.notifyPermission = choices?.permission ?? true;
    this.notifyTurnEnded = choices?.turnEnded ?? true;
    this.notifyErrors = choices?.errors ?? true;
  }

  private async finish(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    const hostId = this.hostId;
    this.nameError = '';
    this.errorText = '';
    try {
      const clean = normalizedDeviceName(this.nameDraft);
      const current = this.store.hostById(this.hostId)?.name ?? '';
      if (clean !== null && clean !== current) {
        try {
          const tookIt = await this.store.renameHost(this.hostId, clean);
          if (tookIt === 'this_device') showAppToast(hostRenamedText(tookIt, this.strings.language));
        } catch (err) {
          this.nameError = rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed);
        }
      }
      if (this.nameError.length > 0 || this.hostId !== hostId) return;
      let confirmed = false;
      const outcome = await runSheetSubmit(
        async (): Promise<void> => {
          try {
            const saved = await this.store.updateHostNotifications(hostId, {
              permission: this.notifyPermission,
              turnEnded: this.notifyTurnEnded,
              errors: this.notifyErrors,
            }, undefined, 'pairing');
            confirmed = saved !== undefined;
          } catch (err) {
            if (!isUnknownMethodError(err)) throw err as Error;
            confirmed = true;
          }
        },
        'host_notifications',
        this.strings.language,
      );
      if (this.hostId !== hostId) return;
      if (outcome.dismiss && confirmed) {
        this.onDismiss();
      } else {
        this.restoreNotifications();
        this.errorText = outcome.errorMessage || (this.strings.language === 'zh-CN' ?
          '无法确认通知设置已保存，请重试。' : 'Could not confirm notification settings. Try again.');
        this.store.showToast(this.errorText, '', undefined, 'alert', 4.5);
      }
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 14 }) {
      Row({ space: 10 }) {
        HostMarkTile({
          platform: this.store.hostById(this.hostId)?.platform ?? '',
          palette: this.palette,
          tileSize: 38,
          tileRadius: 10,
          iconSize: 19,
        });
        Text(providersThemesStrings(this.strings.language).hostAddedTitle)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%');

      TextInput({
        text: this.nameDraft,
        placeholder: this.strings.raHostNameLabel,
      })
        .placeholderColor(this.palette.faint)
        .height(44)
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.line })
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .enabled(!this.saving)
        .onChange((val: string): void => { if (!this.saving) this.nameDraft = val; });

      if (this.nameError.length > 0) {
        Text(this.nameError)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Column({ space: 6 }) {
        Text(providersThemesStrings(this.strings.language).hostAddedNotifySection)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Column() {
          Row() {
            Text(this.strings.language === 'zh-CN' ? '审批请求' : 'Approval requests')
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Toggle({ type: ToggleType.Switch, isOn: this.notifyPermission })
              .enabled(!this.saving)
              .selectedColor(this.palette.switchOn)
              .onChange((v: boolean): void => { this.notifyPermission = v; });
          }
          .padding({ left: 14, right: 14, top: 8, bottom: 8 }).width('100%');

          Divider().color(this.palette.lineSubtle).margin({ left: 14 });

          Row() {
            Text(this.strings.language === 'zh-CN' ? '回合完成' : 'Turn finished')
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Toggle({ type: ToggleType.Switch, isOn: this.notifyTurnEnded })
              .enabled(!this.saving)
              .selectedColor(this.palette.switchOn)
              .onChange((v: boolean): void => { this.notifyTurnEnded = v; });
          }
          .padding({ left: 14, right: 14, top: 8, bottom: 8 }).width('100%');

          Divider().color(this.palette.lineSubtle).margin({ left: 14 });

          Row() {
            Text(this.strings.language === 'zh-CN' ? '错误与异常' : 'Errors')
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Toggle({ type: ToggleType.Switch, isOn: this.notifyErrors })
              .enabled(!this.saving)
              .selectedColor(this.palette.switchOn)
              .onChange((v: boolean): void => { this.notifyErrors = v; });
          }
          .padding({ left: 14, right: 14, top: 8, bottom: 8 }).width('100%');
        }
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .width('100%');
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%');

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Button(this.saving
        ? providersThemesStrings(this.strings.language).loading
        : providersThemesStrings(this.strings.language).hostAddedDone)
        .width('100%')
        .height(44)
        .borderRadius(14)
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontWeight(600)
        .fontColor(this.palette.onFill)
        .backgroundColor(this.palette.control)
        .enabled(!this.saving)
        .onClick((): void => { void this.finish(); });
    }
    .padding(16)
    .backgroundColor(this.palette.desk)
    .width('100%');
  }
}
