// 13-Tile Session Workbench Sheet & Shared Grid/Content (D1, 1:1 parity with hi-fi `m-workbench.html` & iOS PR #222):
// - SessionWorkbenchGrid: 3-column grid of all 13 tile kinds (conditional Swarm, Files, Changes, Terminal, Browser,
//   Devices, Computer, Board, Sub-sessions, Requests, Artifacts, opened Plugin panels with PluginPanelMark, and
//   dashed `Add a panel` tile) + 4-row session actions card (Side chat, Outline, Find in session, Session info + ContextPie).
// - SessionWorkbenchPanelContent: renders any WorkbenchPanelTarget inline (FilesPage, ChangesPage, SurfacesPage,
//   BrowserLivePage, ComputerLiveView, SwarmPanelPage, PluginPanelPage, Board/Requests/Artifacts, Sub-sessions).
// - SessionWorkbenchSheet: phone modal Workbench sheet ready for Integration to present from SessionDetailPage or ProjectPage.

import { backSteps } from '../state/BackSteps';
import {
  IOS_PARITY_UI,
  changesTileText,
  isSessionAtWork,
  isSubSessionRunning,
  isSubSessionWaiting,
  rawSessionIdOf,
  sessionFolderOf,
  sessionNeedsAnswer,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  BackgroundTask,
  GitPanelStatus,
  MobileDeviceInfo,
  SessionBrowserTab,
  SessionComputerUseState,
  SessionSummary,
  TerminalInfoFull,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { parseComputerFromSessionSnapshot } from '../state/MobileDeviceProtocol';
import {
  getOpenedPluginPanelEntries,
  listPluginPanelEntries,
  markPluginPanelOpened,
  parseInstalledPluginsWithViews,
  pluginPanelTitle,
  pluginViewDeclTitle,
} from '../state/PluginPanelProtocol';
import type { PluginPanelEntry } from '../state/PluginPanelProtocol';
import { countSwarmActivity } from '../state/SwarmProtocol';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { formatCount } from '../state/CountWords';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { sessionStrings } from '../theme/SessionStrings';
import { boardStatusLabel } from '../yuyu/BoardStrings';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { BrowserLivePage } from '../pages/BrowserLivePage';
import { ComputerLiveView } from '../pages/ComputerUsePage';
import { AddPluginPanelSheet, PluginPanelPage } from '../pages/PluginPanelPage';
import { SurfacesPage } from '../pages/SurfacesPage';
import { SwarmPanelPage } from '../pages/SwarmPanelPage';
import { ChangesPage } from './ChangesPage';
import { ContextPie } from './ContextMarks';
import { FilesPage } from './FilesPage';
import { YuyuIcon } from './YuyuIcon';
import { PluginPanelMark } from './PluginPanelMark';
import { panelThread, SessionPanelSheet } from './SessionPanelSheets';
import { SubSessionsList } from './SubagentViews';
import { TurnDots } from './TurnDots';
import { BackArrow } from './BackStep';

export type WorkbenchPanelKind =
  | 'files'
  | 'changes'
  | 'terminal'
  | 'browser'
  | 'devices'
  | 'computer'
  | 'board'
  | 'subSessions'
  | 'requests'
  | 'artifacts'
  | 'swarm'
  | 'plugin';

export interface WorkbenchPanelTarget {
  kind: WorkbenchPanelKind;
  pluginId?: string;
  viewId?: string;
  title?: string;
}

export type WorkbenchSessionAction = 'sideChat' | 'outline' | 'findInSession' | 'sessionInfo';

interface WorkbenchTileDescriptor {
  id: string;
  kind: WorkbenchPanelKind | 'addPlugin';
  icon: string;
  title: string;
  subtitle: string;
  agentRunning: boolean;
  highlight: boolean;
  dashed: boolean;
  badgeDot: string;
  pluginEntry?: PluginPanelEntry;
}

function fmtWb(template: string, pairs: [string, string][]): string {
  let out = template;
  for (let i = 0; i < pairs.length; i++) {
    out = out.split(`{${pairs[i][0]}}`).join(pairs[i][1]);
  }
  return out;
}

function splitFullSession(fullId: string): [string, string] {
  const idx = fullId.indexOf('/');
  if (idx <= 0) return ['', fullId];
  return [fullId.slice(0, idx), fullId.slice(idx + 1)];
}

export function workbenchPanelTitle(target: WorkbenchPanelTarget, copy: WorkbenchSwarmCopy): string {
  if ((target.title ?? '').length > 0) return target.title!;
  switch (target.kind) {
    case 'files': return copy.tileFiles;
    case 'changes': return copy.tileChanges;
    case 'terminal': return copy.tileTerminal;
    case 'browser': return copy.tileBrowser;
    case 'devices': return copy.tileDevices;
    case 'computer': return copy.tileComputer;
    case 'board': return copy.tileBoard;
    case 'subSessions': return copy.tileSubSessions;
    case 'requests': return copy.tileRequests;
    case 'artifacts': return copy.tileArtifacts;
    case 'swarm': return copy.tileSwarm;
    case 'plugin': return target.viewId ?? target.pluginId ?? copy.tileAddPanel;
  }
}

// MARK: - Shared 13-Tile Workbench Grid & 4-Row Session Actions

@Component
export struct SessionWorkbenchGrid {
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('foregroundChanged') hostForeground: boolean = true;
  @ObjectLink @Watch('followOnline') store: AppStore;
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('targetChanged') sessionId: string = '';
  @Prop @Watch('targetChanged') projectPath: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop turnsCount: number = 0;
  onSelectPanel: (target: WorkbenchPanelTarget) => void = () => {};
  onSessionAction?: (action: WorkbenchSessionAction) => void;
  onOpenMarketplace?: () => void;

  @State private terminals: TerminalInfoFull[] = [];
  @State private devices: MobileDeviceInfo[] = [];
  @State private pluginEntries: PluginPanelEntry[] = [];
  @State private openedPluginEntries: PluginPanelEntry[] = [];
  @State private computerState: SessionComputerUseState | null = null;
  @State private addPanelOpen: boolean = false;
  // How many files have changed in the folder; undefined until the computer has said.
  @State private changedFiles: number | undefined = undefined;
  private changesRead: number = 0;
  private changesOf: string = '';
  private telemetryRead: number = 0;
  private online: boolean = false;
  // The git status the last count goes with.
  private statusSeen: GitPanelStatus | undefined = undefined;

  aboutToAppear(): void {
    this.online = this.store.hostOnline(this.resolvedHostId());
    void this.readChanges();
    void this.loadTelemetry();
  }

  foregroundChanged(): void {
    if (this.hostForeground) void this.readChanges();
  }

  aboutToDisappear(): void {
    this.telemetryRead++;
    this.changesRead++;
  }

  targetChanged(): void {
    this.terminals = [];
    this.devices = [];
    this.pluginEntries = [];
    this.openedPluginEntries = [];
    this.computerState = null;
    void this.readChanges();
    void this.loadTelemetry();
  }

  followOnline(): void {
    const online = this.store.hostOnline(this.resolvedHostId());
    // The folder of a session that is still being opened comes later.
    const folderCame = this.changesOf.endsWith('\n') && this.resolvedFolder().length > 0;
    if (online === this.online && !folderCame) {
      if (this.gitStatus() !== this.statusSeen) void this.readChanges();
      return;
    }
    this.online = online;
    if (online) {
      void this.readChanges();
      void this.loadTelemetry();
    }
  }

  /** What the computer last said of the folder, which the session's page has it watch. */
  private gitStatus(): GitPanelStatus | undefined {
    return this.store.gitStatusByKey[this.changesOf];
  }

  async readChanges(): Promise<void> {
    this.changesRead += 1;
    const read = this.changesRead;
    const hostId = this.resolvedHostId();
    const folder = this.resolvedFolder();
    const key = `${hostId}\n${folder}`;
    if (key !== this.changesOf) {
      this.changesOf = key;
      this.changedFiles = undefined;
    }
    this.statusSeen = this.gitStatus();
    if (hostId.length === 0 || folder.length === 0) return;
    let count: number | undefined = undefined;
    try {
      count = (await this.store.gitChangesDetailed(hostId, folder)).length;
    } catch {
      // Offline, or not a folder git knows: still not known.
    }
    // A later read has the last word.
    if (read === this.changesRead) this.changedFiles = count;
  }

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.strings.language);
  }

  private resolvedHostId(): string {
    if (this.hostId.length > 0) {
      if (this.sessionId.includes('/') && !this.sessionId.startsWith(this.hostId + '/')) return '';
      return this.hostId;
    }
    const summary = this.sessionSummary();
    if (summary !== undefined && summary.hostId.length > 0) return summary.hostId;
    return splitFullSession(this.sessionId)[0];
  }

  private rawSessionId(): string {
    return rawSessionIdOf(this.sessionId);
  }

  private sessionSummary(): SessionSummary | undefined {
    if (this.sessionId.length === 0) return undefined;
    return this.store.findSession(this.sessionId);
  }

  private resolvedFolder(): string {
    if (this.projectPath.length > 0) return this.projectPath;
    return sessionFolderOf(this.sessionSummary(), panelThread(this.store, this.sessionId));
  }

  private agentName(): string {
    const summary = this.sessionSummary();
    if (summary !== undefined && summary.agentName.length > 0) return summary.agentName;
    return this.strings.language === 'zh-CN' ? '智能体' : 'Agent';
  }

  private async loadTelemetry(): Promise<void> {
    const read = ++this.telemetryRead;
    const session = this.sessionId;
    const hId = this.resolvedHostId();
    if (hId.length === 0) return;
    const dir = this.resolvedFolder();
    const rawSid = this.rawSessionId();

    const results = await Promise.all([
      this.store.listTerminalsFull(hId, dir.length > 0 ? dir : undefined).catch((): TerminalInfoFull[] => []),
      this.store.listMobileDevicesFull(hId).catch((): MobileDeviceInfo[] => []),
      this.store.requestHost(hId, 'plugins.list', null).catch((): Object | null => null),
      rawSid.length > 0
        ? this.store.readPanelSnapshot(hId, rawSid).catch((): Object | null => null)
        : Promise.resolve(null),
    ]);
    if (read !== this.telemetryRead || session !== this.sessionId || hId !== this.resolvedHostId() ||
      dir !== this.resolvedFolder()) return;
    this.terminals = results[0];
    this.devices = results[1];
    const metas = parseInstalledPluginsWithViews(results[2], this.strings.language);
    const allPlugins = listPluginPanelEntries(metas);
    this.pluginEntries = allPlugins;
    this.openedPluginEntries = getOpenedPluginPanelEntries(hId, allPlugins);

    if (results[3] !== null) {
      this.computerState = parseComputerFromSessionSnapshot(results[3]);
    }
    if (this.sessionId.length > 0) {
      void this.store.refreshBrowserTabs(this.sessionId).catch((): void => {});
    }
  }

  private browserTabs(): SessionBrowserTab[] {
    return this.sessionId.length > 0 ? this.store.browserTabsForSession(this.sessionId) : [];
  }

  private subSessions(): SessionSummary[] {
    if (this.sessionId.length === 0) return [];
    return this.store.subSessionsOf(this.sessionId);
  }

  private projectArtifactCount(): number {
    const hId = this.resolvedHostId();
    const proj = this.resolvedFolder();
    const rawSid = this.rawSessionId();
    return this.store.artifacts.filter((a: ArtifactSummary): boolean =>
      a.hostId === hId && ((proj.length > 0 && a.project === proj) || (rawSid.length > 0 && a.sessionId === rawSid))).length;
  }

  private changesSubtitle(): string {
    const c = this.copy();
    const summary = this.sessionSummary();
    const pr = summary?.prs !== undefined && summary.prs.length > 0 ? summary.prs[0] : undefined;
    return changesTileText(this.changedFiles, pr?.number, c.subChangedCount, c.subNoChanges);
  }

  private subSessionTile(): WorkbenchTileDescriptor {
    const c = this.copy();
    const subs = this.subSessions();
    const needsYou = subs.filter((s: SessionSummary): boolean => sessionNeedsAnswer(s)).length;
    const runningSubs = subs.some((s: SessionSummary): boolean => isSessionAtWork(s));
    return {
      id: 'tile:subSessions',
      kind: 'subSessions',
      icon: 'subsession',
      title: c.tileSubSessions,
      subtitle: needsYou > 0
        ? fmtWb(needsYou === 1 ? c.subNeedsYouOne : c.subNeedsYouOther, [['count', `${needsYou}`]])
        : (subs.length > 0 ? `${subs.length}` : c.subNone),
      agentRunning: runningSubs,
      highlight: false,
      dashed: false,
      badgeDot: needsYou > 0 ? this.palette.attDot : '',
    };
  }

  private tiles(): WorkbenchTileDescriptor[] {
    const c = this.copy();
    const hasSession = this.sessionId.length > 0;
    const out: WorkbenchTileDescriptor[] = [];

    // 1. Conditional Swarm tile (blue highlight border when present)
    const activeSwarm = hasSession && this.store.swarmRevision >= 0 ? this.store.swarmSnapshotFor(this.sessionId) : null;
    if (hasSession && (activeSwarm !== null || this.store.hasSwarmFor(this.sessionId))) {
      const pending = this.store.swarmApprovalsFor(
        this.sessionId, c.swarmApprovalFallbackTitle, this.strings.language);
      const counts = countSwarmActivity(activeSwarm, pending, this.store.swarmBadgeFor(this.sessionId));
      const workingText = c.swarmHeaderWorking.replace('{count}', `${counts.workingCount}`);
      const needsText = (counts.needsYouCount === 1 ? c.swarmHeaderNeedsYouOne : c.swarmHeaderNeedsYouOther)
        .replace('{count}', `${counts.needsYouCount}`);
      const subtitle = counts.workingCount > 0 && counts.needsYouCount > 0
        ? `${workingText} · ${needsText}`
        : (counts.workingCount > 0 ? workingText : (counts.needsYouCount > 0 ? needsText : c.swarmHeaderDone));
      out.push({
        id: 'tile:swarm',
        kind: 'swarm',
        icon: 'swarm',
        title: c.tileSwarm,
        subtitle,
        agentRunning: counts.workingCount > 0,
        highlight: true,
        dashed: false,
        badgeDot: counts.needsYouCount > 0 ? this.palette.attDot : '',
      });
    }

    // 2. Files (works even without an active session!)
    const changedFilesCount = this.changedFiles ?? 0;
    out.push({
      id: 'tile:files',
      kind: 'files',
      icon: 'folder',
      title: c.tileFiles,
      subtitle: changedFilesCount > 0
        ? fmtWb(c.subChangedCount, [['count', `${changedFilesCount}`]])
        : c.subAllFiles,
      agentRunning: false,
      highlight: false,
      dashed: false,
      badgeDot: '',
    });

    // 3. Changes (works even without an active session!)
    out.push({
      id: 'tile:changes',
      kind: 'changes',
      icon: 'git-compare',
      title: c.tileChanges,
      subtitle: this.changesSubtitle(),
      agentRunning: false,
      highlight: false,
      dashed: false,
      badgeDot: changedFilesCount > 0 ? this.palette.control : '',
    });

    // 4. Terminal
    const termAgent = this.terminals.some((t: TerminalInfoFull): boolean => t.control?.kind === 'agent');
    out.push({
      id: 'tile:terminal',
      kind: 'terminal',
      icon: 'terminal',
      title: c.tileTerminal,
      subtitle: this.terminals.length > 0
        ? `${this.terminals.length}`
        : c.subNoneOpen,
      agentRunning: termAgent,
      highlight: false,
      dashed: false,
      badgeDot: '',
    });

    // 5. Browser (session-scoped)
    if (hasSession) {
      const tabs = this.browserTabs();
      const browserAgent = tabs.some((t: SessionBrowserTab): boolean => t.control === 'agent' || t.control === 'asks');
      out.push({
        id: 'tile:browser',
        kind: 'browser',
        icon: 'browser',
        title: c.tileBrowser,
        subtitle: tabs.length > 0
          ? `${tabs.length}`
          : c.subNoPage,
        agentRunning: browserAgent,
        highlight: false,
        dashed: false,
        badgeDot: '',
      });
    }

    // 6. Devices
    const activeDevs = this.devices.filter((d: MobileDeviceInfo): boolean => d.state === 'booted' || d.state === 'connected');
    const devAgent = this.devices.some((d: MobileDeviceInfo): boolean => d.operator !== undefined && !d.operator.user);
    out.push({
      id: 'tile:devices',
      kind: 'devices',
      icon: 'phone',
      title: c.tileDevices,
      subtitle: activeDevs.length > 0
        ? (activeDevs.length === 1 ? activeDevs[0].name : `${activeDevs.length}`)
        : c.subNoneOpen,
      agentRunning: devAgent,
      highlight: false,
      dashed: false,
      badgeDot: '',
    });

    // 7. Computer (session-scoped)
    if (hasSession) {
      const computer: SessionComputerUseState | undefined = this.store.activeThread.sessionId === this.sessionId
        ? (this.store.activeThread.computer ?? undefined)
        : (this.computerState ?? panelThread(this.store, this.sessionId)?.computer ?? undefined);
      const compAgent = computer !== undefined && !computer.heldByYou;
      out.push({
        id: 'tile:computer',
        kind: 'computer',
        icon: 'computer',
        title: c.tileComputer,
        subtitle: computer !== undefined
          ? (computer.app ?? fmtWb(c.subAgentUsing, [['agent', this.agentName()]]))
          : c.subNotInUse,
        agentRunning: compAgent,
        highlight: false,
        dashed: false,
        badgeDot: '',
      });
    }

    // 8. Board (session-scoped)
    if (hasSession) {
      const board = this.store.boardWork(this.sessionId);
      const runningBg = board.runningCount;
      const waitingAgents = board.live ? board.agents.filter((s: SessionSummary): boolean => isSubSessionWaiting(s)).length : 0;
      out.push({
        id: 'tile:board',
        kind: 'board',
        icon: 'layers',
        title: c.tileBoard,
        subtitle: !board.live && board.hasWork ? boardStatusLabel(board.status, this.strings.language)
          : waitingAgents > 0
          ? fmtWb(waitingAgents === 1 ? c.subNeedsYouOne : c.subNeedsYouOther, [['count', `${waitingAgents}`]])
        : board.live && board.unnamed ? (this.strings.language === 'zh-CN' ? '运行中' : 'Running')
          : runningBg > 0 ? fmtWb(c.subRunning, [['count', `${runningBg}`]]) : c.subIdle,
        agentRunning: board.live && board.hasWork,
        highlight: false,
        dashed: false,
        badgeDot: waitingAgents > 0 ? this.palette.attDot : '',
      });
    }

    if (hasSession) out.push(this.subSessionTile());

    // 10. Requests (session-scoped)
    if (hasSession) {
      out.push({
        id: 'tile:requests',
        kind: 'requests',
        icon: 'activity',
        title: c.tileRequests,
        subtitle: c.subIdle,
        agentRunning: false,
        highlight: false,
        dashed: false,
        badgeDot: '',
      });
    }

    // 11. Artifacts
    const artCount = this.projectArtifactCount();
    out.push({
      id: 'tile:artifacts',
      kind: 'artifacts',
      icon: 'artifacts',
      title: c.tileArtifacts,
      subtitle: artCount > 0 ? `${artCount}` : c.subNone,
      agentRunning: false,
      highlight: false,
      dashed: false,
      badgeDot: '',
    });

    // 12. Opened Plugin Panels (each rendered with the plugin's OWN PluginPanelMark)
    for (let i = 0; i < this.openedPluginEntries.length; i++) {
      const entry = this.openedPluginEntries[i];
      out.push({
        id: `tile:plugin:${entry.id}`,
        kind: 'plugin',
        icon: 'plug',
        title: pluginViewDeclTitle(entry.view, this.strings.language),
        subtitle: entry.needsSetup
          ? c.subNeedsSetup
          : pluginPanelTitle(entry.plugin, this.strings.language),
        agentRunning: false,
        highlight: false,
        dashed: false,
        badgeDot: entry.needsSetup ? this.palette.warning : '',
        pluginEntry: entry,
      });
    }

    // 13. Dashed `Add a panel` tile
    out.push({
      id: 'tile:addPlugin',
      kind: 'addPlugin',
      icon: 'plus',
      title: c.tileAddPanel,
      subtitle: c.subFromPlugins,
      agentRunning: false,
      highlight: false,
      dashed: true,
      badgeDot: '',
    });

    return out;
  }

  private tileRows(): WorkbenchTileDescriptor[][] {
    let all = this.tiles();
    if (IOS_PARITY_UI && this.sessionId) {
      const swarm = all.find(tile => tile.kind === 'swarm');
      const subagent = this.sessionSummary()?.origin === 'subagent';
      all = all.filter(tile => {
        if (tile.kind === 'swarm') return false;
        if (tile.kind === 'subSessions' && subagent) return false;
        return !this.onSessionAction || (tile.kind !== 'subSessions' && tile.kind !== 'requests');
      });
      if (swarm) all.splice(all.findIndex(tile => tile.kind === 'board'), 0, swarm);
    }
    const rows: WorkbenchTileDescriptor[][] = [];
    for (let i = 0; i < all.length; i += 3) {
      rows.push(all.slice(i, i + 3));
    }
    return rows;
  }

  private contextShare(): number {
    const pct = this.sessionSummary()?.contextPercent ?? 0;
    return Math.max(0, Math.min(1, pct / 100));
  }

  @Builder
  private TileCard(tile: WorkbenchTileDescriptor) {
    Column({ space: 6 }) {
      Row() {
        if (tile.pluginEntry !== undefined) {
          PluginPanelMark({
            pluginId: tile.pluginEntry.pluginId,
            title: pluginPanelTitle(tile.pluginEntry.plugin, this.strings.language),
            iconUrl: tile.pluginEntry.plugin.icon ?? '',
            markSize: 26,
            palette: this.palette,
          });
        } else {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: tile.icon,
              iconSize: 17,
              tint: tile.highlight ? this.palette.control : (tile.dashed ? this.palette.ink3 : this.palette.ink),
            });
          }
          .width(28)
          .height(28)
          .borderRadius(8)
          .backgroundColor(tile.highlight ? this.palette.controlTint : Color.Transparent);
        }

        Blank().layoutWeight(1);

        if (IOS_PARITY_UI && tile.agentRunning) {
          Text(this.copy().swarmLanesStateRunning).fontSize(11).fontColor(this.palette.att)
            .backgroundColor(this.palette.attTint).padding({ left: 4, right: 4 }).borderRadius(8);
        } else if (tile.agentRunning) {
          TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12 });
        } else if (!IOS_PARITY_UI && tile.badgeDot.length > 0) {
          Column().width(7).height(7).borderRadius(3.5).backgroundColor(tile.badgeDot);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Column({ space: 2 }) {
        Text(tile.title)
          .fontSize(13)
          .fontWeight(600)
          .fontColor(tile.dashed ? this.palette.ink2 : this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
        Text(tile.subtitle)
          .fontSize(11)
          .fontColor(tile.agentRunning ? this.palette.att : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
    .layoutWeight(1)
    .constraintSize({ minHeight: 86 })
    .padding({ left: 10, right: 10, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(tile.dashed ? Color.Transparent : this.palette.card)
    .border({
      width: tile.highlight ? 1.25 : 0.75,
      color: tile.highlight ? this.palette.control : (tile.dashed ? this.palette.lineStrong : this.palette.lineSubtle),
      style: tile.dashed ? BorderStyle.Dashed : BorderStyle.Solid,
    })
    .justifyContent(FlexAlign.SpaceBetween)
    .alignItems(HorizontalAlign.Start)
    .onClick((): void => {
      if (tile.kind === 'addPlugin') {
        this.addPanelOpen = true;
      } else if (tile.kind === 'plugin' && tile.pluginEntry !== undefined) {
        this.onSelectPanel({
          kind: 'plugin',
          pluginId: tile.pluginEntry.pluginId,
          viewId: tile.pluginEntry.viewId,
          title: tile.title,
        });
      } else {
        this.onSelectPanel({ kind: tile.kind as WorkbenchPanelKind, title: tile.title });
      }
    });
  }

  @Builder
  private SessionActionRow(icon: string, label: string, trailingText: string, showPie: boolean,
    action: WorkbenchSessionAction | 'subSessions' | 'requests') {
    Row({ space: 10 }) {
      YuyuIcon({ icon, iconSize: 16, tint: this.palette.ink2 });
      Text(label)
        .fontSize(14)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      if (showPie) {
        ContextPie({ share: this.contextShare(), pieSize: 15, palette: this.palette });
      }
      if (trailingText.length > 0) {
        Text(trailingText)
          .fontSize(12)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3);
      }
      YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
    }
    .width('100%')
    .padding({ left: 14, right: 12, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      if (action === 'subSessions' || action === 'requests') {
        this.onSelectPanel({ kind: action, title: label });
      } else {
        this.onSessionAction?.(action);
      }
    });
  }

  @Builder
  private SubSessionRow() {
    ForEach([this.subSessionTile()], (tile: WorkbenchTileDescriptor) => {
      this.SessionActionRow(tile.icon, tile.title, tile.subtitle, false, 'subSessions');
    }, (tile: WorkbenchTileDescriptor): string => JSON.stringify([tile.title, tile.subtitle]));
  }

  @Builder
  private AddPanelSheetBuilder() {
    AddPluginPanelSheet({
      store: this.store,
      hostId: this.resolvedHostId(),
      palette: this.palette,
      language: this.strings.language,
      onSelectPanel: (entry: PluginPanelEntry): void => {
        markPluginPanelOpened(this.resolvedHostId(), entry.id, this.pluginEntries);
        this.openedPluginEntries = getOpenedPluginPanelEntries(this.resolvedHostId(), this.pluginEntries);
        this.addPanelOpen = false;
        this.onSelectPanel({
          kind: 'plugin',
          pluginId: entry.pluginId,
          viewId: entry.viewId,
          title: pluginViewDeclTitle(entry.view, this.strings.language),
        });
      },
      onOpenMarketplace: this.onOpenMarketplace,
      onClose: (): void => { this.addPanelOpen = false; },
    });
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        // 3-column 13-tile Workbench grid
        Column({ space: 9 }) {
          ForEach(this.tileRows(), (row: WorkbenchTileDescriptor[], rowIdx: number) => {
            Row({ space: 9 }) {
              ForEach(row, (tile: WorkbenchTileDescriptor) => {
                this.TileCard(tile);
              }, (tile: WorkbenchTileDescriptor): string => `${tile.id}:${tile.subtitle}:${tile.agentRunning ? '1' : '0'}`);
              if (row.length === 1) {
                Blank().layoutWeight(1);
                Blank().layoutWeight(1);
              } else if (row.length === 2) {
                Blank().layoutWeight(1);
              }
            }.width('100%');
          }, (row: WorkbenchTileDescriptor[], idx: number): string => `r:${idx}:${row.map((t: WorkbenchTileDescriptor): string => `${t.id}:${t.subtitle}:${t.badgeDot}:${t.agentRunning}`).join(',')}`);
        }.width('100%');

        // Session actions are available only in a session with a handler.
        if (this.sessionId.length > 0 && this.onSessionAction !== undefined) {
          Column({ space: 0 }) {
            if (!IOS_PARITY_UI || panelThread(this.store, this.sessionId)?.sideChat !== undefined) {
              this.SessionActionRow('side-chat', this.copy().rowSideChat, '', false, 'sideChat');
              Divider().color(this.palette.lineSubtle).margin({ left: 40 });
            }
            this.SessionActionRow(
              'plan',
              this.copy().rowOutline,
              this.turnsCount > 0 ? fmtWb(this.copy().rowTurnsCount, [['count', `${this.turnsCount}`]]) : '',
              false,
              'outline',
            );
            Divider().color(this.palette.lineSubtle).margin({ left: 40 });
            if (IOS_PARITY_UI) {
              if (this.sessionSummary()?.origin !== 'subagent') {
                this.SubSessionRow();
                Divider().color(this.palette.lineSubtle).margin({ left: 40 });
              }
            } else {
              this.SessionActionRow('search', this.copy().rowFindInSession, '', false, 'findInSession');
              Divider().color(this.palette.lineSubtle).margin({ left: 40 });
            }
            this.SessionActionRow(
              'info',
              this.copy().rowSessionInfo,
              `${Math.round(this.sessionSummary()?.contextPercent ?? 0)}%`,
              true,
              'sessionInfo',
            );
            if (IOS_PARITY_UI) {
              Divider().color(this.palette.lineSubtle).margin({ left: 40 });
              this.SessionActionRow('activity', this.copy().tileRequests, '', false, 'requests');
              Divider().color(this.palette.lineSubtle).margin({ left: 40 });
              this.SessionActionRow('search', this.copy().rowFindInSession, '', false, 'findInSession');
            }
          }
          .width('100%')
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.lineSubtle });
        }
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 24 });
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .bindSheet($$this.addPanelOpen, this.AddPanelSheetBuilder, {
      onWillAppear: (): void => backSteps.notifyCover(),
      height: SheetSize.LARGE, showClose: false,
    });
  }
}

