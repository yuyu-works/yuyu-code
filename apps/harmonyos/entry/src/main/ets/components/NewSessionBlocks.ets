// New Session v21 Block Layout components & modal sheets, ported 1:1 from mobile hi-fi (g2-new)
// and Kettu for iOS PR #222 (NewSessionBlocks.swift, NewSessionPickers.swift, NewSessionHero.swift):
// - NewSessionCompactHero (30vp fox + serif greeting)
// - NewSessionPickUpBlock (horizontal cards for latest 3 user sessions)
// - NewSessionLatestArtifactsBlock (horizontal cards for latest artifacts + View all)
// - NewSessionComputerBlock (capsules hidden when <= 1 computer, 5+ caps to 3 + All N)
// - NewSessionComputerSheet (searchable, CPU/Mem, unified connection wording, "Update Kettu on this computer to connect")
// - NewSessionProjectBlock (2-line card: Project + Working directory + inline switch note)
// - NewSessionProjectSheet (search, No project, Recent 4 + N more, Open folder..., Import sessions...)
// - NewSessionWorktreeBlockSheet (Local | New worktree, branches, validation, Worktree settings... entry)
// - NewSessionAgentBlock (1 full-width / 2-column grid of up to 4 + All N + switch note)
// - NewSessionAgentSheet (Usable w/ Default & Sign in, Update available, Turned off, Not installed w/ Install, Manage agents...)

import {
  boundProvidersFor,
  isOfficialDisabledFor,
  isValidBranchName,
  matchesHarnessSearch,
  shortGitOid,
  shouldBlockNewSessionSignIn,
  waitingOnBackgroundText,
} from '@yuyu/kit';
import type {
  AgentProvidersConfig,
  ArtifactSummary,
  BoundModelProvider,
  BranchInfo,
  BranchList,
  HostModelProvider,
  HostSummary,
  RemoteBranchInfo,
  RichAgentStatus,
  SessionSummary,
  YuyuRole,
} from '@yuyu/kit';
import { roleText } from '../yuyu/YuyuRoleText';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent, LiveAgentStatus, LiveProject } from '../state/LiveSessions';
import { yuyuAgentText } from '../yuyu/YuyuAgentText';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, SERIF_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { workflowCopy } from '../theme/WorkflowStrings';
import { AgentBubble, agentMarkMedia } from './AgentMark';
import { ComputerDot, hostNeedsKettuUpdate, pickerConnectionText } from './ComputerPicker';
import { YuyuSegmented } from './ComposerParts';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { ProjectIconMark, ProjectTile } from './ProjectIconMark';
import { TurnDots } from './TurnDots';
import type { WorktreeDraftChoice, WorktreeMode } from './WorktreeSheet';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';
import type { PickerPosition } from '../yuyu/parity/YuyuNewSessionPosition';

function shortPathLabel(rawPath: string): string {
  const clean = rawPath.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter((p: string): boolean => p.length > 0);
  if (parts.length <= 2) return clean;
  return `…/${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
}

function relativeTimeCompact(epochMs: number, lang: AppLanguage): string {
  if (epochMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return lang === 'zh-CN' ? '刚刚' : 'now';
  if (diffSec < 3600) return lang === 'zh-CN' ? `${Math.floor(diffSec / 60)}分钟前` : `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return lang === 'zh-CN' ? `${Math.floor(diffSec / 3600)}小时前` : `${Math.floor(diffSec / 3600)}h`;
  return lang === 'zh-CN' ? `${Math.floor(diffSec / 86400)}天前` : `${Math.floor(diffSec / 86400)}d`;
}

export interface AgentDisplayRow {
  id: string;
  name: string;
  subtitle: string;
  isDefault: boolean;
  needsSignIn: boolean;
  noModelSources?: boolean;
  updateAvailable: boolean;
  latestVersion: string;
  enabled: boolean;
  installed: boolean;
  busy: boolean;
  canInstall: boolean;
}

export function buildAgentDisplayRows(
  liveAgents: LiveAgent[],
  richAgents: RichAgentStatus[],
  allStatuses: LiveAgentStatus[],
  defaultAgentId: string,
  lang: AppLanguage,
  hostProviders: HostModelProvider[] = [],
  agentProvidersByAgent: Record<string, AgentProvidersConfig> = {},
): AgentDisplayRow[] {
  const hs = homeNewSessionStrings(lang);
  const byId = new Map<string, AgentDisplayRow>();
  const excluded = new Set<string>();

  for (let i = 0; i < liveAgents.length; i++) {
    const a = liveAgents[i];
    byId.set(a.id, {
      id: a.id,
      name: a.name,
      subtitle: a.accountEmail ?? '',
      isDefault: a.id === defaultAgentId,
      needsSignIn: false,
      updateAvailable: false,
      latestVersion: '',
      enabled: true,
      installed: true,
      busy: false,
      canInstall: false,
    });
  }

  for (let i = 0; i < richAgents.length; i++) {
    const r = richAgents[i];
    if (r.hidden === true || (r.registered === false && r.installed)) {
      byId.delete(r.id);
      excluded.add(r.id);
      continue;
    }
    const existing = byId.get(r.id);
    const parts: string[] = [];
    if (r.account?.plan !== undefined && r.account.plan.length > 0) parts.push(r.account.plan);
    if (r.account?.email !== undefined && r.account.email.length > 0) parts.push(r.account.email);
    else if (r.apiKey?.set === true) parts.push(hs.apiKeyLabel);
    else if (r.cli?.version !== undefined && r.cli.version.length > 0) parts.push(r.cli.version);
    // One that is too old to start is updated first.
    const needsSignIn = !r.outdated && (r.signIn === 'required' ||
      (r.account !== undefined && !r.account.signedIn && r.apiKey?.set !== true));
    const busy = r.task !== undefined && (r.task.status === 'running' || r.task.status === 'pending');
    const installed = r.registered !== false && (r.available || r.outdated || existing !== undefined);
    byId.set(r.id, {
      id: r.id,
      name: r.name || existing?.name || r.id,
      subtitle: parts.length > 0 ? parts.join(' · ') : (existing?.subtitle ?? ''),
      isDefault: r.id === defaultAgentId,
      needsSignIn,
      // The mark takes the place of the account, so only an agent that cannot start without the update has it.
      updateAvailable: r.outdated,
      latestVersion: r.cli?.latest ?? '',
      enabled: r.enabled,
      installed,
      busy,
      canInstall: r.manualSetup === undefined && (r.installMethods.length > 0 || !r.custom),
    });
  }

  for (let i = 0; i < allStatuses.length; i++) {
    const st = allStatuses[i];
    if (byId.has(st.id) || excluded.has(st.id)) continue;
    if (st.hidden === true) continue;
    const missing = st.state === 'not-installed' || st.state === 'node-missing' || st.state === 'node-outdated';
    const canStart = !st.uninstalled && !missing && (st.packageInstalled !== false || st.cliInstalled);
    if (st.registered === false && canStart) continue;
    const installed = st.registered !== false && canStart;
    const enabled = st.disabled !== true && st.state !== 'disabled';
    byId.set(st.id, {
      id: st.id,
      name: st.name || st.id,
      subtitle: st.accountEmail ?? '',
      isDefault: st.id === defaultAgentId,
      needsSignIn: st.state === 'auth_required',
      updateAvailable: false,
      latestVersion: '',
      enabled,
      installed,
      busy: st.taskState === 'running',
      canInstall: st.hasInstallMethods,
    });
  }

  const rows = Array.from(byId.values());
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const cfg = agentProvidersByAgent[row.id];
    const officialDisabled = isOfficialDisabledFor(row.id, cfg);
    const bound: BoundModelProvider[] = boundProvidersFor(row.id, cfg, hostProviders);
    const hasUsable = bound.length > 0;
    row.needsSignIn = shouldBlockNewSessionSignIn(row.needsSignIn, officialDisabled, hasUsable);
    if (officialDisabled) {
      if (hasUsable) {
        row.subtitle = bound.map((b: BoundModelProvider): string => b.provider.name).join(' · ');
        row.noModelSources = false;
      } else {
        row.subtitle = hs.noModelSourcesBadge;
        row.noModelSources = true;
      }
    }
  }
  return rows;
}

