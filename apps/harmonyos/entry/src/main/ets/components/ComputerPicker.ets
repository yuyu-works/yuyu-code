// Computer scope capsule, system sheet (ComputerPickerSheet), and long-press quick menu,
// ported 1:1 from Kettu for iOS ComputerPicker.swift.

import type { HostSignal, HostSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { projectWaitingCount } from '../yuyu/YuyuWaitingText';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { ConnectionMark } from './ConnectionMark';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { BOTTOM_INSET_KEY, HOST_NETWORK_KEY } from '../entryability/EntryAbility';
import {
  AccountViewState,
  initialAccountState,
  OFFICIAL_INSTANCE_ID,
  OpenTeam,
  SavedInstanceRecord,
  TEAM_INSTANCES,
  TeamDeskState,
} from '@yuyu/kit';
import { ACCOUNT_STATE_KEY, accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import {
  emptyInstanceSnapshot,
  INSTANCE_STATE_KEY,
  instanceStore,
  InstanceViewSnapshot,
  managedServerName,
} from '../state/InstanceStore';
import { backToMyComputers, openTeam, TEAM_STATE_KEY } from '../state/TeamState';
import {
  CompanyServerStatusDisplay,
  formatInstanceTemplate,
  resolveCompanyServerStatus,
  yuyuInstanceCopy,
} from '../yuyu/YuyuInstanceText';
import { teamInFront } from '../yuyu/YuyuTeamPageText';
import { TeamPickerRow, teamPickerRows, teamServerLook, teamTitle, yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';
import { Scrim } from './Scrim';
import { minTouchRegion } from '../theme/TouchRegion';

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
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  /** How wide it may be while a team is open, or 0 before that is known. */
  @Prop room: number = 0;
  onOpenSheet: () => void = () => {};
  onAddComputer: () => void = () => {};
  onManageComputers: () => void = () => {};
  onPickHost: (hostId: string | null) => void = () => {};

  private isOnCompanyServer(): boolean {
    return TEAM_INSTANCES && this.instanceState.policy.isPrivateInstance;
  }

  private team(): OpenTeam | null {
    return teamInFront(this.teamState, this.instanceState.activeId);
  }

  private teamName(): string {
    const open = this.team();
    return open === null ? '' : teamTitle(open.team, this.lang);
  }

  private teamServerName(): string {
    const open = this.team();
    return open === null ? '' : teamServerLook(open.server, this.instanceState.instances, this.lang).name;
  }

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
    if (needs > 0) parts.push(projectWaitingCount(this.lang, needs));
    return parts.join(' · ');
  }

  @Builder
  private QuickMenu() {
    Menu() {
      if (this.isOnCompanyServer()) {
        if (this.instanceState.personalAllowed) {
          MenuItem({ content: yuyuInstanceCopy(this.lang).actionBackToMyComputer })
            .onClick((): void => {
              backToMyComputers();
            });
        }
        MenuItem({ content: yuyuInstanceCopy(this.lang).serverSwitcherTitle })
          .onClick((): void => this.onOpenSheet());
      } else {
        MenuItem({
          content: projectStrings(this.lang).all,
          labelInfo: this.store.selectedHostId === null && this.team() === null ? '✓' : '',
        })
          .onClick((): void => this.onPickHost(null));

        ForEach(this.store.hosts, (host: HostSummary) => {
          MenuItem({
            content: host.name,
            labelInfo: this.store.selectedHostId === host.id && this.team() === null ? '✓' : this.menuSubtitle(host),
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
  }

  build() {
    Row({ space: 6 }) {
      if (this.team() !== null) {
        YuyuIcon({
          icon: this.instanceState.certAlert !== null ? 'alert' : 'users',
          iconSize: 13.5,
          tint: this.instanceState.certAlert !== null ? this.palette.danger : this.palette.ink2,
        });
        // The server comes last, so that it is cut off first.
        Text() {
          Span(this.teamName())
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Span(`  ${this.teamServerName()}`)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        // A row without a width of its own shrinks nothing in it, so the space beside the icons is worked out.
        .constraintSize({ maxWidth: this.room > 0 ? Math.max(0, this.room - 58) : 220 });
      } else if (this.isOnCompanyServer()) {
        YuyuIcon({
          icon: this.instanceState.certAlert !== null ? 'alert' : 'shield-check',
          iconSize: 13.5,
          tint: this.instanceState.certAlert !== null ? this.palette.danger : this.palette.ink2,
        });
        Text(this.instanceState.activeInstance.name)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: 148 });
      } else if (this.selectedHost() === undefined) {
        YuyuIcon({ icon: 'layers', iconSize: 14, tint: this.palette.ink2 });
        Text(projectStrings(this.lang).all)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1);
      } else {
        // A theme change draws these again without checking the `if` first, so the computer may be gone.
        HostIcon({
          platform: this.selectedHost()?.platform ?? '',
          iconSize: 13,
          tint: this.palette.ink2,
        });
        Text(this.selectedHost()?.name ?? '')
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
    .padding({ left: 11, right: 10, top: 6, bottom: 6 })
    .constraintSize({ minHeight: 36 })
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
    .responseRegion(minTouchRegion(36))
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onOpenSheet())
    .bindContextMenu(this.QuickMenu, ResponseType.LongPress);
  }
}

/** A team to go to, or a company server that has none and so stands for itself. */
interface PickerPlace {
  server: SavedInstanceRecord;
  team: TeamPickerRow | null;
}

export interface PickerTeamState {
  teams: TeamDeskState | null;
  certId: string;
}

interface PickerTeamTarget {
  accountId: string;
  origin: string;
  verify: boolean;
}

/** Recheck the owner, server and certificate before switching. Leave the page intact on refusal. */
export function selectPickerTeam(serverId: string, teamId: string, read: () => PickerTeamState | null,
  verify: (origin: string) => void, store: AppStore, language: string): boolean {
  if (!serverId || !teamId || securityLock.isLocked) return false;
  const generation = accountSession.sessionGeneration;
  const locks = securityLock.lockCount;
  const active = instanceStore.activeInstance().id;
  const current = (): boolean => !securityLock.isLocked && locks === securityLock.lockCount &&
    generation === accountSession.sessionGeneration && active === instanceStore.activeInstance().id;
  const refuse = (managed: boolean): boolean => {
    const copy = yuyuInstanceCopy(language);
    store.showToast(managed ? copy.errorManagedLock : copy.errorTeamUnavailable, '', undefined, 'alert');
    return false;
  };
  const resolve = (state: PickerTeamState): PickerTeamTarget | null => {
    const server = instanceStore.listInstances().find(record => record.id === serverId);
    const group = state.teams?.servers.find(row => row.serverId === serverId);
    if (!server || !group || !group.teams.some(team => team.teamId === teamId)) return null;
    return { accountId: group.accountId, origin: server.origin, verify: state.certId === serverId };
  };
  const initial = read();
  if (!initial || (!TEAM_INSTANCES && !initial.teams?.hosted) || !current()) return false;
  const target = resolve(initial);
  const allowed = instanceStore.canSelectInstance(serverId);
  if (!current()) return false;
  if (!allowed) return refuse(instanceStore.listInstances().some(record => record.id === serverId));
  if (!target) return refuse(false);
  const latest = read();
  if (!latest || (!TEAM_INSTANCES && !latest.teams?.hosted)) return false;
  const checked = resolve(latest);
  if (!current()) return false;
  if (!checked || checked.accountId !== target.accountId || checked.origin !== target.origin) return refuse(false);
  if (target.verify || checked.verify) {
    verify(checked.origin);
    return false;
  }
  const result = openTeam(serverId, teamId);
  if (result !== 'opened') return refuse(result === 'managed_locked');
  return true;
}

/** Full modal computer picker sheet opened by tapping ComputerScopeCapsule. */
@Component
export struct ComputerPickerSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_NETWORK_KEY) hostNetwork: string = '';
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onDismiss: () => void = () => {};
  onPickHost: (hostId: string | null) => void = () => {};
  /** Called only after the team opens. */
  onPickTeam: () => void = () => {};
  onTeamInvite: () => void = () => {};
  onOpenHost: (hostId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onManageComputers: () => void = () => {};
  onOpenServerSwitcher: () => void = () => {};
  onOpenAddCompanyServer: () => void = () => {};
  onOpenVerifyCert: (origin: string) => void = () => {};

  private isOnCompanyServer(): boolean {
    return TEAM_INSTANCES && this.instanceState.policy.isPrivateInstance;
  }

  private companyInstances(): SavedInstanceRecord[] {
    const out: SavedInstanceRecord[] = [];
    for (let i = 0; i < this.instanceState.instances.length; i++) {
      if (this.instanceState.instances[i].id !== OFFICIAL_INSTANCE_ID) {
        out.push(this.instanceState.instances[i]);
      }
    }
    return out;
  }

  private hasOtherCertificate(record: SavedInstanceRecord): boolean {
    const alert = this.instanceState.certAlert;
    return alert !== null && alert.recordId === record.id;
  }

  /** The teams of every server, the official one first. */
  private places(): PickerPlace[] {
    const servers = this.instanceState.instances.filter(record => instanceStore.canSelectInstance(record.id));
    const places: PickerPlace[] = [];
    for (const server of servers) {
      const teams = teamPickerRows(this.teamState, server.id, servers, this.hasOtherCertificate(server), this.lang);
      for (const team of teams) {
        places.push({ server, team });
      }
      if (teams.length === 0 && server.id !== OFFICIAL_INSTANCE_ID) {
        places.push({ server, team: null });
      }
    }
    return places;
  }

  private isInTeam(): boolean {
    return teamInFront(this.teamState, this.instanceState.activeId) !== null;
  }

  private isPicked(hostId: string | null): boolean {
    return this.store.selectedHostId === hostId && !this.isInTeam();
  }

  /** The ground of an icon in a row. */
  private tile(): string {
    return (TEAM_INSTANCES || this.teamState?.hosted) ? this.palette.card : this.palette.subtle;
  }

  private statusForCompany(record: SavedInstanceRecord): CompanyServerStatusDisplay {
    const policy = instanceStore.policyForInstance(record);
    return resolveCompanyServerStatus({
      hasCertAlert: this.hasOtherCertificate(record),
      clientUpgradeRequired: policy.clientUpgradeRequired,
      policyBlocked: policy.policyBlocked,
      deviceOffline: this.hostNetwork.length === 0,
      serverReachability: record.id === this.instanceState.activeId ? this.instanceState.serverReachability : 'unknown',
      isActive: record.id === this.instanceState.activeId,
      accountStatus: this.account.status,
      accountError: this.account.error,
      accessTrouble: this.account.accessTrouble,
      lastConnectedAtMs: record.lastCheckedAtMs,
      nowMs: Date.now(),
      teamsAnswer: this.teamState?.answer,
    }, this.lang);
  }

  private managedText(template: string): string {
    return formatInstanceTemplate(template, 'server', managedServerName(this.instanceState));
  }

  private switchBackToPersonalHost(hostId: string | null): void {
    if (!this.instanceState.personalAllowed) {
      return;
    }
    this.store.pendingOfficialHostId = hostId;
    if (backToMyComputers()) {
      this.onPickHost(hostId);
    }
    this.onDismiss();
  }

  private selectCompanyServer(record: SavedInstanceRecord): void {
    if (this.hasOtherCertificate(record)) {
      this.onDismiss();
      this.onOpenVerifyCert(record.origin);
      return;
    }
    if (record.id !== this.instanceState.activeId) {
      instanceStore.switchInstance(record.id);
    }
    this.onDismiss();
  }

  private selectTeam(server: SavedInstanceRecord, team: TeamPickerRow): void {
    const read = (): PickerTeamState | null => {
      if (this.instanceState.leavingId || instanceStore.activeInstance().id !== this.instanceState.activeId) return null;
      return { teams: this.teamState, certId: this.instanceState.certAlert?.recordId ?? '' };
    };
    const opened = selectPickerTeam(server.id, team.teamId, read, (origin: string): void => {
      this.onDismiss();
      this.onOpenVerifyCert(origin);
    }, this.store, this.lang);
    if (opened) {
      this.onPickTeam();
      this.onDismiss();
    }
  }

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
        .backgroundColor(this.tile());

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
              Text(projectWaitingCount(this.lang, this.needsCountFor(host.id)))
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

        if (this.isPicked(host.id)) {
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
        YuyuIcon({ icon: 'settings', iconSize: 16, tint: this.palette.ink3 })
          .accessibilityLevel('no-hide-descendants');
      }
      .width(36)
      .height(36)
      .borderRadius(18)
      .backgroundColor(this.palette.card)
      .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.lang === 'zh-CN' ? '设置' : 'Settings')
      .onClick((): void => {
        this.onDismiss();
        this.onOpenHost(host.id);
      });
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.isPicked(host.id) ? this.palette.selected : this.palette.subtle)
    .opacity(this.store.isHostConnected(host.id) || this.isPicked(host.id) ? 1 : 0.65);
  }

  @Builder
  private PersonalSwitchBackRow(host: HostSummary) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        HostIcon({
          platform: host.platform,
          iconSize: 18,
          tint: this.palette.ink2,
        });
      }
      .width(38)
      .height(38)
      .borderRadius(11)
      .backgroundColor(this.tile());

      Column({ space: 2 }) {
        Text(host.name)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(
          this.instanceState.personalAllowed
            ? yuyuInstanceCopy(this.lang).serverSwitchBackSubtitle
            : this.managedText(yuyuInstanceCopy(this.lang).serverManagedOnlyHint),
        )
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (this.instanceState.personalAllowed) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 14, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.palette.subtle)
    .opacity(this.instanceState.personalAllowed ? 1 : 0.5)
    .accessibilityGroup(true)
    .onClick((): void => {
      this.switchBackToPersonalHost(host.id);
    });
  }

  @Builder
  private CompanyServerPickerRow(record: SavedInstanceRecord) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({
          icon: this.statusForCompany(record).icon,
          iconSize: 18,
          tint: this.statusForCompany(record).isAlert ? this.palette.danger : this.palette.control,
        });
      }
      .width(38)
      .height(38)
      .borderRadius(11)
      .backgroundColor(this.statusForCompany(record).isAlert ? this.palette.dangerTint : this.palette.controlTint);

      Column({ space: 2 }) {
        Text(record.name)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.statusForCompany(record).text)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.statusForCompany(record).isAlert ? this.palette.danger : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (record.id === this.instanceState.activeId) {
        YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 14, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(record.id === this.instanceState.activeId ? this.palette.selected : this.palette.subtle)
    .accessibilityGroup(true)
    .onClick((): void => {
      this.selectCompanyServer(record);
    });
  }

  @Builder
  private TeamPlaceRow(server: SavedInstanceRecord, team: TeamPickerRow) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'users', iconSize: 18, tint: this.palette.iconInk });
      }
      .width(38)
      .height(38)
      .borderRadius(11)
      .backgroundColor(this.tile());

      Column({ space: 2 }) {
        Row({ space: 7 }) {
          Text(team.name)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);
          if (team.dot !== 'none') {
            Circle().width(7).height(7).fill(team.dot === 'danger' ? this.palette.danger : this.palette.attDot);
          }
        }
        .alignItems(VerticalAlign.Center);
        Text(team.detail)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (team.isOpen) {
        YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 14, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(team.isOpen ? this.palette.selected : this.palette.subtle)
    .accessibilityGroup(true)
    .onClick((): void => {
      this.selectTeam(server, team);
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 0 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10, bottom: 10 });

        Row({ space: 8 }) {
          Text((TEAM_INSTANCES || this.teamState?.hosted) ? yuyuTeamCopy(this.lang).pickerTitle : projectStrings(this.lang).computersTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (!this.isOnCompanyServer()) {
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
          }
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.lang === 'zh-CN' ? '关闭' : 'Close')
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 20, right: 16, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        List({ space: 6 }) {
          // 1. Personal computers FIRST (people without company servers see their computers immediately).
          if ((TEAM_INSTANCES || this.teamState?.hosted) && (!this.isOnCompanyServer() || this.store.personalHosts.length > 0 ||
            this.instanceState.personalAllowed)) {
            ListItem() {
              Text(yuyuTeamCopy(this.lang).computers)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, right: 4, bottom: 2 });
            }
          }
          if (!this.isOnCompanyServer()) {
            // Fixed "All" row (never reordered)
            ListItem() {
              Row({ space: 12 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'layers', iconSize: 18, tint: this.palette.ink2 });
                }
                .width(38)
                .height(38)
                .borderRadius(11)
                .backgroundColor(this.tile());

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
                      Text(projectWaitingCount(this.lang, this.needsCountFor(null)))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.att);
                    }
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (this.isPicked(null)) {
                  YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                }
              }
              .width('100%')
              .padding({ left: 12, right: 14, top: 10, bottom: 10 })
              .borderRadius(14)
              .backgroundColor(this.isPicked(null) ? this.palette.selected : this.palette.subtle)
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
          } else {
            // While on a company server, keep the user's own computers listed so one tap switches back.
            if (this.store.personalHosts.length > 0) {
              ForEach(this.store.personalHosts, (host: HostSummary) => {
                ListItem() {
                  this.PersonalSwitchBackRow(host);
                }
              }, (host: HostSummary): string => `personal:${host.id}:${host.name}`);
            } else if (this.instanceState.personalAllowed) {
              ListItem() {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'layers', iconSize: 18, tint: this.palette.ink2 });
                  }
                  .width(38)
                  .height(38)
                  .borderRadius(11)
                  .backgroundColor(this.tile());

                  Column({ space: 2 }) {
                    Text(yuyuInstanceCopy(this.lang).actionBackToMyComputer)
                      .fontSize(scaledFont(15, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    Text(yuyuInstanceCopy(this.lang).serverOfficialSubtitle)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
                }
                .width('100%')
                .padding({ left: 12, right: 14, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .accessibilityGroup(true)
                .onClick((): void => {
                  this.switchBackToPersonalHost(null);
                });
              }
            }
          }

          // 2. "Teams" group below computers (hidden behind TEAM_INSTANCES default-off feature flag)
          if (TEAM_INSTANCES || this.teamState?.hosted) {
            ListItem() {
              Row({ space: 8 }) {
                Text(yuyuInstanceCopy(this.lang).teamsGroupTitle)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
                if (TEAM_INSTANCES && this.companyInstances().length > 0) {
                  Text(yuyuInstanceCopy(this.lang).serverSwitcherTitle)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .onClick((): void => {
                      this.onDismiss();
                      this.onOpenServerSwitcher();
                    });
                }
              }
              .width('100%')
              .padding({ left: 4, right: 4, top: 10, bottom: 2 });
            }

            ListItem() {
              Text(this.lang === 'zh-CN' ? '查看团队邀请' : 'View a team invite')
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontColor(this.palette.control)
                .width('100%')
                .padding(12)
                .onClick((): void => {
                  this.onDismiss();
                  this.onTeamInvite();
                });
            }

            ForEach(this.places(), (place: PickerPlace) => {
              ListItem() {
                if (place.team !== null) {
                  this.TeamPlaceRow(place.server, place.team);
                } else {
                  this.CompanyServerPickerRow(place.server);
                }
              }
            }, (place: PickerPlace): string => place.team !== null ? JSON.stringify(place.team) :
              `team:${place.server.id}:${place.server.name}:${this.instanceState.activeId}:${this.instanceState.rev}:${this.account.status}:${this.account.error}:${this.account.accessTrouble ?? ''}`);

            if (TEAM_INSTANCES) {
              ListItem() {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'plus', iconSize: 17, tint: this.palette.control });
                  }
                  .width(38)
                  .height(38);

                  Column({ space: 2 }) {
                    Text(yuyuInstanceCopy(this.lang).serverAddCompanyAction)
                      .fontSize(scaledFont(15, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control);
                    if (this.instanceState.managedLocked) {
                      Text(this.managedText(yuyuInstanceCopy(this.lang).serverManagedAddHint))
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 12, right: 14, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .opacity(this.instanceState.managedLocked ? 0.5 : 1)
                .accessibilityGroup(true)
                .onClick((): void => {
                  if (this.instanceState.managedLocked) {
                    return;
                  }
                  this.onDismiss();
                  this.onOpenAddCompanyServer();
                });
              }
            }
          }

          // Fixed footer explanatory text (shown on Official computers list)
          if (!this.isOnCompanyServer()) {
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
        }
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring)
        .padding({ left: 16, right: 16, bottom: 12 })
        .constraintSize({ maxHeight: (TEAM_INSTANCES || this.teamState?.hosted) ? 460 : 360 })
        .width('100%');

        // Footer actions: Add a computer + Manage computers. Both are about the user's own service.
        if (this.isOnCompanyServer()) {
          Column() {
            if (!this.instanceState.personalAllowed) {
              Text(yuyuInstanceCopy(this.lang).serverManagedAddComputerHint)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center)
                .width('100%');
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 16 + this.bottomInset });
        } else {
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