// MARK: - Shared Active Panel Content Renderer

@Component
export struct SessionWorkbenchPanelContent {
  @ObjectLink store: AppStore;
  @Prop target: WorkbenchPanelTarget;
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop projectPath: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onClose: () => void = () => {};
  onOpenSession?: (fullSessionId: string) => void;
  onHandoffToComposer?: (prompt: string) => void;
  onOpenPluginSettings?: (pluginId: string) => void;

  private resolvedHostId(): string {
    if (this.hostId.length > 0) {
      if (this.sessionId.includes('/') && !this.sessionId.startsWith(this.hostId + '/')) return '';
      return this.hostId;
    }
    const summary = this.sessionId.length > 0 ? this.store.findSession(this.sessionId) : undefined;
    if (summary !== undefined && summary.hostId.length > 0) return summary.hostId;
    return splitFullSession(this.sessionId)[0];
  }

  private resolvedFolder(): string {
    if (this.projectPath.length > 0) return this.projectPath;
    return sessionFolderOf(this.store.findSession(this.sessionId), panelThread(this.store, this.sessionId));
  }

  private handleReference(snippet: string): void {
    if (this.onHandoffToComposer !== undefined) {
      this.onHandoffToComposer(snippet);
      this.onClose();
    } else if (this.sessionId.length > 0) {
      this.store.setDraft(this.sessionId, snippet);
    }
  }