// MARK: - Block 0: Compact Inline Hero

@Component
export struct NewSessionCompactHero {
  @Prop greeting: string = '';
  @Prop palette: ThemePalette;

  build() {
    Row({ space: 10 }) {
      Image($r('app.media.onboarding_fox'))
        .width(30)
        .height(30)
        .objectFit(ImageFit.Contain);
      Text(this.greeting)
        .fontSize(22)
        .fontFamily(SERIF_FONT_FAMILY)
        .fontWeight(FontWeight.Regular)
        .fontColor(this.palette.ink)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: 4, right: 4, top: 4, bottom: 2 });
  }
}

// MARK: - Block 1: Pick up where you left off

@Component
export struct NewSessionPickUpBlock {
  @Prop sessions: SessionSummary[] = [];
  @Prop multiHost: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  onPickSession: (sessionId: string) => void = () => {};

  private statusLabel(s: SessionSummary): string {
    const hs = homeNewSessionStrings(this.lang);
    if (s.phase === 'needs_you' || s.pendingRequestCount > 0) return hs.statusWaiting;
    if (s.phase === 'running') return hs.statusWorking;
    if (s.phase === 'background') return waitingOnBackgroundText(this.lang);
    if (s.status === 'auth_required') return hs.statusSignIn;
    if (s.phase === 'error' || s.status === 'failed') return hs.statusError;
    return relativeTimeCompact(s.updatedAt, this.lang);
  }

  private statusColor(s: SessionSummary): string {
    if (s.phase === 'needs_you' || s.pendingRequestCount > 0) return this.palette.att;
    if (s.phase === 'running') return this.palette.fox;
    if (s.phase === 'error' || s.status === 'failed') return this.palette.dangerStrong;
    return this.palette.ink3;
  }

  private metaLine(s: SessionSummary): string {
    const proj = (s.scratch === true || s.projectName.length === 0)
      ? projectStrings(this.lang).noProject : s.projectName;
    return this.multiHost && s.hostName.length > 0 ? `${proj} · ${s.hostName}` : proj;
  }

  build() {
    if (this.sessions.length > 0) {
      Column({ space: 8 }) {
        Text(homeNewSessionStrings(this.lang).pickUpHeading)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.sessions, (s: SessionSummary) => {
              Column({ space: 6 }) {
                Row({ space: 7 }) {
                  AgentBubble({
                    agentId: s.agentId,
                    agentName: s.agentName,
                    isDark: this.isDark,
                    bubbleColor: this.palette.subtle,
                    ink: this.palette.ink,
                    bubbleSize: 20,
                  });
                  Text(s.title)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                Row({ space: 6 }) {
                  Text(this.metaLine(s))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);

                  if (s.phase === 'running') {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.fox,
                      dotGridSize: 9,
                      reduceMotion: this.reduceMotion,
                    });
                  } else {
                    Text(this.statusLabel(s))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontWeight(s.phase === 'needs_you' ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.statusColor(s))
                      .maxLines(1);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
              }
              .width(214)
              .padding({ left: 11, right: 11, top: 10, bottom: 10 })
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.lineSubtle })
              .onClick((): void => this.onPickSession(s.id));
            }, (s: SessionSummary): string => `${s.id}:${s.updatedAt}:${s.phase}`);
          }
          .padding({ left: 2, right: 2 });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }
}

// MARK: - Block 1B: Latest Artifacts Row (`g2-new/_nx-arts.html`)

@Component
export struct NewSessionLatestArtifactsBlock {
  @Prop artifacts: ArtifactSummary[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop showViewAll: boolean = false;
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onViewAll: () => void = () => {};

  build() {
    if (this.artifacts.length > 0) {
      Column({ space: 8 }) {
        Row() {
          Text(homeNewSessionStrings(this.lang).latestArtifactsHeading)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .layoutWeight(1);

          if (this.showViewAll) {
            Row({ space: 2 }) {
              Text(homeNewSessionStrings(this.lang).viewAllAction)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
              YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.control });
            }
            .onClick((): void => this.onViewAll());
          }
        }
        .width('100%')
        .padding({ left: 4, right: 4 });

        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.artifacts, (art: ArtifactSummary) => {
              Column({ space: 5 }) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'artifacts', iconSize: 14, tint: this.palette.iconInk });
                  Text(art.title)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  Text(homeNewSessionStrings(this.lang).artifactVersion.replace('{v}', String(art.version)))
                    .fontSize(scaledFont(10.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                    .borderRadius(6)
                    .backgroundColor(this.palette.subtle);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                Row({ space: 6 }) {
                  Text(art.scratch !== true && art.project.length > 0 ? art.project : art.hostName)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  Text(relativeTimeCompact(art.updatedAt, this.lang))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.faint);
                }
                .width('100%');
              }
              .width(188)
              .padding({ left: 11, right: 11, top: 9, bottom: 9 })
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.lineSubtle })
              .onClick((): void => this.onOpenArtifact(art));
            }, (art: ArtifactSummary): string => `${art.hostId}:${art.id}:${art.version}:${art.updatedAt}`);
          }
          .padding({ left: 2, right: 2 });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }
}

// MARK: - Block 2: Computer Row & Computer All Sheet

@Component
export struct NewSessionComputerBlock {
  @Prop hosts: HostSummary[] = [];
  @Prop selectedHostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onSelectHost: (hostId: string) => void = () => {};
  onOpenAllSheet: () => void = () => {};