  build() {
    Column() {
      if (this.target.kind === 'files') {
        FilesPage({
          store: this.store,
          sessionId: this.sessionId,
          hostId: this.resolvedHostId(),
          projectPath: this.resolvedFolder(),
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          onMentionPath: (rel: string): void => this.handleReference(`@${rel} `),
        });
      } else if (this.target.kind === 'changes') {
        // A docked pane can stay open while the user selects another repository.
        ForEach([this.resolvedFolder()], (folder: string) => {
          ChangesPage({
            store: this.store,
            hostId: this.resolvedHostId(),
            projectPath: folder,
            palette: this.palette,
            language: this.strings.language,
            onHandoffToComposer: this.onHandoffToComposer,
          });
        }, (folder: string): string => JSON.stringify([this.resolvedHostId(), folder]));
      } else if (this.target.kind === 'terminal' || this.target.kind === 'devices') {
        SurfacesPage({
          store: this.store,
          hostId: this.resolvedHostId(),
          sessionId: this.sessionId,
          projectPath: this.resolvedFolder(),
          initialFocus: this.target.kind === 'devices' ? 'device' : 'terminal',
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          embedded: true,
          onReferenceInConversation: (snippet: string): void => this.handleReference(snippet),
        });
      } else if (this.target.kind === 'browser') {
        BrowserLivePage({
          store: this.store,
          hostId: this.resolvedHostId(),
          sessionId: this.sessionId,
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          embedded: true,
          onReferenceInConversation: (snippet: string): void => this.handleReference(snippet),
        });
      } else if (this.target.kind === 'computer') {
        ComputerLiveView({
          store: this.store,
          hostId: this.resolvedHostId(),
          sessionId: this.sessionId,
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          embedded: true,
        });
      } else if (this.target.kind === 'swarm') {
        SwarmPanelPage({
          store: this.store,
          sessionId: this.sessionId,
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          embedded: true,
          onOpenMemberSession: this.onOpenSession,
          onPrefillCoordinator: this.onHandoffToComposer,
        });
      } else if (this.target.kind === 'plugin') {
        PluginPanelPage({
          store: this.store,
          hostId: this.resolvedHostId(),
          pluginId: this.target.pluginId ?? '',
          viewId: this.target.viewId ?? '',
          initialTitle: this.target.title ?? '',
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          embedded: true,
          onOpenPluginSettings: this.onOpenPluginSettings,
        });
      } else if (this.target.kind === 'subSessions') {
        SubSessionsList({
          store: this.store,
          sessionId: this.sessionId,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          embedded: true,
          onSelectSession: (fullId: string): void => {
            this.onClose();
            this.onOpenSession?.(fullId);
          },
        })
          .width('100%')
          .height('100%')
          .backgroundColor(this.palette.desk);
      } else {
        SessionPanelSheet({
          store: this.store,
          panel: this.target.kind === 'board'
            ? 'board'
            : (this.target.kind === 'requests' ? 'requests' : 'artifacts'),
          sessionId: this.sessionId,
          hostIdOverride: this.resolvedHostId(),
          projectPathOverride: this.resolvedFolder(),
          embedded: true,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          onClose: this.onClose,
          onOpenSession: (fullId: string): void => { this.onOpenSession?.(fullId); },
          onHandoffToComposer: this.onHandoffToComposer,
        });
      }
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: - 13-Tile Workbench Sheet (Phone Modal Sheet)

@Component
export struct SessionWorkbenchSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop projectPath: string = '';
  @Prop sessionTitle: string = '';
  @Prop turnsCount: number = 0;
  @Prop @Watch('onInitialTargetChanged') initialTarget: WorkbenchPanelTarget | null = null;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onClose: () => void = () => {};
  onSelectPanel?: (target: WorkbenchPanelTarget) => void;
  onSessionAction?: (action: WorkbenchSessionAction) => void;
  onOpenSession?: (fullSessionId: string) => void;
  onHandoffToComposer?: (prompt: string) => void;
  onOpenPluginSettings?: (pluginId: string) => void;
  onOpenMarketplace?: () => void;

  @State private activeTarget: WorkbenchPanelTarget | null = null;

  aboutToAppear(): void {
    this.activeTarget = this.initialTarget;
  }

  onInitialTargetChanged(): void {
    this.activeTarget = this.initialTarget;
  }

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.strings.language);
  }

  private headerSubtitle(): string {
    if (this.sessionTitle.length > 0) return this.sessionTitle;
    const summary = this.sessionId.length > 0 ? this.store.findSession(this.sessionId) : undefined;
    if (summary !== undefined && summary.title.length > 0) return summary.title;
    if (this.projectPath.length > 0) {
      return this.projectPath.split(/[\\/]/).pop() ?? this.projectPath;
    }
    return this.copy().sessionFallback;
  }

  private activePanelSubtitle(): string {
    if (this.activeTarget === null) return this.headerSubtitle();
    if (this.activeTarget.kind === 'board' && this.sessionId.length > 0) {
      const copy = sessionStrings(this.strings.language);
      const agents = this.store.directSubagentsOf(this.sessionId);
      const waiting = agents.filter((s: SessionSummary): boolean => isSubSessionWaiting(s)).length;
      const runningAgents = agents.filter((s: SessionSummary): boolean => !isSubSessionWaiting(s) && isSubSessionRunning(s)).length;
      const runningTasks = (panelThread(this.store, this.sessionId)?.background ?? []).filter((t: BackgroundTask): boolean => t.status === 'running').length;
      const running = runningAgents + runningTasks;
      const parts: string[] = [];
      if (running > 0) parts.push(copy.runningCount.replace('{count}', String(running)));
      if (waiting > 0) parts.push(formatCount(waiting, copy.needsYouCount, copy.needYouCount));
      return parts.join(' · ');
    }
    if (this.activeTarget.kind === 'subSessions' && this.sessionId.length > 0) {
      const copy = sessionStrings(this.strings.language);
      const kids = this.store.subSessionsOf(this.sessionId);
      const waiting = kids.filter((s: SessionSummary): boolean => isSubSessionWaiting(s)).length;
      const running = kids.filter((s: SessionSummary): boolean => !isSubSessionWaiting(s) && isSubSessionRunning(s)).length;
      const parts: string[] = [];
      if (waiting > 0) parts.push(formatCount(waiting, copy.needsYouCount, copy.needYouCount));
      if (running > 0) parts.push(copy.runningCount.replace('{count}', String(running)));
      return parts.join(' · ');
    }
    return '';
  }