  private visibleCapsules(): HostSummary[] {
    if (this.hosts.length <= 4) return this.hosts;
    const online = this.hosts.filter((h: HostSummary): boolean => h.connection !== 'offline');
    const picked: HostSummary[] = [];
    const sel = this.hosts.find((h: HostSummary): boolean => h.id === this.selectedHostId);
    if (sel !== undefined) picked.push(sel);
    for (let i = 0; i < online.length && picked.length < 3; i++) {
      if (!picked.some((p: HostSummary): boolean => p.id === online[i].id)) picked.push(online[i]);
    }
    for (let i = 0; i < this.hosts.length && picked.length < 3; i++) {
      if (!picked.some((p: HostSummary): boolean => p.id === this.hosts[i].id)) picked.push(this.hosts[i]);
    }
    return picked;
  }

  build() {
    // Hidden completely when 1 or 0 computers paired
    if (this.hosts.length > 1) {
      Column({ space: 8 }) {
        Text(homeNewSessionStrings(this.lang).computerHeading)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.visibleCapsules(), (host: HostSummary) => {
              Row({ space: 7 }) {
                HostIcon({
                  platform: host.platform,
                  iconSize: 13.5,
                  tint: host.id === this.selectedHostId ? this.palette.control : this.palette.ink2,
                });
                Text(host.name)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(host.id === this.selectedHostId ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(host.id === this.selectedHostId ? this.palette.ink : this.palette.ink2)
                  .maxLines(1)
                  .constraintSize({ maxWidth: 120 })
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                ComputerDot({ host, palette: this.palette, dotSize: 6.5 });
              }
              .height(36)
              .padding({ left: 12, right: 12 })
              .borderRadius(999)
              .backgroundColor(host.id === this.selectedHostId ? this.palette.controlTint : this.palette.card)
              .border({
                width: host.id === this.selectedHostId ? 1.2 : 0.5,
                color: host.id === this.selectedHostId ? this.palette.control : this.palette.lineSubtle,
              })
              .opacity(host.connection !== 'offline' || host.id === this.selectedHostId ? 1 : 0.6)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                if (host.connection === 'offline') {
                  this.onOpenAllSheet();
                } else {
                  this.onSelectHost(host.id);
                }
              });
            }, (host: HostSummary): string => `${host.id}:${host.connection}:${host.signal ?? ''}:${host.id === this.selectedHostId ? 1 : 0}`);

            if (this.hosts.length > 4) {
              Row({ space: 4 }) {
                Text(homeNewSessionStrings(this.lang).allCountAction.replace('{n}', String(this.hosts.length)))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.ink3 });
              }
              .height(36)
              .padding({ left: 12, right: 10 })
              .borderRadius(999)
              .backgroundColor(this.palette.subtle)
              .border({ width: 0.5, color: this.palette.lineSubtle })
              .alignItems(VerticalAlign.Center)
              .onClick((): void => this.onOpenAllSheet());
            }
          }
          .padding({ left: 2, right: 2 });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }
}

@Component
export struct NewSessionComputerSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hosts: HostSummary[] = [];
  @Prop selectedHostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onDismiss: () => void = () => {};
  onSelectHost: (hostId: string) => void = () => {};

  @State private query: string = '';

  pickerPosition?: PickerPosition;
  private list?: Scroller;

  aboutToAppear(): void {
    if (!this.pickerPosition) return;
    this.list = new Scroller();
    this.query = this.pickerPosition.query;
  }

  aboutToDisappear(): void {
    if (!this.pickerPosition) return;
    this.pickerPosition.query = this.query;
    this.pickerPosition.offset = Math.max(0, this.list?.currentOffset()?.yOffset ?? 0);
  }

  private filteredHosts(): HostSummary[] {
    const q = this.query.trim().toLowerCase();
    const list = q.length === 0
      ? this.hosts.slice()
      : this.hosts.filter((h: HostSummary): boolean => h.name.toLowerCase().includes(q));
    list.sort((a: HostSummary, b: HostSummary): number => {
      const ao = a.connection !== 'offline' ? 0 : 1;
      const bo = b.connection !== 'offline' ? 0 : 1;
      return ao - bo;
    });
    return list;
  }

  private subtitleFor(host: HostSummary): string {
    const hs = homeNewSessionStrings(this.lang);
    if (hostNeedsKettuUpdate(host)) {
      return hs.updateKettuOnComputer;
    }
    const reach = pickerConnectionText(host, this.store.hostOfflineSince[host.id], this.lang, Date.now());
    if (host.connection !== 'offline' && host.cpuPercent !== undefined && host.memoryPercent !== undefined) {
      const load = hs.cpuMemFormat
        .replace('{cpu}', String(Math.round(host.cpuPercent)))
        .replace('{mem}', String(Math.round(host.memoryPercent)));
      return `${reach} · ${load}`;
    }
    return reach;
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

        Row() {
          Text(projectStrings(this.lang).computersTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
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
        .padding({ left: 20, right: 16, bottom: 10 });

        if (this.hosts.length > 5 || (this.pickerPosition !== undefined && this.query.length > 0)) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
            TextInput({
              text: this.query,
              placeholder: homeNewSessionStrings(this.lang).searchComputersPlaceholder,
            })
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(Color.Transparent)
              .layoutWeight(1)
              .height(36)
              .padding(0)
              .onChange((v: string): void => { this.query = v; });
          }
          .height(38)
          .padding({ left: 12, right: 10 })
          .margin({ left: 16, right: 16, bottom: 10 })
          .borderRadius(12)
          .backgroundColor(this.palette.subtle);
        }

        Scroll(this.list) {
          Column({ space: 6 }) {
            if (this.filteredHosts().length === 0) {
              Text(homeNewSessionStrings(this.lang).noMatchingComputers)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 24, bottom: 24 });
            } else {
              ForEach(this.filteredHosts(), (host: HostSummary) => {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    HostIcon({
                      platform: host.platform,
                      iconSize: 18,
                      tint: host.connection !== 'offline' ? this.palette.ink : this.palette.ink3,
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
                    Text(this.subtitleFor(host))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(hostNeedsKettuUpdate(host) ? this.palette.limitWarn : this.palette.ink3)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  if (host.id === this.selectedHostId) {
                    YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 14, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(host.id === this.selectedHostId ? this.palette.selected : this.palette.subtle)
                .opacity(host.connection !== 'offline' ? 1 : 0.58)
                .onClick((): void => {
                  if (host.connection === 'offline') return;
                  this.onSelectHost(host.id);
                  this.onDismiss();
                });
              }, (host: HostSummary): string => `${host.id}:${host.connection}:${host.signal ?? ''}:${host.connectionReason ?? ''}:${host.cpuPercent ?? -1}`);
            }

            Text(homeNewSessionStrings(this.lang).computerSwitchFooter)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .padding({ left: 4, right: 4, top: 8, bottom: 4 });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .initialOffset({ xOffset: 0, yOffset: this.pickerPosition?.offset ?? 0 })
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 420 })
        .width('100%');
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

// MARK: - Block 3: Project Two-Line Card & Project Sheet & Worktree Sheet

@Component
export struct NewSessionProjectBlock {
  @Prop project: LiveProject | undefined = undefined;
  @Prop noProject: boolean = false;
  @Prop projectMissing: boolean = false;
  @Prop hostName: string = '';
  @Prop hostOnline: boolean = false;
  @Prop canPickWorktree: boolean = false;
  @Prop worktreeChoice: WorktreeDraftChoice = { mode: 'local', base: '', branch: '' };
  @Prop gitBranch: string = '';
  @Prop gitChangeCount: number = 0;
  @Prop switchNote: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  onTapProject: () => void = () => {};
  onTapWorktree: () => void = () => {};

  private projectTitle(): string {
    const hs = homeNewSessionStrings(this.lang);
    if (this.projectMissing) return hs.chooseAProject;
    if (this.noProject || this.project === undefined) return projectStrings(this.lang).noProject;
    return this.project.name;
  }

  private projectSubtitle(): string {
    const hs = homeNewSessionStrings(this.lang);
    if (this.projectMissing || this.noProject || this.project === undefined) {
      return hs.scratchFolderOn.replace('{host}', this.hostName);
    }
    return shortPathLabel(this.project.path);
  }

  private worktreeTitle(): string {
    const hs = homeNewSessionStrings(this.lang);
    return this.worktreeChoice.mode === 'worktree' ? hs.newWorktree : hs.localFolder;
  }

  private worktreeSubtitle(): string {
    const hs = homeNewSessionStrings(this.lang);
    if (!this.canPickWorktree) {
      return this.noProject || this.project === undefined ? hs.afterChooseProject : hs.whereItWorks;
    }
    if (this.worktreeChoice.mode === 'worktree') {
      const br = this.worktreeChoice.branch.trim();
      const base = this.worktreeChoice.base.trim();
      if (br.length > 0 && base.length > 0) {
        return hs.branchFromBase.replace('{branch}', br).replace('{base}', base);
      }
      if (base.length > 0) {
        return hs.autoBranchFrom.replace('{base}', base);
      }
      return br.length > 0 ? br : hs.autoBranch;
    }
    const parts: string[] = [];
    if (this.gitBranch.length > 0) parts.push(this.gitBranch);
    if (this.gitChangeCount > 0) parts.push(hs.changedFilesCount.replace('{n}', String(this.gitChangeCount)));
    return parts.length > 0 ? parts.join(' · ') : hs.whereItWorks;
  }

  build() {
    Column({ space: 6 }) {
      Text(homeNewSessionStrings(this.lang).projectHeading)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });

      Column({ space: 0 }) {
        // Row 1: Project picker
        Row({ space: 12 }) {
          ProjectTile({
            icon: this.projectMissing || this.noProject ? undefined : this.project?.icon,
            isNoProject: this.projectMissing || this.noProject || this.project === undefined,
            repo: !this.projectMissing && !this.noProject && this.project !== undefined &&
              (this.project.isRepository === true || (this.project.repositories !== undefined && this.project.repositories.length > 0)),
            tileSize: 34,
            groundColor: this.palette.card,
            palette: this.palette,
            reduceMotion: this.reduceMotion,
          });

          Column({ space: 2 }) {
            Text(this.projectTitle())
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.projectMissing ? this.palette.control : this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.projectSubtitle())
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(!this.projectMissing && !this.noProject && this.project !== undefined ? MONO_FONT_FAMILY : '')
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 11, bottom: 11 })
        .opacity(this.hostOnline ? 1 : 0.5)
        .onClick((): void => {
          if (this.hostOnline) this.onTapProject();
        });

        Divider().color(this.palette.lineSubtle).margin({ left: 58 });

        // Row 2: Working directory / Worktree
        Row({ space: 12 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: this.worktreeChoice.mode === 'worktree' ? 'git-fork' : 'branch',
              iconSize: 16,
              tint: this.worktreeChoice.mode === 'worktree' ? this.palette.control : this.palette.ink2,
            });
          }
          .width(34)
          .height(34)
          .borderRadius(9)
          .backgroundColor(this.worktreeChoice.mode === 'worktree' ? this.palette.controlTint : this.palette.subtle);

          Column({ space: 2 }) {
            Text(this.worktreeTitle())
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.worktreeChoice.mode === 'worktree' ? this.palette.control : this.palette.ink)
              .maxLines(1);
            Text(this.worktreeSubtitle())
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (this.canPickWorktree) {
            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .opacity(this.canPickWorktree ? 1 : 0.55)
        .onClick((): void => {
          if (this.canPickWorktree) this.onTapWorktree();
        });
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.lineSubtle })
      .clip(true);

      if (this.switchNote.length > 0) {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'info', iconSize: 13, tint: this.palette.warning });
          Text(this.switchNote)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
        }
        .padding({ left: 4, right: 4, top: 2 });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct NewSessionProjectSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop projects: LiveProject[] = [];
  @Prop selectedPath: string | null = null;
  @Prop allowNoProject: boolean = true;
  @Prop noProject: boolean = false;
  @Prop hostName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  onDismiss: () => void = () => {};
  onChooseProject: (path: string | null) => void = () => {};
  onBrowseFolder: () => void = () => {};
  onImportSessions: () => void = () => {};

  @State private query: string = '';
  @State private showAllRecent: boolean = false;

  pickerPosition?: PickerPosition;
  private list?: Scroller;

  aboutToAppear(): void {
    if (!this.pickerPosition) return;
    this.list = new Scroller();
    this.query = this.pickerPosition.query;
    this.showAllRecent = this.pickerPosition.expanded;
  }

  aboutToDisappear(): void {
    if (!this.pickerPosition) return;
    this.pickerPosition.query = this.query;
    this.pickerPosition.offset = Math.max(0, this.list?.currentOffset()?.yOffset ?? 0);
    this.pickerPosition.expanded = this.showAllRecent;
  }

  private matchingProjects(): LiveProject[] {
    const q = this.query.trim().toLowerCase();
    if (q.length === 0) return this.projects;
    return this.projects.filter((p: LiveProject): boolean =>
      p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
  }

  private shownProjects(): LiveProject[] {
    const all = this.matchingProjects();
    if (this.query.trim().length > 0 || this.showAllRecent || all.length <= 4) {
      return all;
    }
    const top = all.slice(0, 4);
    if (!this.noProject && this.selectedPath !== null &&
      !top.some((p: LiveProject): boolean => p.path === this.selectedPath)) {
      const sel = all.find((p: LiveProject): boolean => p.path === this.selectedPath);
      if (sel !== undefined) return top.slice(0, 3).concat([sel]);
    }
    return top;
  }

  private hiddenMoreCount(): number {
    if (this.query.trim().length > 0 || this.showAllRecent) return 0;
    return Math.max(0, this.matchingProjects().length - this.shownProjects().length);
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

        Row() {
          Text(homeNewSessionStrings(this.lang).projectHeading)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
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
        .padding({ left: 20, right: 16, bottom: 10 });

        // Search input
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
          TextInput({
            text: this.query,
            placeholder: homeNewSessionStrings(this.lang).searchProjectsPlaceholder,
          })
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .layoutWeight(1)
            .constraintSize({ minHeight: 38 })
            .padding(0)
            .onChange((v: string): void => { this.query = v; });
          if (this.query.length > 0) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(28)
            .height(28)
            .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.lang === 'zh-CN' ? '关闭' : 'Close')
            .onClick((): void => { this.query = ''; });
          }
        }
        .constraintSize({ minHeight: 40 })
        .padding({ left: 12, right: 10 })
        .margin({ left: 16, right: 16, bottom: 10 })
        .borderRadius(12)
        .backgroundColor(this.palette.subtle);

        Scroll(this.list) {
          Column({ space: 6 }) {
            // No project row
            if (this.allowNoProject && this.query.trim().length === 0) {
              Row({ space: 12 }) {
                ProjectTile({
                  icon: undefined,
                  isNoProject: true,
                  repo: false,
                  tileSize: 34,
                  groundColor: this.palette.subtle,
                  palette: this.palette,
                  reduceMotion: this.reduceMotion,
                });
                Column({ space: 2 }) {
                  Text(projectStrings(this.lang).noProject)
                    .fontSize(scaledFont(15, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(homeNewSessionStrings(this.lang).scratchFolderOn.replace('{host}', this.hostName))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                if (this.noProject) {
                  YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                }
              }
              .width('100%')
              .padding({ left: 12, right: 14, top: 10, bottom: 10 })
              .borderRadius(14)
              .backgroundColor(this.noProject ? this.palette.selected : this.palette.subtle)
              .onClick((): void => {
                this.onChooseProject(null);
                this.onDismiss();
              });
            }

            if (this.shownProjects().length > 0) {
              Text(this.query.trim().length > 0
                ? homeNewSessionStrings(this.lang).matchingProjectsHeading
                : homeNewSessionStrings(this.lang).recentProjectsHeading)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, top: 6, bottom: 2 });

              ForEach(this.shownProjects(), (p: LiveProject) => {
                Row({ space: 12 }) {
                  ProjectTile({
                    icon: p.icon,
                    isNoProject: false,
                    repo: p.isRepository === true || (p.repositories !== undefined && p.repositories.length > 0),
                    tileSize: 34,
                    groundColor: this.palette.subtle,
                    palette: this.palette,
                    reduceMotion: this.reduceMotion,
                  });
                  Column({ space: 2 }) {
                    Text(p.name)
                      .fontSize(scaledFont(15, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(shortPathLabel(p.path))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  if (!this.noProject && this.selectedPath === p.path) {
                    YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 14, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(!this.noProject && this.selectedPath === p.path ? this.palette.selected : this.palette.subtle)
                .onClick((): void => {
                  this.onChooseProject(p.path);
                  this.onDismiss();
                });
              }, (p: LiveProject): string => p.path);

              if (this.hiddenMoreCount() > 0) {
                Text(homeNewSessionStrings(this.lang).moreCount.replace('{n}', String(this.hiddenMoreCount())))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .width('100%')
                  .textAlign(TextAlign.Center)
                  .padding({ top: 8, bottom: 8 })
                  .onClick((): void => { this.showAllRecent = true; });
              }
            } else if (this.query.trim().length > 0) {
              Text(homeNewSessionStrings(this.lang).noMatchingProjects)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 20, bottom: 20 });
            }

            Divider().color(this.palette.lineSubtle).margin({ top: 6, bottom: 4 });

            // Open a folder on <host>...
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'folder-open', iconSize: 16, tint: this.palette.control });
              Text(homeNewSessionStrings(this.lang).openFolderOnHost.replace('{host}', this.hostName))
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 12, bottom: 12 })
            .borderRadius(14)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              this.onDismiss();
              this.onBrowseFolder();
            });

            // Import sessions... (when a project is selected)
            if (!this.noProject && this.selectedPath !== null && this.selectedPath.length > 0) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'download', iconSize: 16, tint: this.palette.ink2 });
                Text(projectStrings(this.lang).importSessionsEllipsis)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 12, bottom: 12 })
              .borderRadius(14)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => {
                this.onDismiss();
                this.onImportSessions();
              });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .initialOffset({ xOffset: 0, yOffset: this.pickerPosition?.offset ?? 0 })
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 450 })
        .width('100%');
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