  build() {
    Column({ space: 0 }) {
      // Sheet navigation bar
      Row({ space: 10 }) {
        if (this.activeTarget !== null) {
          Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => { this.activeTarget = null; } }); }
            .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.strings.back)
            .onClick((): void => { this.activeTarget = null; });
        }

        Column({ space: 1 }) {
          Text(this.activeTarget !== null
            ? workbenchPanelTitle(this.activeTarget, this.copy())
            : this.copy().workbenchTitle)
            .fontSize(17)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.activePanelSubtitle().length > 0) {
            Text(this.activePanelSubtitle())
              .fontSize(12)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Row() { YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 }).accessibilityLevel('no-hide-descendants'); }
          .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.strings.nsClose)
          .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 16, right: 14, top: 14, bottom: 12 })
      .backgroundColor(this.palette.app)
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      if (this.activeTarget === null) {
        Column() {
          SessionWorkbenchGrid({
            store: this.store,
            hostId: this.hostId,
            sessionId: this.sessionId,
            projectPath: this.projectPath,
            palette: this.palette,
            strings: this.strings,
            isDark: this.isDark,
            turnsCount: this.turnsCount,
            onSelectPanel: (target: WorkbenchPanelTarget): void => {
              if (this.onSelectPanel !== undefined) {
                this.onSelectPanel(target);
              } else {
                this.activeTarget = target;
              }
            },
            onSessionAction: this.onSessionAction,
            onOpenMarketplace: this.onOpenMarketplace,
          });
        }.layoutWeight(1).width('100%');
      } else {
        Column() {
          SessionWorkbenchPanelContent({
            store: this.store,
            target: this.activeTarget,
            hostId: this.hostId,
            sessionId: this.sessionId,
            projectPath: this.projectPath,
            palette: this.palette,
            strings: this.strings,
            isDark: this.isDark,
            onClose: this.onClose,
            onOpenSession: this.onOpenSession,
            onHandoffToComposer: this.onHandoffToComposer,
            onOpenPluginSettings: this.onOpenPluginSettings,
          });
        }.layoutWeight(1).width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