// MARK: - Block 3B: Worktree Sheet with Worktree Settings entry

@Component
export struct NewSessionWorktreeBlockSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop projectName: string = '';
  @Prop initialChoice: WorktreeDraftChoice = { mode: 'local', base: '', branch: '' };
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onClose: () => void = () => {};
  onConfirm: (choice: WorktreeDraftChoice) => void = () => {};
  onOpenWorktreeSettings: () => void = () => {};

  @State private mode: WorktreeMode = 'local';
  @State private baseRef: string = '';
  @State private branchName: string = '';
  @State private loading: boolean = false;
  @State private branchList: BranchList = { branches: [], remoteBranches: [], remotes: [] };
  @State private loadError: string = '';

  aboutToAppear(): void {
    this.mode = this.initialChoice.mode;
    this.baseRef = this.initialChoice.base;
    this.branchName = this.initialChoice.branch;
    void this.loadBranches();
  }

  private async loadBranches(): Promise<void> {
    if (this.hostId.length === 0 || this.projectPath.length === 0) return;
    this.loading = true;
    this.loadError = '';
    try {
      const list = await this.store.fetchGitBranches(this.hostId, this.projectPath);
      this.branchList = list;
      if (this.baseRef.length === 0) {
        const cur = list.branches.find((b: BranchInfo): boolean => b.current);
        if (cur !== undefined) this.baseRef = cur.name;
        else if (list.branches.length > 0) this.baseRef = list.branches[0].name;
        else if (list.remoteBranches.length > 0) this.baseRef = list.remoteBranches[0].name;
      }
    } catch (e) {
      this.loadError = (e as Error).message;
    } finally {
      this.loading = false;
    }
  }

  private branchError(): string {
    const trimmed = this.branchName.trim();
    if (trimmed.length === 0) return '';
    if (isValidBranchName(trimmed)) return '';
    return this.lang === 'zh-CN' ? '分支名不符合 Git 规范（不能包含空格、.. 或非法字符）。' : 'Not a valid Git branch name.';
  }

  private canDone(): boolean {
    if (this.mode === 'local') return true;
    if (this.baseRef.trim().length === 0) return false;
    return this.branchError().length === 0;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onClose() });

      Column({ space: 14 }) {
        Row() {
          Text(workflowCopy(this.lang).cancel)
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .onClick((): void => this.onClose());
          Blank();
          Text(workflowCopy(this.lang).worktreeTitle)
            .fontSize(scaledFont(16, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Blank();
          Text(workflowCopy(this.lang).done)
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.canDone() ? this.palette.control : this.palette.disabled)
            .onClick((): void => {
              if (!this.canDone()) return;
              this.onConfirm({ mode: this.mode, base: this.baseRef.trim(), branch: this.branchName.trim() });
            });
        }
        .width('100%');

        YuyuSegmented({
          options: ['local', 'worktree'],
          names: [workflowCopy(this.lang).worktreeLocal, workflowCopy(this.lang).worktreeNew],
          selection: this.mode,
          palette: this.palette,
          onPick: (val: string): void => {
            this.mode = val === 'worktree' ? 'worktree' : 'local';
          },
        });

        if (this.mode === 'local') {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'folder', iconSize: 18, tint: this.palette.iconInk });
            Text(workflowCopy(this.lang).worktreeLocalDetail)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .lineHeight(19)
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle });
        } else {
          Scroll() {
            Column({ space: 12 }) {
              Column({ space: 6 }) {
                Text(workflowCopy(this.lang).worktreeBranchName)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });
                TextInput({
                  text: this.branchName,
                  placeholder: workflowCopy(this.lang).worktreeBranchAutoPlaceholder,
                })
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.faint)
                  .backgroundColor(this.palette.card)
                  .borderRadius(12)
                  .border({ width: 0.75, color: this.branchError().length > 0 ? this.palette.danger : this.palette.lineSubtle })
                  .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                  .onChange((val: string): void => { this.branchName = val; });

                if (this.branchError().length > 0) {
                  Text(this.branchError())
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.danger)
                    .padding({ left: 4 });
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);

              Column({ space: 6 }) {
                Row() {
                  Text(workflowCopy(this.lang).worktreeBasedOn)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });
                  Blank();
                  if (this.loading) {
                    TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                }
                .width('100%');

                if (this.loadError.length > 0) {
                  Text(this.loadError).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.danger);
                } else {
                  Column({ space: 0 }) {
                    ForEach(this.branchList.branches, (br: BranchInfo, idx: number) => {
                      Column() {
                        if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 38 });
                        Row({ space: 10 }) {
                          YuyuIcon({ icon: 'branch', iconSize: 14, tint: br.current ? this.palette.control : this.palette.ink3 });
                          Text(br.name)
                            .fontSize(scaledFont(13.5, this.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontWeight(this.baseRef === br.name ? FontWeight.Medium : FontWeight.Normal)
                            .fontColor(this.baseRef === br.name ? this.palette.control : this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                            .layoutWeight(1);
                          if (br.oid !== undefined && br.oid.length > 0) {
                            Text(shortGitOid(br.oid))
                              .fontSize(11)
                              .fontFamily(MONO_FONT_FAMILY)
                              .fontColor(this.palette.faint);
                          }
                          if (this.baseRef === br.name) {
                            YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
                          }
                        }
                        .width('100%')
                        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                        .onClick((): void => { this.baseRef = br.name; });
                      }
                      .width('100%');
                    }, (br: BranchInfo): string => `loc:${br.name}`);

                    ForEach(this.branchList.remoteBranches, (rb: RemoteBranchInfo) => {
                      Column() {
                        Divider().color(this.palette.lineSubtle).margin({ left: 38 });
                        Row({ space: 10 }) {
                          YuyuIcon({ icon: 'globe', iconSize: 14, tint: this.palette.ink3 });
                          Text(rb.name)
                            .fontSize(scaledFont(13.5, this.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontWeight(this.baseRef === rb.name ? FontWeight.Medium : FontWeight.Normal)
                            .fontColor(this.baseRef === rb.name ? this.palette.control : this.palette.ink2)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                            .layoutWeight(1);
                          if (rb.oid.length > 0) {
                            Text(shortGitOid(rb.oid))
                              .fontSize(11)
                              .fontFamily(MONO_FONT_FAMILY)
                              .fontColor(this.palette.faint);
                          }
                          if (this.baseRef === rb.name) {
                            YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
                          }
                        }
                        .width('100%')
                        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                        .onClick((): void => { this.baseRef = rb.name; });
                      }
                      .width('100%');
                    }, (rb: RemoteBranchInfo): string => `rem:${rb.name}`);
                  }
                  .width('100%')
                  .borderRadius(12)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.75, color: this.palette.lineSubtle })
                  .clip(true);
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);

              Row({ space: 8 }) {
                YuyuIcon({ icon: 'info', iconSize: 14, tint: this.palette.ink3 });
                Text(workflowCopy(this.lang).worktreeDirtyWarning)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .lineHeight(17)
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(10)
              .borderRadius(10)
              .backgroundColor(this.palette.subtle);
            }
            .width('100%');
          }
          .constraintSize({ maxHeight: 330 })
          .scrollBar(BarState.Off);
        }

        // Worktree settings... entry (1:1 with iOS WorktreeSheet.swift)
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'sliders', iconSize: 15, tint: this.palette.ink2 });
          Text(projectStrings(this.lang).worktreeSettingsEllipsis)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.lineSubtle })
        .onClick((): void => {
          this.onClose();
          this.onOpenWorktreeSettings();
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: this.bottomInset + 16 })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.desk)
      .onClick((): void => {});
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: - Block 4: Agent Grid Card & Full Agent Sheet

@Component
export struct NewSessionAgentBlock {
  @Prop roleLabel: string = '';
  @Prop rows: AgentDisplayRow[] = [];
  @Prop selectedAgentId: string = '';
  @Prop switchNote: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onSelectAgent: (agentId: string) => void = () => {};
  onOpenAllSheet: () => void = () => {};

  private usableRows(): AgentDisplayRow[] {
    return this.rows.filter((r: AgentDisplayRow): boolean => r.installed && r.enabled && !r.updateAvailable);
  }

  private gridRows(): AgentDisplayRow[] {
    const usable = this.usableRows();
    if (usable.length <= 4) return usable;
    const top = usable.slice(0, 3);
    if (!top.some((r: AgentDisplayRow): boolean => r.id === this.selectedAgentId)) {
      const sel = usable.find((r: AgentDisplayRow): boolean => r.id === this.selectedAgentId);
      if (sel !== undefined) return top.slice(0, 2).concat([sel]);
    }
    return top;
  }

  private hasMoreOrHidden(): boolean {
    const usable = this.usableRows();
    return usable.length > 4 || this.rows.length > usable.length;
  }

  @Builder
  private AgentTileCard(row: AgentDisplayRow) {
    Row({ space: 9 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (agentMarkMedia(row.id, this.isDark) !== null) {
          Image(agentMarkMedia(row.id, this.isDark) as Resource)
            .width(20)
            .height(20)
            .objectFit(ImageFit.Contain);
        } else {
          AgentBubble({
            agentId: row.id,
            agentName: row.name,
            isDark: this.isDark,
            bubbleColor: this.palette.subtle,
            ink: this.palette.ink,
            bubbleSize: 22,
          });
        }
      }
      .width(24)
      .height(24);

      Column({ space: 2 }) {
        Row({ space: 4 }) {
          Text(row.name)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);
          if (row.id === this.selectedAgentId) {
            YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.control });
          }
        }
        Text(row.needsSignIn
          ? homeNewSessionStrings(this.lang).signInNeeded
          : (row.subtitle.length > 0
            ? row.subtitle
            : (row.isDefault ? yuyuAgentText(this.lang).defaultLabel : '')))
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .fontColor(row.needsSignIn || row.noModelSources === true ? this.palette.warning : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .constraintSize({ minHeight: 54 })
    .padding({ left: 11, right: 10, top: 9, bottom: 9 })
    .borderRadius(14)
    .backgroundColor(row.id === this.selectedAgentId ? this.palette.controlTint : this.palette.card)
    .border({
      width: row.id === this.selectedAgentId ? 1.2 : 0.5,
      color: row.id === this.selectedAgentId ? this.palette.control : this.palette.lineSubtle,
    })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onSelectAgent(row.id));
  }

  build() {
    Column({ space: 8 }) {
      Row() {
        Text(homeNewSessionStrings(this.lang).agentHeading)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .layoutWeight(1);

        if (this.roleLabel.length > 0) {
          Row({ space: 4 }) {
            YuyuIcon({ icon: 'user', iconSize: 14, tint: this.palette.control });
            Text(this.roleLabel).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.control)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.control });
          }.constraintSize({ maxWidth: '54%' }).padding({ left: 10, right: 10, top: 7, bottom: 7 })
            .backgroundColor(this.palette.controlTint).borderRadius(14).margin({ right: 8 })
            .onClick((): void => this.onOpenAllSheet());
        }

        if (this.hasMoreOrHidden()) {
          Row({ space: 2 }) {
            Text(homeNewSessionStrings(this.lang).allCountAction.replace('{n}', String(this.rows.length)))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
            YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.control });
          }
          .onClick((): void => this.onOpenAllSheet());
        }
      }
      .width('100%')
      .padding({ left: 4, right: 4 });

      if (this.usableRows().length === 1) {
        this.AgentTileCard(this.usableRows()[0]);
      } else if (this.usableRows().length > 1) {
        Grid() {
          ForEach(this.gridRows(), (row: AgentDisplayRow) => {
            GridItem() {
              this.AgentTileCard(row);
            }
          }, (row: AgentDisplayRow): string => `${row.id}:${row.isDefault}:${row.id === this.selectedAgentId ? 1 : 0}:${row.needsSignIn ? 1 : 0}:${row.noModelSources === true ? 1 : 0}:${row.subtitle}`);

          if (this.usableRows().length > 4) {
            GridItem() {
              Row({ space: 6 }) {
                Text(homeNewSessionStrings(this.lang).allCountAction.replace('{n}', String(this.rows.length)))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.ink3 });
              }
              .width('100%')
              .constraintSize({ minHeight: 54 })
              .justifyContent(FlexAlign.Center)
              .alignItems(VerticalAlign.Center)
              .borderRadius(14)
              .backgroundColor(this.palette.subtle)
              .border({ width: 0.5, color: this.palette.lineSubtle })
              .onClick((): void => this.onOpenAllSheet());
            }
          }
        }
        .columnsTemplate('1fr 1fr')
        .columnsGap(8)
        .rowsGap(8)
        .width('100%');
      }

      if (this.switchNote.length > 0) {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'info', iconSize: 13, tint: this.palette.warning });
          Text(this.switchNote)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
        }
        .padding({ left: 4, right: 4, top: 2 });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct NewSessionAgentSheet {
  @Prop roles: YuyuRole[] = [];
  @Prop roleRef: string = '';
  @Prop roleFailed: boolean = false;
  onRole: (role: YuyuRole | null) => void = () => {};
  onRetryRoles: () => void = () => {};
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop rows: AgentDisplayRow[] = [];
  @Prop selectedAgentId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onDismiss: () => void = () => {};
  onSelectAgent: (agentId: string) => void = () => {};
  onSignInAgent: (agentId: string) => void = () => {};
  onInstallAgent: (agentId: string) => void = () => {};
  onUpdateAgent: (agentId: string) => void = () => {};
  onOpenAgent: (agentId: string) => void = () => {};
  onManageAgents: () => void = () => {};

  @State private query: string = '';

  pickerPosition?: PickerPosition;
  private list?: Scroller;

  aboutToAppear(): void {
    if (!this.pickerPosition) return;
    this.list = new Scroller();
    this.query = this.pickerPosition.query;
  }

  aboutToDisappear(): void {
    if (!this.pickerPosition) return;
    this.pickerPosition.query = this.query;
    this.pickerPosition.offset = Math.max(0, this.list?.currentOffset()?.yOffset ?? 0);
  }

  private matches(row: AgentDisplayRow): boolean {
    const q = this.query.trim().toLowerCase();
    if (q.length === 0) return true;
    return matchesHarnessSearch(row.id, row.name, q) || row.subtitle.toLowerCase().includes(q);
  }

  private readyRows(): AgentDisplayRow[] {
    return this.rows.filter((r: AgentDisplayRow): boolean => r.installed && r.enabled && this.matches(r));
  }

  private turnedOffRows(): AgentDisplayRow[] {
    return this.rows.filter((r: AgentDisplayRow): boolean => r.installed && !r.enabled && this.matches(r));
  }

  private notInstalledRows(): AgentDisplayRow[] {
    return this.rows.filter((r: AgentDisplayRow): boolean => !r.installed && this.matches(r));
  }

  @Builder
  private AgentIcon(row: AgentDisplayRow) {
    Stack({ alignContent: Alignment.Center }) {
      if (agentMarkMedia(row.id, this.isDark) !== null) {
        Image(agentMarkMedia(row.id, this.isDark) as Resource)
          .width(20)
          .height(20)
          .objectFit(ImageFit.Contain);
      } else {
        AgentBubble({
          agentId: row.id,
          agentName: row.name,
          isDark: this.isDark,
          bubbleColor: this.palette.card,
          ink: this.palette.ink,
          bubbleSize: 22,
        });
      }
    }
    .width(34)
    .height(34)
    .borderRadius(10)
    .backgroundColor(this.palette.card);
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

        Row() {
          Text(homeNewSessionStrings(this.lang).agentHeading)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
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
        .padding({ left: 20, right: 16, bottom: 10 });

        if (this.rows.length > 6 || (this.pickerPosition !== undefined && this.query.length > 0)) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
            TextInput({
              text: this.query,
              placeholder: homeNewSessionStrings(this.lang).searchAgentsPlaceholder,
            })
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(Color.Transparent)
              .layoutWeight(1)
              .height(36)
              .padding(0)
              .onChange((v: string): void => { this.query = v; });
          }
          .height(38)
          .padding({ left: 12, right: 10 })
          .margin({ left: 16, right: 16, bottom: 10 })
          .borderRadius(12)
          .backgroundColor(this.palette.subtle);
        }

        Scroll(this.list) {
          Column({ space: 8 }) {
            if (this.roleFailed) {
              Button(roleText(this.lang).retry).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .onClick((): void => this.onRetryRoles());
            }
            if ((this.roles.length > 0 || this.roleRef.length > 0) && this.query.trim().length === 0) {
              Row() {
                Text(roleText(this.lang).roles).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
                  .layoutWeight(1);
                if (this.roleRef.length > 0) {
                  Text(roleText(this.lang).clear).fontColor(this.palette.control).padding(8)
                    .onClick((): void => this.onRole(null));
                }
              }.width('100%');
              ForEach(this.roles, (role: YuyuRole) => {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'user', iconSize: 16, tint: this.palette.ink2 });
                  Column({ space: 3 }) {
                    Text(role.title).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (role.description || role.origin.kind === 'plugin') {
                      Text(role.description || role.origin.title || role.ref)
                        .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3)
                        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start);
                  if (this.roleRef === role.ref) {
                    YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                  }
                }.width('100%').padding(12).borderRadius(14)
                  .backgroundColor(this.roleRef === role.ref ? this.palette.selected : this.palette.subtle)
                  .onClick((): void => this.onRole(role));
              }, (role: YuyuRole): string => JSON.stringify(role));
              Text(homeNewSessionStrings(this.lang).agentHeading)
                .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3).width('100%');
            }
            // Available / enabled agents
            ForEach(this.readyRows(), (row: AgentDisplayRow) => {
              Row({ space: 10 }) {
                this.AgentIcon(row);
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(row.name)
                      .fontSize(scaledFont(15, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .flexShrink(1);
                    if (row.isDefault) {
                      Text(yuyuAgentText(this.lang).defaultLabel)
                        .fontSize(scaledFont(10.5, this.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                        .borderRadius(6)
                        .backgroundColor(this.palette.subtle);
                    }
                  }
                  if (row.subtitle.length > 0 || row.updateAvailable) {
                    Text(row.updateAvailable && row.latestVersion.length > 0
                      ? homeNewSessionStrings(this.lang).agentOutdatedReason.replace('{ver}', row.latestVersion)
                      : row.subtitle)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(row.updateAvailable || row.noModelSources === true ? this.palette.warning : this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                if (row.busy) {
                  TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                } else if (row.needsSignIn) {
                  Button(homeNewSessionStrings(this.lang).signInAction, { type: ButtonType.Normal })
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.onFill)
                    .backgroundColor(this.palette.control)
                    .borderRadius(999)
                    .height(28)
                    .padding({ left: 12, right: 12 })
                    .onClick((): void => {
                      this.onDismiss();
                      this.onSignInAgent(row.id);
                    });
                } else if (row.updateAvailable) {
                  Button(homeNewSessionStrings(this.lang).updateAction, { type: ButtonType.Normal })
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.card)
                    .borderRadius(999)
                    .height(28)
                    .padding({ left: 12, right: 12 })
                    .onClick((): void => this.onUpdateAgent(row.id));
                } else if (row.id === this.selectedAgentId) {
                  YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                }
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .borderRadius(14)
              .backgroundColor(row.id === this.selectedAgentId ? this.palette.selected : this.palette.subtle)
              .onClick((): void => {
                if (row.updateAvailable) this.onOpenAgent(row.id);
                else this.onSelectAgent(row.id);
                this.onDismiss();
              });
            }, (row: AgentDisplayRow): string => `ready:${row.id}:${row.isDefault}:${row.busy ? 1 : 0}:${row.needsSignIn ? 1 : 0}:${row.updateAvailable ? row.latestVersion : ''}`);

            // Turned off agents
            if (this.turnedOffRows().length > 0) {
              Text(homeNewSessionStrings(this.lang).turnedOffSection)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, top: 8 });

              ForEach(this.turnedOffRows(), (row: AgentDisplayRow) => {
                Row({ space: 10 }) {
                  this.AgentIcon(row);
                  Column({ space: 2 }) {
                    Text(row.name)
                      .fontSize(scaledFont(14.5, this.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .maxLines(1);
                    Text(homeNewSessionStrings(this.lang).turnedOffStatus)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .opacity(0.68)
                .onClick((): void => {
                  this.onDismiss();
                  this.onManageAgents();
                });
              }, (row: AgentDisplayRow): string => `off:${row.id}`);
            }

            // Not installed agents with Install CTA
            if (this.notInstalledRows().length > 0) {
              Text(homeNewSessionStrings(this.lang).notInstalledSection)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, top: 8 });

              ForEach(this.notInstalledRows(), (row: AgentDisplayRow) => {
                Row({ space: 10 }) {
                  this.AgentIcon(row);
                  Column({ space: 2 }) {
                    Text(row.name)
                      .fontSize(scaledFont(14.5, this.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .maxLines(1);
                    Text(row.busy
                      ? homeNewSessionStrings(this.lang).installingAction
                      : homeNewSessionStrings(this.lang).notInstalledStatus)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  if (row.busy) {
                    TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  } else if (row.canInstall) {
                    Button(homeNewSessionStrings(this.lang).installAction, { type: ButtonType.Normal })
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .backgroundColor(this.palette.controlTint)
                      .borderRadius(999)
                      .height(28)
                      .padding({ left: 12, right: 12 })
                      .onClick((): void => this.onInstallAgent(row.id));
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .opacity(0.8);
              }, (row: AgentDisplayRow): string => `uninst:${row.id}:${row.busy ? 1 : 0}`);
            }

            Divider().color(this.palette.lineSubtle).margin({ top: 6, bottom: 4 });

            // Manage agents...
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'settings', iconSize: 16, tint: this.palette.ink2 });
              Text(homeNewSessionStrings(this.lang).manageAgentsEllipsis)
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 12, bottom: 12 })
            .borderRadius(14)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              this.onDismiss();
              this.onManageAgents();
            });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .initialOffset({ xOffset: 0, yOffset: this.pickerPosition?.offset ?? 0 })
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 470 })
        .width('100%');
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
