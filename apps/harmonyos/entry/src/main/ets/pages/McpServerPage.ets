// 5-tab MCP Server Inspector page (1:1 port of Kettu for iOS McpServerPage.swift & McpServerTabs.swift):
// Overview / Tools / Calls / Logs / Settings, plus real-time `market.*` subscriptions,
// McpToolReviewSheet, McpKeysSheet, and McpConnectSheet integration.

import { marketControls } from '../yuyu/YuyuMarketText';
import {
  activeMcpTerminalNames,
  compareMarketplaceVersions,
  parseCommunityStandings,
  parseMarketplaceMcpCatalog,
  formatMcpCommandLine,
  formatRelativeMcpCallTime,
  formatTerminalNameList,
  isMcpServerAlsoInTerminal,
  isUnsupportedTerminalSettingError,
  missingMcpInputs,
  mcpCheckFailure,
  mcpCheckSteps,
  mcpToolChangesCount,
  mcpToolChangesHeld,
  shownMcpCheck,
  splitMcpCommandLine,
} from '@yuyu/kit';
import type {
  CommunityListingDetail,
  MarketplaceDiscoverItem,
  McpAgentCost,
  McpCallRecord,
  McpCheck,
  McpCheckStep,
  McpConfigSource,
  McpInstanceInfo,
  McpLibraryServer,
  McpMarketConnection,
  McpServerInsight,
  McpServerLog,
  McpTerminalRow,
  McpToolChangesFull,
  McpToolInfo,
  SessionSummary,
} from '@yuyu/kit';
import { pasteboard } from '@kit.BasicServicesKit';
import { AgentBubble } from '../components/AgentMark';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  MarketItemTile,
  MarketRadioDot,
  MarketStatusPill,
  MarketWarnTag,
  StackedAgentMarks,
} from '../components/MarketplaceTiles';
import { McpConnectSheet, McpKeysSheet } from '../components/McpImportSheet';
import { McpTerminalSheet, McpTerminalSheetMode } from '../components/McpTerminalSheet';
import { McpToolReviewSheet } from '../components/McpToolReviewSheet';
import { TurnDots } from '../components/TurnDots';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { friendlyServiceErrorWords } from '../state/ErrorWords';
import type { HostWireEvent, LiveAgent } from '../state/LiveSessions';
import { mcpScopeReadable, mcpInstallServers, buildDetectSignInParams, parseDetectedSignIn, buildMcpStopInstanceParams, parseMarketWireEvent } from '../state/McpProtocol';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { mcpStrings, McpStrings } from '../theme/McpStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow } from '../components/BackStep';

type InspectorTab = 'overview' | 'agents' | 'tools' | 'calls' | 'logs' | 'settings';
type ToolFilter = 'all' | 'on' | 'off' | 'held';
type CallsRange = '1h' | '24h' | '7d' | '30d';
type RunMode = 'session' | 'folder' | 'all' | 'agent';

interface ScopeProject {
  path: string;
  name: string;
}

interface McpSettingsDraft {
  command: string;
  url: string;
  mode: RunMode;
  idle: string;
  start: string;
}

interface McpEditOptions {
  submitted?: McpSettingsDraft;
  verified?: McpLibraryServer;
  terminal?: boolean;
}

function settingsFields(s: McpLibraryServer): McpSettingsDraft {
  return {
    command: s.spec.type === 'stdio' ? formatMcpCommandLine(s.spec.command ?? '', s.spec.args) : '',
    url: s.spec.url ?? '',
    mode: s.run.mode,
    idle: String(s.run.idleMinutes),
    start: String(s.run.startSeconds),
  };
}

function conflicts(original: string, draft: string, latest: string): boolean {
  return draft !== original && latest !== original && latest !== draft;
}

interface McpSettingsChange {
  settings?: Object;
}

interface McpUpdateSource {
  listingId?: string;
  marketplace?: McpUpdateSource;
}

interface McpVersionRead {
  state: 'read' | 'gone' | 'failed';
  version?: string | null;
}

interface McpRefreshParams {
  refresh: boolean;
}

interface McpCatalogReply {
  error?: string;
  stale?: boolean;
  sections?: Object[];
  items?: Object[];
}

function comparableVersion(raw: string | null | undefined): string {
  const value = raw?.trim().replace(/^v/i, '').split('+')[0] ?? '';
  return /^\d+\.\d+\.\d+(-[\da-zA-Z.-]+)?$/.test(value) ? value : '';
}

function copyTextToPasteboard(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
  } catch {
    // Best-effort clipboard write.
  }
}

function cloneServer(s: McpLibraryServer): McpLibraryServer {
  return {
    id: s.id,
    name: s.name,
    title: s.title,
    source: s.source,
    version: s.version,
    site: s.site,
    spec: {
      type: s.spec.type,
      command: s.spec.command,
      args: s.spec.args.slice(),
      url: s.spec.url,
      transport: s.spec.transport,
      oauthFlow: s.spec.oauthFlow,
      headers: s.spec.headers.slice(),
      env: s.spec.env.slice(),
    },
    agents: s.agents === 'all' ? 'all' : s.agents.slice(),
    on: s.on,
    run: {
      mode: s.run.mode,
      idleMinutes: s.run.idleMinutes,
      startSeconds: s.run.startSeconds,
    },
    toolsOff: s.toolsOff.slice(),
    projects: s.projects !== undefined
      ? { mode: s.projects.mode, paths: s.projects.paths.slice() }
      : undefined,
    importedFrom: s.importedFrom.slice(),
    terminal: s.terminal,
    keyTargetVersion: s.keyTargetVersion,
    raw: s.raw,
  };
}

@Component
export struct McpServerPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('visibilityChanged') foreground: boolean = true;
  @Prop @Watch('visibilityChanged') locked: boolean = false;
  @ObjectLink store: AppStore;
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('targetChanged') serverId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onOpenSession: (fullId: string) => void = () => {};
  onViewInDiscover?: (serverId: string) => void;

  @State private tab: InspectorTab = 'overview';
  @State private loading: boolean = true;
  @State private loadFailed: boolean = false;
  @State private server: McpLibraryServer | null = null;
  @State private check: McpCheck | undefined = undefined;
  @State private connection: McpMarketConnection | undefined = undefined;
  @State private insight: McpServerInsight | null = null;
  @State private scopeExpanded: boolean = false;
  @State private instances: McpInstanceInfo[] = [];
  @State private instanceConnection: number = -1;
  @State private stopping: boolean = false;
  @State private toolChanges: McpToolChangesFull | null = null;
  @State private configuredKeys: string[] = [];
  @State private keysKnown: boolean = false;
  /** Saved keys the computer asks about before it uses them; not in configuredKeys. */
  @State private heldKeys: string[] = [];
  @State private terminalRows: McpTerminalRow[] = [];
  @State private lastCallAt: number = 0;
  @State private checking: boolean = false;
  @State private saving: boolean = false;
  @State private toggleRevision: number = 0;
  @State private errorText: string = '';

  // Tools tab state
  @State private toolQuery: string = '';
  @State private toolFilter: ToolFilter = 'all';

  // Calls tab state
  private callsGeneration: number = 0;
  @State private callsReadFailed: boolean = false;
  @State private callsLoading: boolean = false;
  @State private calls: McpCallRecord[] = [];
  @State private callsQuery: string = '';
  @State private callsFailedOnly: boolean = false;
  @State private callsRange: CallsRange = '24h';
  @State private expandedCallKey: string = '';

  // Logs tab state
  @State private logsLoading: boolean = false;
  @State private logs: McpServerLog[] = [];
  @State private selectedLogInstance: string = '';

  // Each edited field keeps the value the user started from, even across a refresh.
  private draftBase: McpSettingsDraft | null = null;
  @State private editUrl: string = '';
  @State private editCommand: string = '';
  @State private editRunMode: RunMode = 'session';
  @State private editIdleMinutes: string = '10';
  @State private editStartSeconds: string = '30';
  @State private confirmRemove: boolean = false;

  // Sub-sheets
  @State private reviewSheetOpen: boolean = false;
  @State private keysSheetOpen: boolean = false;
  private loadGeneration: number = 0;
  private targetGeneration: number = 0;
  @State private detection: string = '';
  @State private confirmingFlow: boolean = false;
  @State private detectionKey: string = '';
  @State private connectSheetOpen: boolean = false;
  @State private terminalSheetOpen: boolean = false;
  @State private terminalSheetTarget: string = '';
  @State private terminalSheetMode: McpTerminalSheetMode = 'manage';
  @State private terminalToggleRevision: number = 0;
  @State private uninstallConfirmOpen: boolean = false;

  private unsubEvents: HostEventUnsubscribe | null = null;
  private unsubConnection: HostEventUnsubscribe | null = null;
  private runtimeConnection: number = -1;
  private runtimeTimer: number = -1;
  private insightRevision: number = 0;
  private settingsRevision: number = 0;
  private keysRevision: number = 0;
  private instanceRevision: number = 0;
  private alive: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.unsubEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId || !this.runtimeCurrent(this.loadGeneration)) return;
      if (ev.type === 'market.terminalChanged' || ev.type === 'settings.changed') {
        void this.refreshTerminalRows();
      }
      if (ev.type === 'settings.changed') {
        this.settingsChanged((ev.raw as McpSettingsChange).settings ?? null);
        return;
      }
      const parsed = parseMarketWireEvent(ev.type, ev.raw);
      if (parsed === null) return;
      if (parsed.kind === 'market.mcpCheckChanged' && parsed.serverId === this.serverId) {
        this.check = parsed.check;
        this.checking = parsed.check?.state === 'checking';
        if (parsed.check?.state === 'connected') void this.refreshInsights();
      } else if (parsed.kind === 'market.mcpToolsChanged' && parsed.serverId === this.serverId) {
        this.toolChanges = parsed.toolChanges ?? null;
        void this.refreshInsights();
      } else if (parsed.kind === 'market.connectionChanged' && parsed.serverId === this.serverId) {
        this.connection = parsed.connection;
      } else if (parsed.kind === 'market.keysChanged') {
        void this.refreshKeys();
      }
    });
    this.unsubConnection = this.store.onHostConnectionChange((host: string): void => {
      if (host && host !== this.hostId) return;
      const active = this.store.hostOnline(this.hostId) ? this.store.hostConnectionGeneration(this.hostId) : -1;
      if (active !== this.runtimeConnection) this.visibilityChanged();
    });
    void this.loadAll();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.cancelRuntimeTimer();
    this.unsubConnection?.();
    this.unsubConnection = null;
    this.callsGeneration++;
    this.loadGeneration++;
    this.resetSignIn();
    if (this.unsubEvents !== null) {
      this.unsubEvents();
      this.unsubEvents = null;
    }
  }

  private cancelRuntimeTimer(): void {
    if (this.runtimeTimer >= 0) clearTimeout(this.runtimeTimer);
    this.runtimeTimer = -1;
  }

  private settingsChanged(settings: Object | null): void {
    const list = mcpInstallServers(settings);
    if (!list) {
      this.settingsRevision++;
      this.forgetKeys();
      this.loadFailed = true;
      return;
    }
    const found = list.find((item: McpLibraryServer): boolean => item.id === this.serverId) ?? null;
    if (this.server && found && !this.loadFailed && !this.loading &&
      JSON.stringify(this.server.raw) === JSON.stringify(found.raw) &&
      this.server.keyTargetVersion === found.keyTargetVersion) return;
    this.settingsRevision++;
    // A save can emit its own settings event before its reply. Reconcile it on completion.
    if (this.saving) {
      this.forgetKeys();
      return;
    }
    this.displayServer(found);
    if (!found) {
      this.forgetKeys();
      return;
    }
    void this.refreshKeys();
    if (this.tab === 'calls') void this.loadCalls();
  }

  private async refreshSavedServer(): Promise<void> {
    const generation = this.loadGeneration;
    const revision = this.settingsRevision;
    const servers = await this.readLibrary(this.hostId).catch((): McpLibraryServer[] | null => null);
    if (!this.runtimeCurrent(generation) || revision !== this.settingsRevision || this.saving) return;
    if (!servers) {
      this.loadFailed = true;
      return;
    }
    const found = servers.find((item: McpLibraryServer): boolean => item.id === this.serverId) ?? null;
    this.displayServer(found);
    if (found) void this.refreshKeys();
  }

  private forgetKeys(): void {
    this.keysRevision++;
    this.keysKnown = false;
    this.configuredKeys = [];
    this.heldKeys = [];
  }

  private visibilityChanged(): void {
    this.forgetKeys();
    if (!this.alive) return;
    this.cancelRuntimeTimer();
    this.loadGeneration++;
    this.callsGeneration++;
    this.runtimeConnection = -1;
    this.instanceConnection = -1;
    this.checking = false;
    if (this.foreground && !this.locked) void this.loadAll();
  }

  private runtimeCurrent(generation: number): boolean {
    return this.alive && this.foreground && !this.locked && generation === this.loadGeneration &&
      this.runtimeConnection >= 0 && this.store.hostOnline(this.hostId) &&
      this.store.hostConnectionGeneration(this.hostId) === this.runtimeConnection;
  }

  private scheduleRuntime(generation: number): void {
    if (!this.unsubConnection || !this.runtimeCurrent(generation) || !this.server || this.loadFailed) return;
    this.runtimeTimer = setTimeout((): void => {
      this.runtimeTimer = -1;
      if (!this.runtimeCurrent(generation) || !this.server) return;
      // Start the next delay only when both reads are done, even on a slow link.
      void Promise.all([this.refreshInsights(), this.refreshInstances()])
        .then((): void => this.scheduleRuntime(generation));
    }, 5000);
  }

  private async refreshInstances(): Promise<void> {
    if (this.stopping || this.server?.spec.type !== 'stdio') return;
    const generation = this.loadGeneration;
    const revision = ++this.instanceRevision;
    const current = (): boolean => this.runtimeCurrent(generation) && revision === this.instanceRevision;
    try {
      const list = await this.store.fetchMcpInstances(this.hostId, this.serverId);
      if (!current()) return;
      this.instances = list;
      this.instanceConnection = this.runtimeConnection;
    } catch {
      if (current()) this.instanceConnection = -1;
    }
  }

  private ms(): McpStrings {
    return mcpStrings(this.strings.language);
  }

  private mks(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private hostName(): string {
    const h = this.store.hostById(this.hostId);
    return h !== undefined ? h.name : (this.strings.language === 'zh-CN' ? '电脑' : 'computer');
  }

  private hostAgents(): LiveAgent[] {
    return this.store.hostAgentsByHost[this.hostId] ?? [];
  }

  private agentName(id: string): string {
    return this.hostAgents().find((agent: LiveAgent): boolean => agent.id === id)?.name || id;
  }

  private agentCost(cost: McpAgentCost): string {
    const words = marketControls(this.strings.language);
    if (cost.carry === 'gateway') return words.mcpGateway;
    const tokens = this.ms().tokensPerTurn.replace('{n}', String(cost.tokens));
    return cost.carry === 'names' ? `${words.mcpNamesOnly} · ${tokens}` : tokens;
  }

  private hostAgentIds(): string[] {
    const list = this.hostAgents();
    const out: string[] = [];
    for (let i = 0; i < list.length; i++) out.push(list[i].id);
    return out;
  }

  private isDark(): boolean {
    return this.palette.app === DARK_PALETTE.app;
  }

  private syncSettingsDraft(s: McpLibraryServer, submitted?: McpSettingsDraft): void {
    const next = settingsFields(s);
    // A field first touched while another was saving was never submitted.
    // Keep comparing it with what was visible when the user started typing.
    const seen = this.draftBase;
    const base = submitted ?? seen;
    if (!base || this.editCommand === base.command) this.editCommand = next.command;
    else if (base.command === seen?.command) next.command = base.command;
    if (!base || this.editUrl === base.url) this.editUrl = next.url;
    else if (base.url === seen?.url) next.url = base.url;
    if (!base || this.editRunMode === base.mode) this.editRunMode = next.mode;
    else if (base.mode === seen?.mode) next.mode = base.mode;
    if (!base || this.editIdleMinutes === base.idle) this.editIdleMinutes = next.idle;
    else if (base.idle === seen?.idle) next.idle = base.idle;
    if (!base || this.editStartSeconds === base.start) this.editStartSeconds = next.start;
    else if (base.start === seen?.start) next.start = base.start;
    this.draftBase = next;
  }

  private displayServer(server: McpLibraryServer | null, submitted?: McpSettingsDraft): void {
    if (!server || server.spec.url !== this.server?.spec.url || server.spec.type !== this.server?.spec.type) {
      this.resetSignIn();
      this.saving = false;
    }
    if (this.tab === 'logs' && server?.spec.type !== 'stdio') this.tab = 'overview';
    this.server = server;
    this.loadFailed = false;
    if (server) this.syncSettingsDraft(server, submitted);
    else {
      this.keysSheetOpen = false;
      this.draftBase = null;
    }
  }

  private targetChanged(): void {
    this.forgetKeys();
    this.cancelRuntimeTimer();
    const generation = ++this.loadGeneration;
    this.runtimeConnection = -1;
    this.insight = null;
    this.checking = false;
    this.scopeExpanded = false;
    this.instanceConnection = -1;
    this.instances = [];
    this.stopping = false;
    this.draftBase = null;
    this.callsGeneration++;
    this.calls = [];
    this.callsReadFailed = false;
    this.callsLoading = false;
    this.expandedCallKey = '';
    this.resetSignIn();
    this.keysSheetOpen = false;
    this.server = null;
    this.check = undefined;
    this.connection = undefined;
    this.saving = false;
    // Host and server props can arrive in separate callbacks during the same render.
    void Promise.resolve().then((): void => {
      if (this.alive && generation === this.loadGeneration) void this.loadAll();
    });
  }

  private resetSignIn(): void {
    this.targetGeneration++;
    this.checkingUpdates = false;
    this.confirmingFlow = false;
    this.detection = '';
    this.detectionKey = '';
    this.connectSheetOpen = false;
  }

  private async readLibrary(host: string): Promise<McpLibraryServer[] | null> {
    return mcpInstallServers(await this.store.requestHost(host, 'settings.get', null));
  }

  private async loadAll(): Promise<void> {
    if (!this.alive || !this.foreground || this.locked) return;
    this.cancelRuntimeTimer();
    const generation = ++this.loadGeneration;
    this.loadFailed = false;
    this.errorText = '';
    if (!this.hostId || !this.serverId || !this.store.hostOnline(this.hostId)) {
      this.loadFailed = true;
      this.loading = false;
      return;
    }
    this.loading = true;
    const previous = this.server;
    const settingsRevision = this.settingsRevision;
    const previousCheck = this.check;
    const previousConnection = this.connection;
    const previousTools = this.toolChanges;
    const insightRevision = ++this.insightRevision;
    const keysRevision = ++this.keysRevision;
    const connection = this.store.hostConnectionGeneration(this.hostId);
    this.runtimeConnection = connection;
    try {
      const results = await Promise.all([
        this.readLibrary(this.hostId),
        this.store.fetchMcpChecks(this.hostId).catch((): Record<string, McpCheck> => ({})),
        this.store.fetchMcpConnections(this.hostId).catch((): Record<string, McpMarketConnection> => ({})),
        this.store.fetchMcpInsights(this.hostId, this.serverId).catch((): McpServerInsight[] => []),
        this.store.fetchMcpInstances(this.hostId, this.serverId).catch((): McpInstanceInfo[] | null => null),
        this.store.fetchMcpToolChanges(this.hostId).catch((): McpToolChangesFull[] => []),
        this.store.fetchMcpKeys(this.hostId).catch((): Record<string, string[]> | null => null),
        this.store.fetchMcpTerminalRows(this.hostId).catch((): McpTerminalRow[] => []),
        this.store.fetchMcpCalls(this.hostId, this.serverId, false, Date.now() - 7 * 24 * 3600 * 1000, '')
          .catch((): McpCallRecord[] => []),
        this.store.fetchMcpHeldKeys(this.hostId).catch((): Record<string, string[]> | null => null),
      ]);
      if (!this.runtimeCurrent(generation)) return;
      const changed = previous !== this.server || this.saving || settingsRevision !== this.settingsRevision;
      if (!changed) {
        const servers = results[0];
        if (!servers) {
          this.loadFailed = true;
          return;
        }
        const found = servers.find((s: McpLibraryServer): boolean => s.id === this.serverId) ?? null;
        this.displayServer(found);
        if (found && this.tab === 'calls') void this.loadCalls();
      } else if (!this.server) return;
      // A check or sign-in event can arrive while the initial reads are in flight.
      if (this.check === previousCheck) {
        this.check = results[1][this.serverId];
        this.checking = this.check?.state === 'checking';
      }
      if (this.connection === previousConnection) this.connection = results[2][this.serverId];
      if (insightRevision === this.insightRevision) {
        this.insight = results[3].find(item => item.serverId === this.serverId) ?? null;
      }
      this.instanceConnection = results[4] === null ? -1 : connection;
      this.instances = results[4] ?? [];
      if (this.toolChanges === previousTools) {
        this.toolChanges = results[5].find((c: McpToolChangesFull): boolean => c.serverId === this.serverId) ?? null;
      }
      if (keysRevision === this.keysRevision) {
        this.keysKnown = results[6] !== null;
        this.configuredKeys = results[6]?.[this.serverId] ?? [];
        this.heldKeys = results[9]?.[this.serverId] ?? [];
      }
      this.terminalRows = results[7];
      const recentCalls = results[8];
      let latest = 0;
      for (let i = 0; i < recentCalls.length; i++) {
        if (recentCalls[i].at > latest) latest = recentCalls[i].at;
      }
      this.lastCallAt = latest;
    } catch {
      if (this.runtimeCurrent(generation) && previous === this.server && settingsRevision === this.settingsRevision) {
        this.loadFailed = true;
      }
    } finally {
      if (this.alive && generation === this.loadGeneration) {
        this.loading = false;
        this.scheduleRuntime(generation);
      }
    }
  }

  private async refreshInsights(): Promise<void> {
    const generation = this.loadGeneration;
    const revision = ++this.insightRevision;
    try {
      const list = await this.store.fetchMcpInsights(this.hostId, this.serverId);
      if (this.runtimeCurrent(generation) && revision === this.insightRevision) {
        this.insight = list.find(item => item.serverId === this.serverId) ?? null;
      }
    } catch {
      // Ignore transient refresh failure.
    }
  }

  private async refreshKeys(): Promise<void> {
    const generation = this.loadGeneration;
    this.forgetKeys();
    const revision = this.keysRevision;
    const current = (): boolean => this.runtimeCurrent(generation) && revision === this.keysRevision;
    const map = await this.store.fetchMcpKeys(this.hostId).catch((): Record<string, string[]> | null => null);
    if (!current()) return;
    this.keysKnown = map !== null;
    this.configuredKeys = map?.[this.serverId] ?? [];
    const held = await this.store.fetchMcpHeldKeys(this.hostId).catch((): Record<string, string[]> | null => null);
    if (current()) this.heldKeys = held?.[this.serverId] ?? [];
  }

  private async refreshTerminalRows(): Promise<void> {
    try {
      const rows = await this.store.fetchMcpTerminalRows(this.hostId);
      if (this.alive) this.terminalRows = rows;
    } catch {
      // Ignore transient refresh failure.
    }
  }

  private async runCheck(): Promise<void> {
    const generation = this.loadGeneration;
    if (this.checking || !this.runtimeCurrent(generation)) return;
    const previous = this.check;
    this.checking = true;
    try {
      // Newer hosts acknowledge immediately and publish progress and timings as events.
      const res = await this.store.checkMcp(this.hostId, this.serverId);
      if (!this.runtimeCurrent(generation) || this.check !== previous) return;
      if (res !== null) this.check = res;
      await this.refreshInsights();
    } catch (err) {
      if (this.runtimeCurrent(generation)) this.errorText = friendlyServiceErrorWords(err, this.strings.language, 'mcp');
    } finally {
      if (this.runtimeCurrent(generation)) this.checking = this.check?.state === 'checking';
    }
  }

  private async loadCalls(): Promise<void> {
    const generation = ++this.callsGeneration;
    const host = this.hostId;
    const id = this.serverId;
    const failed = this.callsFailedOnly;
    const range = this.callsRange;
    const query = this.callsQuery;
    const current = (): boolean => this.alive && generation === this.callsGeneration &&
      host === this.hostId && id === this.serverId && failed === this.callsFailedOnly &&
      range === this.callsRange && query === this.callsQuery;
    this.callsLoading = true;
    this.callsReadFailed = false;
    this.expandedCallKey = '';
    this.calls = [];
    try {
      const days = range === '30d' ? 30 : (range === '7d' ? 7 : 1);
      const spanMs = (range === '1h' ? 1 : days * 24) * 3600 * 1000;
      const list = await this.store.fetchMcpCalls(host, id, failed, Date.now() - spanMs, query);
      if (current()) {
        this.calls = list.filter(call => !call.serverId || call.serverId === id)
          .sort((a: McpCallRecord, b: McpCallRecord): number => b.at - a.at);
      }
    } catch {
      if (current()) this.callsReadFailed = true;
    } finally {
      if (current()) this.callsLoading = false;
    }
  }

  private async loadLogs(): Promise<void> {
    this.logsLoading = true;
    try {
      const list = await this.store.fetchMcpLogs(this.hostId, this.serverId);
      if (!this.alive) return;
      this.logs = list;
      if (list.length > 0 && !list.some((l: McpServerLog): boolean => l.instance === this.selectedLogInstance)) {
        this.selectedLogInstance = list[0].instance;
      }
    } catch (err) {
      if (this.alive) this.errorText = friendlyServiceErrorWords(err, this.strings.language, 'mcp');
    } finally {
      if (this.alive) this.logsLoading = false;
    }
  }

  private async saveServerMutation(
    edit: (next: McpLibraryServer) => boolean,
    options: McpEditOptions = {},
  ): Promise<boolean> {
    if (!this.server || this.saving) return false;
    const settingsRevision = this.settingsRevision;
    const host = this.hostId;
    const id = this.serverId;
    const generation = this.targetGeneration;
    const current = (): boolean => this.alive && generation === this.targetGeneration &&
      host === this.hostId && id === this.serverId;
    this.saving = true;
    this.errorText = '';
    try {
      // Sign-in already checked the endpoint and flow against a fresh settings read.
      const submitted = options.submitted;
      let latest = options.verified;
      if (!latest) {
        const servers = await this.readLibrary(host).catch((): McpLibraryServer[] | null => null);
        if (!current()) return false;
        if (!servers) {
          this.errorText = yuyuUiCopy(this.strings.language).saveFailed + ' · ' + marketControls(this.strings.language).serverChanged;
          this.toggleRevision++;
          return false;
        }
        latest = servers.find((s: McpLibraryServer): boolean => s.id === id);
        if (!latest) {
          this.displayServer(null);
          return false;
        }
      }
      let next = cloneServer(latest);
      if (!edit(next)) {
        this.displayServer(latest);
        // Only acknowledge values that were submitted and are still in the form.
        const base = this.draftBase;
        if (submitted && base) {
          const fields = settingsFields(latest);
          if (this.editCommand === submitted.command) base.command = fields.command;
          if (this.editUrl === submitted.url) base.url = fields.url;
          if (this.editRunMode === submitted.mode) base.mode = fields.mode;
          if (this.editIdleMinutes === submitted.idle) base.idle = fields.idle;
          if (this.editStartSeconds === submitted.start) base.start = fields.start;
        }
        this.errorText = marketControls(this.strings.language).restoreChanged;
        this.toggleRevision++;
        return false;
      }
      await this.store.putMcpLibraryServers(host, [next], (fresh: McpLibraryServer): boolean => {
        if (!current() || !edit(fresh)) return false;
        next = fresh;
        return true;
      });
      if (!current()) return false;
      // A local address or command edit cannot reuse the previous target version.
      const local = id.startsWith('local-mcpb:');
      if (submitted && (local || (latest.keyTargetVersion !== undefined &&
        (settingsFields(latest).command !== submitted.command || settingsFields(latest).url !== submitted.url)))) {
        const saved = await this.readLibrary(host);
        if (!current()) return false;
        if (!saved) {
          this.loadFailed = true;
          return false;
        }
        const actual = saved.find((server: McpLibraryServer): boolean => server.id === id) ?? null;
        if (local && (!actual || JSON.stringify(settingsFields(actual)) !== JSON.stringify(settingsFields(next)))) {
          this.errorText = marketControls(this.strings.language).restoreChanged;
          return false;
        }
        this.displayServer(actual, submitted);
      } else {
        this.displayServer(next, submitted);
      }
      if (submitted) this.store.showToast(this.ms().serverSaved);
      return true;
    } catch (err) {
      if (current()) {
        const msg = err instanceof Error ? err.message : String(err);
        if (options.terminal && isUnsupportedTerminalSettingError(msg)) {
          this.errorText = this.mks().installedTerminalUnsupportedHost.replace('{host}', this.hostName());
          this.store.showToast(this.errorText, '', undefined, 'alert');
        } else {
          this.errorText = friendlyServiceErrorWords(err, this.strings.language, 'mcp');
        }
        this.toggleRevision++;
      }
      return false;
    } finally {
      if (current()) {
        this.saving = false;
        if (settingsRevision !== this.settingsRevision) void this.refreshSavedServer();
      }
    }
  }

  private toggleServerOn(isOn: boolean): void {
    if (!this.server || this.saving || this.server.on === isOn) return;
    void this.saveServerMutation((next: McpLibraryServer): boolean => {
      next.on = isOn;
      return true;
    });
  }

  private activeTerminalNames(): string[] {
    return activeMcpTerminalNames(this.terminalRows);
  }

  private hasTerminalTakeover(): boolean {
    return this.activeTerminalNames().length > 0;
  }

  private terminalDriftTotal(): number {
    let total = 0;
    for (let i = 0; i < this.terminalRows.length; i++) {
      total += this.terminalRows[i].changed;
    }
    return total;
  }

  private alsoInTerminalChecked(): boolean {
    return this.server !== null && isMcpServerAlsoInTerminal(this.terminalRows, this.server);
  }

  private openTerminalManager(): void {
    this.terminalSheetTarget = '';
    this.terminalSheetMode = 'manage';
    this.terminalSheetOpen = true;
  }

  private async toggleAlsoInTerminal(nextOn: boolean): Promise<void> {
    if (!this.server || this.saving) {
      this.terminalToggleRevision++;
      return;
    }
    const manage = !this.hasTerminalTakeover();
    if (manage && (!nextOn || this.server.terminal !== false)) {
      if (nextOn) this.openTerminalManager();
      this.terminalToggleRevision++;
      return;
    }
    const generation = this.targetGeneration;
    const saved = await this.saveServerMutation((next: McpLibraryServer): boolean => {
      next.terminal = nextOn;
      return true;
    }, { terminal: true });
    if (!this.alive || generation !== this.targetGeneration) return;
    if (saved && manage) this.openTerminalManager();
    if (!saved || manage) this.terminalToggleRevision++;
  }

  private toolEnabled(name: string): boolean {
    return this.server !== null && !this.server.toolsOff.includes(name);
  }

  private toolKey(tool: McpToolInfo): string {
    return JSON.stringify([tool.name, tool.summary, String(tool.held), String(this.toolEnabled(tool.name)), String(this.toggleRevision)]);
  }

  private toggleTool(toolName: string, isOn: boolean): void {
    if (!this.server || this.saving || this.toolEnabled(toolName) === isOn) return;
    void this.saveServerMutation((next: McpLibraryServer): boolean => {
      const idx = next.toolsOff.indexOf(toolName);
      if (isOn && idx >= 0) next.toolsOff.splice(idx, 1);
      if (!isOn && idx < 0) next.toolsOff.push(toolName);
      return true;
    });
  }

  private isAgentEnabled(agentId: string): boolean {
    if (this.server === null) return false;
    if (this.server.agents === 'all') return true;
    return this.server.agents.indexOf(agentId) >= 0;
  }

  private setAgentsMode(all: boolean): void {
    if (!this.server || this.saving || (this.server.agents === 'all') === all) return;
    const before = this.server.agents;
    const ids = this.hostAgentIds();
    void this.saveServerMutation((next: McpLibraryServer): boolean => {
      if (JSON.stringify(before) !== JSON.stringify(next.agents)) return false;
      next.agents = all ? 'all' : ids;
      return true;
    });
  }

  private toggleAgent(agentId: string): void {
    if (!this.server || this.saving || this.server.agents === 'all') return;
    const enable = !this.isAgentEnabled(agentId);
    if (!enable && this.server.agents.length === 1) return;
    void this.saveServerMutation((next: McpLibraryServer): boolean => {
      if (next.agents === 'all') return false;
      const index = next.agents.indexOf(agentId);
      if (enable && index < 0) next.agents.push(agentId);
      if (!enable && index >= 0) next.agents.splice(index, 1);
      return next.agents.length > 0;
    });
  }

  private saveSettingsForm(): void {
    if (!this.server || this.saving || !this.draftBase) return;
    const base = this.draftBase;
    const draft: McpSettingsDraft = {
      command: this.editCommand, url: this.editUrl, mode: this.editRunMode,
      idle: this.editIdleMinutes, start: this.editStartSeconds,
    };
    if (draft.command === base.command && draft.url === base.url && draft.mode === base.mode &&
      draft.idle === base.idle && draft.start === base.start) return;
    const command: string[] | null = draft.command !== base.command ? splitMcpCommandLine(draft.command.trim()) : [];
    if (!command || (draft.command !== base.command && !command.length)) {
      this.errorText = this.ms().invalidCommandLine;
      return;
    }
    void this.saveServerMutation((next: McpLibraryServer): boolean => {
      const latest = settingsFields(next);
      if (conflicts(base.command, draft.command, latest.command) ||
        conflicts(base.url, draft.url, latest.url) || conflicts(base.mode, draft.mode, latest.mode) ||
        conflicts(base.idle, draft.idle, latest.idle) || conflicts(base.start, draft.start, latest.start)) return false;
      if (command.length) {
        if (next.spec.type !== 'stdio') return false;
        next.spec.command = command[0];
        next.spec.args = command.slice(1);
      }
      if (draft.url !== base.url) {
        if (next.spec.type === 'stdio') return false;
        next.spec.url = draft.url.trim();
      }
      if (draft.mode !== base.mode) next.run.mode = draft.mode;
      if (draft.idle !== base.idle) {
        const idle = parseInt(draft.idle, 10);
        next.run.idleMinutes = Number.isFinite(idle) && idle >= 1 ? idle : 10;
      }
      if (draft.start !== base.start) {
        const start = parseInt(draft.start, 10);
        next.run.startSeconds = Number.isFinite(start) && start >= 5 ? start : 30;
      }
      return true;
    }, { submitted: draft });
  }

  private instancesCurrent(): boolean {
    return this.instanceConnection >= 0 && this.store.hostOnline(this.hostId) &&
      this.store.hostConnectionGeneration(this.hostId) === this.instanceConnection;
  }

  private async stopInstance(instance: McpInstanceInfo): Promise<void> {
    const generation = this.loadGeneration;
    const current = (): boolean => this.alive && generation === this.loadGeneration &&
      this.instancesCurrent() && this.server?.spec.type === 'stdio' && this.server.id === this.serverId &&
      this.instances.some(item => item.id === instance.id && item.running && item.startedAt === instance.startedAt);
    if (this.stopping || this.loading || this.saving || this.loadFailed || !current()) return;
    this.stopping = true;
    this.instanceRevision++;
    try {
      const allowed = this.store.hostWriteGuard(this.hostId);
      const canSend = (): boolean => current() && allowed();
      if (!canSend()) return;
      // Older computers only accept the instance id. Refresh it before sending on the same connection.
      const latest = await this.store.fetchMcpInstances(this.hostId, this.serverId);
      if (!canSend()) return;
      this.instances = latest;
      if (!canSend()) return;
      await this.store.requestHost(this.hostId, 'market.mcpStop',
        buildMcpStopInstanceParams(instance.id, this.serverId, instance.startedAt), undefined, canSend, 'noReplay');
      if (!current()) return;
      const list = await this.store.fetchMcpInstances(this.hostId, this.serverId);
      if (current()) this.instances = list;
    } catch (err) {
      if (current()) {
        this.instanceConnection = -1;
        this.errorText = friendlyServiceErrorWords(err, this.strings.language, 'mcp');
      }
    } finally {
      this.stopping = false;
    }
  }

  private async disconnectOAuth(): Promise<void> {
    try {
      await this.store.disconnectMcp(this.hostId, this.serverId);
      const map = await this.store.fetchMcpConnections(this.hostId);
      if (this.alive) this.connection = map[this.serverId];
    } catch (err) {
      if (this.alive) this.errorText = friendlyServiceErrorWords(err, this.strings.language, 'mcp');
    }
  }

  private async removeServer(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await this.store.removeMcpLibraryServer(this.hostId, this.serverId);
      this.store.showToast(this.ms().serverRemoved);
      this.onBack();
    } catch (err) {
      if (this.alive) this.errorText = friendlyServiceErrorWords(err, this.strings.language, 'mcp');
    } finally {
      if (this.alive) this.saving = false;
    }
  }

  private signInKey(): string {
    const server = this.server;
    if (!server || server.id !== this.serverId || server.spec.type === 'stdio' || !server.spec.url?.trim()) return '';
    return JSON.stringify([this.hostId, this.serverId, server.spec.url]);
  }

  private signInFlow(): 'browser' | 'device' | undefined {
    const key = this.signInKey();
    if (!key) return undefined;
    if (this.server?.spec.oauthFlow) return this.server.spec.oauthFlow;
    if (key !== this.detectionKey) return undefined;
    return this.detection === 'browser' || this.detection === 'device' ? this.detection : undefined;
  }

  private async signInAction(): Promise<void> {
    const key = this.signInKey();
    const url = this.server?.spec.url;
    if (!key || !url || !this.server || this.saving || this.confirmingFlow || (this.detectionKey === key && this.detection === 'checking')) return;
    const generation = this.targetGeneration;
    const current = (): boolean => this.alive && generation === this.targetGeneration && key === this.signInKey();
    const flow = this.signInFlow();
    if (!flow) {
      this.detectionKey = key;
      this.detection = 'checking';
      try {
        const reply = await this.store.requestHost(this.hostId, 'market.detectSignIn', buildDetectSignInParams(url));
        if (current()) this.detection = parseDetectedSignIn(reply);
      } catch {
        if (current()) this.detection = 'failed';
      }
      return;
    }
    if (!this.server.spec.oauthFlow) {
      this.confirmingFlow = true;
      try {
        const servers = await this.store.fetchMcpLibraryServers(this.hostId);
        if (!current()) return;
        const latest = servers.find((s: McpLibraryServer): boolean => s.id === this.serverId);
        if (!latest || latest.spec.url !== url || latest.spec.type !== this.server.spec.type ||
          (latest.spec.oauthFlow && latest.spec.oauthFlow !== flow)) {
          this.resetSignIn();
          void this.loadAll();
          return;
        }
        if (!await this.saveServerMutation((next: McpLibraryServer): boolean => {
          if (next.spec.url !== url || next.spec.type !== latest.spec.type ||
            (next.spec.oauthFlow && next.spec.oauthFlow !== flow)) return false;
          next.spec.oauthFlow = flow;
          return true;
        }, { verified: latest })) return;
      } catch {
        if (current()) this.detection = 'failed';
        return;
      } finally {
        if (generation === this.targetGeneration) this.confirmingFlow = false;
      }
    }
    if (current() && this.server.spec.oauthFlow === flow) this.connectSheetOpen = true;
  }

  private effectiveCheck(): McpCheck | undefined {
    const hasOAuth = this.signInFlow() !== undefined;
    return shownMcpCheck(this.check, hasOAuth, this.connection);
  }

  /** Its saved keys wait to be confirmed on the computer. */
  private waitsForKeys(): boolean {
    return this.effectiveCheck()?.held === true;
  }

  private checkStatusText(): string {
    const c = this.effectiveCheck();
    if (c?.held === true) return yuyuUiCopy(this.strings.language).mcpKeysHeld;
    if (this.connection?.state === 'error' && this.connection.message) return this.connection.message;
    if (c === undefined) return '—';
    if (c.state === 'checking') return this.ms().checking;
    if (c.state === 'connected') return this.ms().connectedTools.replace('{n}', String(c.tools ?? 0));
    if (c.state === 'needs-sign-in') return this.ms().needsSignIn;
    if (c.state === 'project-only') return this.ms().projectOnly;
    return mcpCheckFailure(c, this.server?.spec.command, this.server?.spec.url, this.strings.language);
  }

  private checkStatusColor(): string {
    const c = this.effectiveCheck();
    if (c === undefined) return this.palette.ink3;
    if (c.state === 'connected') return this.palette.success;
    if (c.state === 'needs-sign-in' || c.held === true) return this.palette.warning;
    if (c.state === 'error') return this.palette.danger;
    return this.palette.ink3;
  }

  private filteredTools(): McpToolInfo[] {
    const list = this.insight?.tools ?? [];
    const q = this.toolQuery.trim().toLowerCase();
    const out: McpToolInfo[] = [];
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const isOff = this.server !== null ? this.server.toolsOff.indexOf(t.name) >= 0 : t.off;
      const isHeld = t.held === true;
      if (this.toolFilter === 'on' && (isOff || isHeld)) continue;
      if (this.toolFilter === 'off' && !isOff) continue;
      if (this.toolFilter === 'held' && !isHeld) continue;
      if (q.length > 0 && !t.name.toLowerCase().includes(q) && !t.summary.toLowerCase().includes(q)) continue;
      out.push(t);
    }
    return out;
  }

  private currentLog(): McpServerLog | undefined {
    for (let i = 0; i < this.logs.length; i++) {
      if (this.logs[i].instance === this.selectedLogInstance) return this.logs[i];
    }
    return this.logs[0];
  }

  private tabLabel(t: InspectorTab): string {
    if (t === 'overview') return this.ms().tabOverview;
    if (t === 'agents') return this.mks().installSheetWhoCanUse;
    if (t === 'tools') return this.ms().tabTools;
    if (t === 'calls') return this.ms().tabCalls;
    if (t === 'logs') return this.ms().tabLogs;
    return this.ms().tabSettings;
  }

  private selectTab(next: InspectorTab): void {
    this.tab = next;
    if (next === 'calls') void this.loadCalls();
    else if (next === 'logs') void this.loadLogs();
  }

  @Builder
  private ReviewSheetBuilder() {
    McpToolReviewSheet({
      store: this.store,
      hostId: this.hostId,
      serverId: this.serverId,
      serverName: this.server?.title ?? this.serverId,
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onAccepted: (): void => {
        void this.loadAll();
      },
      onClose: (): void => {
        this.reviewSheetOpen = false;
      },
    });
  }

  @Builder
  private KeysSheetBuilder() {
    if (this.server !== null) {
      McpKeysSheet({
        store: this.store,
        hostId: this.hostId,
        server: this.server,
        configuredKeys: this.configuredKeys,
        heldKeys: this.heldKeys,
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onRefresh: (): void => { void this.loadAll(); },
        onSaved: (): void => {
          this.store.showToast(this.ms().keysSaved);
          void this.refreshKeys();
        },
        onClose: (): void => {
          this.keysSheetOpen = false;
        },
      });
    }
  }

  @Builder
  private ConnectSheetBuilder() {
    McpConnectSheet({
      store: this.store,
      hostId: this.hostId,
      serverId: this.serverId,
      serverName: this.server?.title ?? this.serverId,
      serverUrl: this.server?.spec.url ?? this.server?.site ?? '',
      oauthFlow: this.signInFlow() ?? '',
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onConnected: (): void => {
        void this.loadAll();
      },
      onClose: (): void => {
        this.connectSheetOpen = false;
      },
    });
  }

  @Builder
  private TerminalSheetBuilder() {
    McpTerminalSheet({
      store: this.store,
      hostId: this.hostId,
      target: this.terminalSheetTarget,
      mode: this.terminalSheetMode,
      palette: this.palette,
      lang: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onChanged: (): void => {
        void this.loadAll();
      },
      onClose: (): void => {
        this.terminalSheetOpen = false;
      },
    });
  }

  @Builder
  private UninstallConfirmBuilder() {
    Column({ space: 14 }) {
      Text(this.mks().installedUninstallConfirmTitle.replace('{name}', this.server?.title ?? this.serverId))
        .fontSize(scaledFont(18, this.store.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);
      Text(this.mks().installedUninstallConfirmBody
        .replace('{name}', this.server?.title ?? this.serverId)
        .replace('{host}', this.hostName()))
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .lineHeight(20);
      Column({ space: 10 }) {
        Button(this.mks().installedUninstall)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(this.palette.danger)
          .enabled(!this.saving)
          .onClick((): void => {
            this.uninstallConfirmOpen = false;
            void this.removeServer();
          });
        Button(this.mks().actionCancel)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            this.uninstallConfirmOpen = false;
          });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: 28 })
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.desk);
  }

  @State private checkingUpdates: boolean = false;

  private async readUpdateVersion(host: string, server: McpLibraryServer): Promise<McpVersionRead> {
    const refresh: McpRefreshParams = { refresh: true };
    if (server.source === 'registry') {
      const raw = await this.store.requestHost(host, 'market.catalog', refresh) as McpCatalogReply | null;
      if (!raw || raw.error || raw.stale || (!Array.isArray(raw.sections) && !Array.isArray(raw.items))) {
        return { state: 'failed' };
      }
      const item = parseMarketplaceMcpCatalog(raw).find((row: MarketplaceDiscoverItem): boolean => row.id === server.id);
      return { state: 'read', version: item?.version };
    }
    if (server.source !== 'kettu') return { state: 'read' };
    const raw = server.raw as McpUpdateSource | undefined;
    const listing = raw?.marketplace?.listingId || raw?.listingId || server.id.replace(/^kettu:/, '');
    const detail = await this.store.fetchCommunityListing(host, listing).catch((): CommunityListingDetail | null => null);
    if (detail?.state === 'gone' || detail?.state === 'taken-down') return { state: 'gone' };
    if (detail && detail.id === listing && detail.version) return { state: 'read', version: detail.version };
    const standings = parseCommunityStandings(await this.store.requestHost(host, 'market.communityInstalled', refresh));
    const entry = standings.get(listing) ?? standings.get(server.id);
    if (entry?.state === 'gone' || entry?.state === 'taken-down') return { state: 'gone' };
    if (entry?.state === 'listed' || entry?.state === 'unlisted') return { state: 'read', version: entry.current };
    return { state: 'failed' };
  }

  private async handleCheckUpdates(): Promise<void> {
    if (this.checkingUpdates || !this.server || this.saving) return;
    this.checkingUpdates = true;
    const host = this.hostId;
    const id = this.serverId;
    const previous = this.server;
    let generation = this.targetGeneration;
    const current = (): boolean => this.alive && generation === this.targetGeneration &&
      host === this.hostId && id === this.serverId;
    try {
      const servers = await this.readLibrary(host);
      if (!current() || this.saving || previous !== this.server) return;
      if (!servers) {
        this.store.showToast(this.mks().installedUpdateCheckFailedToast);
        return;
      }
      const installed = servers.find((s: McpLibraryServer): boolean => s.id === id);
      this.displayServer(installed ?? null);
      if (!installed) return;
      generation = this.targetGeneration;
      this.checkingUpdates = true;
      const result = await this.readUpdateVersion(host, installed);
      if (!current()) return;
      const latest = comparableVersion(result.version);
      const version = comparableVersion(installed.version);
      if (result.state === 'gone') {
        this.store.showToast(this.mks().itemTakenDownBody);
      } else if (result.state === 'failed') {
        this.store.showToast(this.mks().installedUpdateCheckFailedToast);
      } else if (!latest || !version) {
        this.store.showToast(marketControls(this.strings.language).noComparableVersion);
      } else if (compareMarketplaceVersions(latest, version) > 0) {
        this.store.showToast(this.mks().installedUpdateFoundToast.replace('{version}', latest), '', undefined, 'sparkles');
      } else {
        this.store.showToast(this.mks().installedUpToDateToast, '', undefined, 'check');
      }
    } catch {
      if (current()) this.store.showToast(this.mks().installedUpdateCheckFailedToast, '', undefined, 'alert');
    } finally {
      if (current()) this.checkingUpdates = false;
    }
  }

  @Builder
  private OverflowMenu() {
    Menu() {
      MenuItem({ content: this.server?.on ? marketControls(this.strings.language).turnServerOff
        : marketControls(this.strings.language).turnServerOn })
        .enabled(!this.saving && !this.loading && !this.loadFailed && this.store.hostOnline(this.hostId))
        .onClick((): void => {
          if (this.server) this.toggleServerOn(!this.server.on);
        });
      MenuItem({ content: this.mks().mcpCheckConnection })
        .onClick((): void => {
          void this.runCheck();
        });
      MenuItem({ content: this.checkingUpdates ? this.mks().installedCheckingUpdates : this.mks().installedCheckUpdates })
        .onClick((): void => {
          void this.handleCheckUpdates();
        });
      MenuItem({ content: this.mks().mcpEditKeys })
        .onClick((): void => {
          this.keysSheetOpen = true;
        });
      MenuItem({ content: this.mks().installSheetWhoCanUse })
        .onClick((): void => this.selectTab('agents'));
      MenuItem({ content: this.mks().installedManageTerminals })
        .onClick((): void => {
          this.openTerminalManager();
        });
      if (this.signInFlow()) {
        MenuItem({ content: this.connection?.state === 'connected' ? this.mks().installedReconnect : this.ms().signIn })
          .enabled(this.store.hostOnline(this.hostId))
          .onClick((): void => { void this.signInAction(); });
      }
      if (this.connection?.state === 'connected') {
        MenuItem({ content: this.mks().installedSignOut })
          .enabled(this.store.hostOnline(this.hostId))
          .onClick((): void => { void this.disconnectOAuth(); });
      }
      MenuItem({ content: this.mks().mcpOpenAdvancedCalls })
        .onClick((): void => {
          this.selectTab('calls');
        });
      if (this.server?.spec.type === 'stdio') {
        MenuItem({ content: this.mks().mcpOpenAdvancedLogs })
          .onClick((): void => {
            this.selectTab('logs');
          });
      }
      MenuItem({ content: this.mks().mcpOpenAdvancedSettings })
        .onClick((): void => {
          this.selectTab('settings');
        });
      MenuItem({ content: this.mks().installedUninstall })
        .enabled(!this.saving && !this.loadFailed && this.store.hostOnline(this.hostId))
        .onClick((): void => { this.uninstallConfirmOpen = true; });
    }
  }

  private missingInputs(srv: McpLibraryServer): boolean | undefined {
    return missingMcpInputs(srv.raw, this.keysKnown ? this.configuredKeys : undefined);
  }

  private summaryStatusLabel(srv: McpLibraryServer): string {
    const mks = this.mks();
    if (!srv.on) return mks.installedStatusOff;
    if (this.checking) return this.ms().checking;
    if (this.waitsForKeys()) return yuyuUiCopy(this.strings.language).mcpKeysHeld;
    const missing = this.missingInputs(srv);
    if (missing === undefined) return marketControls(this.strings.language).notCheckedYet;
    if (missing) return mks.installedStatusNeedsSetup;
    if (mcpToolChangesHeld(this.toolChanges)) return mks.installedStatusNeedsReview;
    const c = this.effectiveCheck();
    if (c?.state === 'needs-sign-in' || this.connection?.state === 'needs-reconnect') {
      return mks.installedStatusNeedsSignIn;
    }
    if (c?.state === 'error' || this.connection?.state === 'error') {
      return mks.installedStatusError;
    }
    if (this.instancesCurrent() && this.instances.some(item => item.running)) return mks.installedStatusRunning;
    return mks.installedStatusReady;
  }

  private summaryStatusFg(srv: McpLibraryServer): string {
    if (!srv.on) return this.palette.ink3;
    if (this.waitsForKeys() || this.missingInputs(srv) !== false) return this.palette.warning;
    if (mcpToolChangesHeld(this.toolChanges)) return this.palette.att;
    const c = this.effectiveCheck();
    if (c?.state === 'needs-sign-in' || this.connection?.state === 'needs-reconnect') return this.palette.warning;
    if (c?.state === 'error' || this.connection?.state === 'error') return this.palette.danger;
    return this.palette.success;
  }

  private summaryStatusBg(srv: McpLibraryServer): string {
    if (!srv.on) return this.palette.subtle;
    if (this.waitsForKeys() || this.missingInputs(srv) !== false) return this.palette.warningTint;
    if (mcpToolChangesHeld(this.toolChanges)) return this.palette.attTint;
    const c = this.effectiveCheck();
    if (c?.state === 'needs-sign-in' || this.connection?.state === 'needs-reconnect') return this.palette.warningTint;
    if (c?.state === 'error' || this.connection?.state === 'error') return this.palette.dangerTint;
    return this.palette.successTint;
  }

  private allInsightTools(): McpToolInfo[] {
    if (this.insight === null || this.insight.tools === null) return [];
    return this.insight.tools;
  }

  private totalToolCount(): number {
    return this.allInsightTools().length;
  }

  private summaryTools(): McpToolInfo[] {
    return this.allInsightTools().slice(0, 5);
  }

  @Builder
  private ToolToggle(name: string) {
    Toggle({ type: ToggleType.Switch, isOn: this.toolEnabled(name) })
      .selectedColor(this.palette.switchOn)
      .enabled(!this.saving)
      .onChange((isOn: boolean): void => this.toggleTool(name, isOn));
  }

  @Builder
  private ServerToggle() {
    // Recreate the native switch after a refused change even if the saved value did not change.
    ForEach([this.toggleRevision], (_revision: number) => {
      Toggle({ type: ToggleType.Switch, isOn: this.server?.on === true })
        .selectedColor(this.palette.switchOn)
        .enabled(!this.saving)
        .onChange((isOn: boolean): void => this.toggleServerOn(isOn));
    }, (revision: number): string => String(revision));
  }

  private phaseName(step: McpCheckStep): string {
    const words = marketControls(this.strings.language);
    if (step.phase === 'start') return words.mcpStartPhase;
    return step.phase === 'initialize' ? words.mcpInitializePhase : words.mcpToolsPhase;
  }

  private phaseDuration(step: McpCheckStep): string {
    const words = marketControls(this.strings.language);
    const time = step.ms < 100 ? `${Math.round(step.ms)} ms`
      : words.mcpSeconds.replace('{n}', (step.ms / 1000).toFixed(1));
    return step.tools === undefined ? time : time + ' · ' + words.mcpToolCount.replace('{n}', String(step.tools));
  }

  private sourceSession(id?: string): SessionSummary | undefined {
    if (!id || !this.hostId || id.includes('/')) return undefined;
    const fullId = `${this.hostId}/${id}`;
    const session = this.store.findSession(fullId);
    return session?.hostId === this.hostId && session.id === fullId ? session : undefined;
  }

  private sessionAction(id?: string): () => void {
    const host = this.hostId;
    const server = this.serverId;
    const connection = this.store.hostConnectionGeneration(host);
    return (): void => {
      if (!this.alive || host !== this.hostId || server !== this.serverId || this.server?.id !== server ||
        !this.store.hostOnline(host) || this.store.hostConnectionGeneration(host) !== connection) return;
      const session = this.sourceSession(id);
      if (session) this.onOpenSession(session.id);
    };
  }

  private sessionName(id: string): string {
    return this.sourceSession(id)?.title || marketControls(this.strings.language).mcpSession;
  }

  private instanceTimes(instance: McpInstanceInfo): string {
    const words = marketControls(this.strings.language);
    const times: string[] = [];
    if (instance.startedAt) times.push(words.mcpStarted + ' ' + new Date(instance.startedAt).toLocaleTimeString());
    if (instance.lastCallAt) times.push(words.mcpLastCall + ' ' + new Date(instance.lastCallAt).toLocaleTimeString());
    if (instance.stopsAt) times.push(words.mcpStops + ' ' + new Date(instance.stopsAt).toLocaleTimeString());
    return times.join(' · ');
  }

  @Builder
  private RunningInstances() {
    Column({ space: 10 }) {
      Text(this.ms().runningInstances)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink);
      if (!this.instancesCurrent()) {
        if (!this.loading && !this.loadFailed) {
          Text(marketControls(this.strings.language).instancesUnread).fontColor(this.palette.ink2);
          Button(this.ms().retry)
            .backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
            .enabled(this.store.hostOnline(this.hostId))
            .onClick((): void => { void this.loadAll(); });
        }
      } else if (!this.instances.some(item => item.running)) {
        Text(this.ms().noRunningInstances)
          .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
      } else {
        ForEach(this.instances.filter(item => item.running), (instance: McpInstanceInfo) => {
          Row({ space: 8 }) {
            Column({ space: 4 }) {
              Text([instance.sessionId ? this.sessionName(instance.sessionId) : instance.id, instance.folder]
                .filter(part => part.length > 0).join(' · '))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.sourceSession(instance.sessionId) ? this.palette.control : this.palette.ink);
              Text(this.instanceTimes(instance))
                .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            .enabled(this.sourceSession(instance.sessionId) !== undefined)
            .onClick(this.sessionAction(instance.sessionId));
            Button(this.ms().stopInstance)
              .fontColor(this.palette.danger).backgroundColor(this.palette.dangerTint)
              .enabled(!this.stopping && !this.loading && !this.saving && !this.loadFailed)
              .onClick((): void => { void this.stopInstance(instance); });
          }
          .width('100%');
        }, (instance: McpInstanceInfo): string => JSON.stringify([this.instanceConnection, instance]));
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette.card);
  }

  private scopeLabel(): string {
    if (!this.server || !mcpScopeReadable(this.server)) return marketControls(this.strings.language).scopeUnread;
    const mode = this.server.projects?.mode;
    if (mode === 'only') return this.ms().scopeOnlyProjects;
    if (mode === 'except') return this.ms().scopeExceptProjects;
    return this.ms().scopeAllProjects;
  }

  private scopeProjects(): ScopeProject[] {
    const projects = this.store.projectsForHost(this.hostId);
    const scope = this.server?.projects;
    if (!scope) return projects;
    const names = new Map<string, string>();
    for (const project of projects) names.set(project.path, project.name);
    return scope.paths.map((path: string): ScopeProject => ({ path, name: names.get(path) ?? '' }));
  }

  // settings.update replaces a whole server. Keep scope read-only until a narrow write is available.
  @Builder
  private ProjectScope() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        Text(this.ms().projectsScope)
          .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
        Text(this.scopeLabel())
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2)
          .textAlign(TextAlign.End).layoutWeight(1);
        YuyuIcon({ icon: this.scopeExpanded ? 'chevron-down' : 'chevron-right',
          iconSize: 15, tint: this.palette.ink3 });
      }
      .width('100%')
      .onClick((): void => { this.scopeExpanded = !this.scopeExpanded; });
      if (this.scopeExpanded) {
        if (this.server && mcpScopeReadable(this.server)) {
          if (this.scopeProjects().length === 0) {
            Text(this.server.projects ? marketControls(this.strings.language).scopeEmpty
              : marketControls(this.strings.language).noHostProjects)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
          }
          ForEach(this.scopeProjects(), (project: ScopeProject) => {
            Column({ space: 2 }) {
              if (project.name) {
                Text(project.name)
                  .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
              }
              Text(project.path).fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            }.alignItems(HorizontalAlign.Start);
          }, (project: ScopeProject): string => JSON.stringify([project.path, project.name]));
        }
        Text(marketControls(this.strings.language).scopeOnComputer)
          .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(16)
    .borderRadius(16)
    .backgroundColor(this.palette.card);
  }

  @Builder
  private AgentAccess() {
    Column({ space: 16 }) {
      Column({ space: 6 }) {
        Text(this.mks().installSheetWhoCanUse)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Column({ space: 0 }) {
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text(this.mks().installSheetAllAgents)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(this.mks().installSheetAllAgentsSub.replace('{host}', this.hostName()))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            if (this.hostAgentIds().length > 0) {
              StackedAgentMarks({
                agentIds: this.hostAgentIds(),
                isDark: this.isDark(),
                palette: this.palette,
                markSize: 22,
                maxShown: 3,
              });
            }
            MarketRadioDot({ selected: this.server!.agents === 'all', palette: this.palette });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 13, bottom: 13 })
          .enabled(!this.saving)
          .onClick((): void => {
            this.setAgentsMode(true);
          });

          Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });

          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text(this.mks().installSheetOnlySomeAgents)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(this.mks().installSheetOnlySomeAgentsSub)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            MarketRadioDot({ selected: this.server!.agents !== 'all', palette: this.palette });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 13, bottom: 13 })
          .enabled(!this.saving)
          .onClick((): void => {
            this.setAgentsMode(false);
          });

          if (this.server!.agents !== 'all') {
            ForEach(this.hostAgents(), (ag: LiveAgent) => {
              Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 54 });
              Row({ space: 10 }) {
                AgentBubble({
                  agentId: ag.id,
                  agentName: ag.name,
                  isDark: this.isDark(),
                  bubbleColor: this.palette.subtle,
                  ink: this.palette.ink,
                  bubbleSize: 28,
                });
                Text(ag.name)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Stack({ alignContent: Alignment.Center }) {
                  if (this.isAgentEnabled(ag.id)) {
                    YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.onFill });
                  }
                }
                .width(20)
                .height(20)
                .borderRadius(6)
                .backgroundColor(this.isAgentEnabled(ag.id) ? this.palette.control : Color.Transparent)
                .border({
                  width: this.isAgentEnabled(ag.id) ? 0 : 1.5,
                  color: this.palette.lineStrong,
                });
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 10, bottom: 10 })
              .enabled(!this.saving)
              .onClick((): void => this.toggleAgent(ag.id));
            }, (ag: LiveAgent): string => ag.id);
          }

          Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
          Row({ space: 12 }) {
            Column({ space: 4 }) {
              Text(this.mks().installedAlsoInTerminal)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(this.hasTerminalTakeover()
                ? this.mks().installedAlsoInTerminalActive.replace(
                  '{agents}',
                  formatTerminalNameList(this.activeTerminalNames(), this.strings.language),
                )
                : this.mks().installedAlsoInTerminalSetup)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .lineHeight(18);
              Row({ space: 6 }) {
                Text(this.mks().installedManageTerminals)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
                if (this.terminalDriftTotal() > 0) {
                  Text(`· ${this.ms().terminalDriftCount.replace('{n}', String(this.terminalDriftTotal()))}`)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
              }
              .padding({ top: 2 })
              .onClick((): void => {
                this.openTerminalManager();
              });
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            .onClick((): void => {
              this.openTerminalManager();
            });

            if (this.terminalToggleRevision % 2 === 0) {
              Toggle({ type: ToggleType.Switch, isOn: this.alsoInTerminalChecked() })
                .selectedColor(this.palette.switchOn)
                .enabled(!this.saving)
                .onChange((isOn: boolean): void => {
                  if (isOn !== this.alsoInTerminalChecked()) {
                    void this.toggleAlsoInTerminal(isOn);
                  }
                });
            } else {
              Toggle({ type: ToggleType.Switch, isOn: this.alsoInTerminalChecked() })
                .selectedColor(this.palette.switchOn)
                .enabled(!this.saving)
                .onChange((isOn: boolean): void => {
                  if (isOn !== this.alsoInTerminalChecked()) {
                    void this.toggleAlsoInTerminal(isOn);
                  }
                });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 13, bottom: 13 })
          .alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .borderRadius(20)
        .backgroundColor(this.palette.card)
        .clip(true);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      this.ProjectScope();

      if (this.insight?.agents?.length) {
        Column({ space: 8 }) {
          ForEach(this.insight.agents, (cost: McpAgentCost) => {
            Row({ space: 8 }) {
              Text(this.agentName(cost.agentId))
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
              Text(this.agentCost(cost))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%');
          }, (cost: McpAgentCost): string => JSON.stringify([cost, this.agentName(cost.agentId), this.strings.language]));
        }
        .width('100%')
        .padding(14)
        .borderRadius(16)
        .backgroundColor(this.palette.card);
      }
    }
    .width('100%');
  }

  @Builder
  private OverviewTab() {
    Column({ space: 16 }) {
      // 1. Hero card
      Column({ space: 12 }) {
        Row({ space: 14 }) {
          MarketItemTile({
            kind: 'mcp',
            siteUrl: this.server!.site ?? this.server!.spec.url ?? '',
            title: this.server!.title,
            tileSize: 64,
            palette: this.palette,
          });
          Column({ space: 5 }) {
            Text(this.server!.title)
              .fontSize(scaledFont(20, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .maxLines(2);
            Row({ space: 8 }) {
              MarketStatusPill({
                label: this.summaryStatusLabel(this.server!),
                fgColor: this.summaryStatusFg(this.server!),
                bgColor: this.summaryStatusBg(this.server!),
                textSizeIndex: this.store.textSizeIndex,
              });
              if (this.lastCallAt > 0) {
                Text(this.mks().installedLastUsed.replace(
                  '{time}',
                  formatRelativeMcpCallTime(this.lastCallAt, Date.now(), this.strings.language),
                ))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1);
              }
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .width('100%');

        ForEach(mcpCheckSteps(this.checking ? undefined : this.effectiveCheck()), (step: McpCheckStep) => {
          Row({ space: 8 }) {
            Text(this.phaseName(step))
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
              .layoutWeight(1);
            Text(this.phaseDuration(step))
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
          }.width('100%');
        }, (step: McpCheckStep): string => JSON.stringify([step, this.strings.language]));

        if (this.server!.on && this.waitsForKeys()) {
          Text(yuyuUiCopy(this.strings.language).mcpKeysHeldNote.replace('{computer}', this.hostName()))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');
        } else if (mcpToolChangesHeld(this.toolChanges)) {
          MarketWarnTag({
            waits: true,
            text: this.mks().mcpToolsChangedBanner.replace('{n}', String(mcpToolChangesCount(this.toolChanges))),
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
          });
          Button(this.ms().reviewTools)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              this.reviewSheetOpen = true;
            });
        } else if (this.signInFlow() && (this.effectiveCheck()?.state === 'needs-sign-in' || this.connection?.state === 'needs-reconnect')) {
          if ((this.connection?.reason ?? this.connection?.message ?? '').length > 0) {
            MarketWarnTag({
              text: this.connection?.reason ?? this.connection?.message ?? '',
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          Button(this.ms().signIn)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              void this.signInAction();
            });
        } else if (this.effectiveCheck()?.state === 'error' || this.connection?.state === 'error') {
          MarketWarnTag({
            text: this.checkStatusText(),
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
          });
          Button(this.checking ? this.ms().checking : this.mks().mcpCheckConnection)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .enabled(!this.checking)
            .onClick((): void => {
              void this.runCheck();
            });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16)
      .borderRadius(20)
      .backgroundColor(this.palette.card);

      if (this.server!.spec.type === 'stdio') {
        this.RunningInstances();
      }

      this.AgentAccess();

      // 3. Tools card
      Column({ space: 6 }) {
        Text(`${this.mks().mcpToolsSection}${this.totalToolCount() > 0 ? ` (${this.totalToolCount()})` : ''}`)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        if (this.totalToolCount() === 0) {
          Text(this.mks().mcpToolsEmpty)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding(16)
            .width('100%')
            .borderRadius(20)
            .backgroundColor(this.palette.card);
        } else {
          Column({ space: 0 }) {
            ForEach(this.summaryTools(), (tool: McpToolInfo, idx: number) => {
              if (idx > 0) {
                Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
              }
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(tool.name)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(!this.toolEnabled(tool.name) ? this.palette.ink3 : this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  if (tool.summary.length > 0) {
                    Text(tool.summary)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                this.ToolToggle(tool.name);
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 10, bottom: 10 })
              .alignItems(VerticalAlign.Center);
            }, (tool: McpToolInfo): string => this.toolKey(tool));

            if (this.totalToolCount() > 5) {
              Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
              Row() {
                Text(this.mks().installedShowMoreTools.replace('{n}', String(this.totalToolCount() - 5)))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 12, bottom: 12 })
              .onClick((): void => {
                this.selectTab('tools');
              });
            }
          }
          .width('100%')
          .borderRadius(20)
          .backgroundColor(this.palette.card)
          .clip(true);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      // 4. Account / Keys card
      if (this.signInKey() && !this.signInFlow()) {
        Column({ space: 8 }) {
          if (this.detectionKey === this.signInKey() && (this.detection === 'failed' || this.detection === 'agent')) {
            Text(this.detection === 'agent' ? marketControls(this.strings.language).agentSignIn : marketControls(this.strings.language).detectFailed)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink2);
          }
          Button(this.detection === 'checking' ? marketControls(this.strings.language).detecting : marketControls(this.strings.language).detectSignIn)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint)
            .enabled(!this.saving && this.detection !== 'checking')
            .onClick((): void => { void this.signInAction(); });
        }.width('100%').padding(12).borderRadius(20).backgroundColor(this.palette.card);
      }
      if (this.signInFlow() || this.connection?.state === 'connected') {
        Column({ space: 6 }) {
          Text(this.mks().installedAccountSection)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 4 });
          Column({ space: 0 }) {
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(this.connection?.state === 'connected' ? this.mks().installedSignedIn : this.mks().installedStatusNeedsSignIn)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                if ((this.connection?.account ?? '').length > 0) {
                  Text(this.connection?.account ?? '')
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              Button(this.connection?.state === 'connected' ? this.mks().installedReconnect : this.ms().signIn)
                .visibility(this.signInFlow() ? Visibility.Visible : Visibility.None)
                .enabled(!this.saving)
                .type(ButtonType.Capsule)
                .height(32)
                .padding({ left: 14, right: 14 })
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .backgroundColor(this.palette.controlTint)
                .onClick((): void => {
                  void this.signInAction();
                });
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 12, bottom: 12 });

            if (this.connection?.state === 'connected') {
              Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
              Row() {
                Text(this.mks().installedSignOut)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.danger);
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 13, bottom: 13 })
              .onClick((): void => {
                void this.disconnectOAuth();
              });
            }
          }
          .width('100%')
          .borderRadius(20)
          .backgroundColor(this.palette.card)
          .clip(true);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      } else if (this.configuredKeys.length > 0 || this.server!.spec.headers.length > 0 || this.server!.spec.env.length > 0) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'lock', iconSize: 16, tint: this.palette.ink2 });
          Text(this.mks().mcpEditKeys)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
        }
        .width('100%')
        .padding({ left: 16, right: 14, top: 14, bottom: 14 })
        .borderRadius(20)
        .backgroundColor(this.palette.card)
        .onClick((): void => {
          this.keysSheetOpen = true;
        });
      }

      // 5. Details card
      Column({ space: 6 }) {
        Text(this.mks().installedDetailsSection)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Column({ space: 0 }) {
          Row({ space: 10 }) {
            Text(this.mks().installedTurnedOn)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            this.ServerToggle();
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 12 });

          if ((this.server!.version ?? '').length > 0) {
            Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
            Row() {
              Text(this.mks().itemFactVersion)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
              Text(this.server!.version ?? '')
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 13, bottom: 13 });
          }

          Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
          Row({ space: 10 }) {
            Text(this.server!.spec.type === 'stdio' ? this.ms().commandLabel : this.ms().endpointLabel)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink2);
            Text(this.server!.spec.type === 'stdio'
              ? formatMcpCommandLine(this.server!.spec.command ?? '', this.server!.spec.args)
              : (this.server!.spec.url ?? ''))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .layoutWeight(1)
              .textAlign(TextAlign.End)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 13, bottom: 13 });

          if (this.onViewInDiscover !== undefined && (this.server!.source === 'registry' || this.server!.source === 'kettu')) {
            Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
            Row({ space: 10 }) {
              Text(this.mks().installedViewInDiscover)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.control)
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
            }
            .width('100%')
            .padding({ left: 16, right: 14, top: 13, bottom: 13 })
            .onClick((): void => {
              if (this.server) this.onViewInDiscover?.(this.server.id);
            });
          }
        }
        .width('100%')
        .borderRadius(20)
        .backgroundColor(this.palette.card)
        .clip(true);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      // 6. Uninstall card
      Row() {
        Text(this.mks().installedUninstall)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.danger)
          .textAlign(TextAlign.Center)
          .width('100%');
      }
      .width('100%')
      .padding({ top: 14, bottom: 14 })
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .onClick((): void => {
        this.uninstallConfirmOpen = true;
      });
    }
    .width('100%');
  }

  @Builder
  private ToolsTab() {
    Column({ space: 10 }) {
      if (mcpToolChangesHeld(this.toolChanges)) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.warning });
          Text(this.ms().toolsChangedHeld.replace('{n}', String(mcpToolChangesCount(this.toolChanges))))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1);
          Button(this.ms().reviewTools)
            .height(30)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.primaryInk)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(8)
            .onClick((): void => { this.reviewSheetOpen = true; });
        }
        .width('100%')
        .padding(12)
        .borderRadius(12)
        .backgroundColor(this.palette.warningTint);
      }

      TextInput({ text: this.toolQuery, placeholder: this.ms().searchTools })
        .placeholderColor(this.palette.faint)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .borderRadius(10)
        .constraintSize({ minHeight: 40 })
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .onChange((v: string): void => { this.toolQuery = v; });

      Row({ space: 6 }) {
        ForEach(['all', 'on', 'off', 'held'] as ToolFilter[], (f: ToolFilter) => {
          Text(f === 'all' ? this.ms().filterAll
            : (f === 'on' ? this.ms().filterOn : (f === 'off' ? this.ms().filterOff : this.ms().filterHeld)))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(this.toolFilter === f ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.toolFilter === f ? this.palette.primaryInk : this.palette.ink2)
            .padding({ left: 10, right: 10, top: 5, bottom: 5 })
            .borderRadius(999)
            .backgroundColor(this.toolFilter === f ? this.palette.primaryBg : this.palette.subtle)
            .onClick((): void => { this.toolFilter = f; });
        }, (f: ToolFilter): string => f);
      }
      .width('100%');

      if (this.filteredTools().length === 0) {
        Text(this.ms().toolsEmpty)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ top: 24 })
          .width('100%')
          .textAlign(TextAlign.Center);
      } else {
        ForEach(this.filteredTools(), (tool: McpToolInfo) => {
          Row({ space: 10 }) {
            Column({ space: 3 }) {
              Row({ space: 6 }) {
                Text(tool.name)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                if (tool.held === true) {
                  YuyuIcon({ icon: 'lock', iconSize: 13, tint: this.palette.warning });
                }
              }
              .width('100%');

              if (tool.summary.length > 0) {
                Text(tool.summary)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              if (tool.held === true) {
                Text(this.ms().toolHeldHint)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.att);
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            if (tool.held === true) {
              Button(this.ms().reviewTools)
                .height(28)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.control)
                .backgroundColor(this.palette.controlTint)
                .borderRadius(8)
                .onClick((): void => { this.reviewSheetOpen = true; });
            } else {
              this.ToolToggle(tool.name);
            }
          }
          .width('100%')
          .padding(12)
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });
        }, (tool: McpToolInfo): string => this.toolKey(tool));
      }
    }
    .width('100%');
  }

  private failedCallsLabel(): string {
    const failures = this.calls.filter((call: McpCallRecord): boolean => call.result !== 'ok').length;
    return failures > 0 ? `${this.ms().callsFailed} (${failures})` : this.ms().callsFailed;
  }

  private callSource(call: McpCallRecord): string {
    const source = call.sessionId ? this.sessionName(call.sessionId)
      : call.app || (call.agentId ? this.agentName(call.agentId) : call.folder);
    const time = new Date(call.at).toLocaleTimeString();
    return source ? `${time} · ${source}` : time;
  }

  @Builder
  private CallsTab() {
    Column({ space: 10 }) {
      TextInput({ text: this.callsQuery, placeholder: this.ms().searchCalls })
        .placeholderColor(this.palette.faint)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .borderRadius(10)
        .constraintSize({ minHeight: 40 })
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .onChange((v: string): void => {
          this.callsQuery = v;
          void this.loadCalls();
        });

      Row({ space: 6 }) {
        Text(this.ms().callsAll)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(!this.callsFailedOnly ? this.palette.primaryInk : this.palette.ink2)
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(!this.callsFailedOnly ? this.palette.primaryBg : this.palette.subtle)
          .onClick((): void => { this.callsFailedOnly = false; void this.loadCalls(); });

        Text(this.failedCallsLabel())
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.callsFailedOnly ? this.palette.dangerStrong : this.palette.ink2)
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(this.callsFailedOnly ? this.palette.dangerTint : this.palette.subtle)
          .onClick((): void => { this.callsFailedOnly = true; void this.loadCalls(); });
      }
      .width('100%');

      Row({ space: 6 }) {
        ForEach(['1h', '24h', '7d', '30d'] as CallsRange[], (r: CallsRange) => {
          Text(r === '1h' ? this.ms().range1h : (r === '24h' ? this.ms().range24h :
            (r === '7d' ? this.ms().range7d : marketControls(this.strings.language).range30d)))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.callsRange === r ? this.palette.control : this.palette.ink3)
            .padding({ left: 8, right: 8, top: 5, bottom: 5 })
            .borderRadius(8)
            .backgroundColor(this.callsRange === r ? this.palette.controlTint : Color.Transparent)
            .onClick((): void => { this.callsRange = r; void this.loadCalls(); });
        }, (r: CallsRange): string => r);
      }
      .width('100%');

      if (this.callsLoading) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 18 });
        }
        .width('100%')
        .padding({ top: 32, bottom: 32 })
        .alignItems(HorizontalAlign.Center);
      } else if (this.callsReadFailed || !this.store.hostOnline(this.hostId)) {
        Text(this.store.hostOnline(this.hostId) ? marketControls(this.strings.language).callsReadFailed
          : marketControls(this.strings.language).installOffline).fontColor(this.palette.ink2);
        Button(this.ms().retry).onClick((): void => { void this.loadCalls(); });
      } else if (this.calls.length === 0) {
        Text(this.ms().callsEmpty)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ top: 24 })
          .width('100%')
          .textAlign(TextAlign.Center);
      } else {
        ForEach(this.calls, (call: McpCallRecord, idx: number) => {
          if (idx === 0 || new Date(call.at).toDateString() !== new Date(this.calls[idx - 1].at).toDateString()) {
            Text(new Date(call.at).toLocaleDateString())
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2);
          }
          Column({ space: 5 }) {
            Row({ space: 8 }) {
              Text(call.tool)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(600)
                .fontColor(this.palette.ink)
                .layoutWeight(1)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(`${call.ms}ms`)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink3);
              Text(call.result)
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(call.result !== 'ok' ? this.palette.danger : this.palette.success)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .borderRadius(6)
                .backgroundColor(call.result !== 'ok' ? this.palette.dangerTint : this.palette.successTint);
            }
            .width('100%');

            if (this.sourceSession(call.sessionId)) {
              Text(this.callSource(call))
                .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.control)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                .onClick(this.sessionAction(call.sessionId));
              if (call.result !== 'ok' && this.expandedCallKey === `${call.at}:${idx}`) {
                Button(marketControls(this.strings.language).mcpOpenSession)
                  .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                  .onClick(this.sessionAction(call.sessionId));
              }
            } else {
              Text(this.callSource(call))
                .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            if (call.error !== undefined && call.error.length > 0) {
              Text(call.error)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.danger)
                .maxLines(this.expandedCallKey === `${call.at}:${idx}` ? 20 : 2)
                .width('100%');
            }
          }
          .width('100%')
          .padding(12)
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => {
            const k = `${call.at}:${idx}`;
            this.expandedCallKey = this.expandedCallKey === k ? '' : k;
          });
        }, (call: McpCallRecord, idx: number): string => `${this.callsGeneration}:${call.at}:${call.tool}:${idx}:${this.expandedCallKey}`);
      }
    }
    .width('100%');
  }

  @Builder
  private LogsTab() {
    Column({ space: 10 }) {
      if (this.logs.length > 1) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.logs, (log: McpServerLog) => {
              Text(`${log.folder || log.instance} (${log.running ? this.ms().runningBadge : this.ms().stoppedBadge})`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.selectedLogInstance === log.instance ? this.palette.primaryInk : this.palette.ink2)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                .borderRadius(999)
                .backgroundColor(this.selectedLogInstance === log.instance ? this.palette.primaryBg : this.palette.subtle)
                .onClick((): void => { this.selectedLogInstance = log.instance; });
            }, (log: McpServerLog): string => log.instance);
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%');
      }

      if (this.logsLoading) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 18 });
        }
        .width('100%')
        .padding({ top: 32, bottom: 32 })
        .alignItems(HorizontalAlign.Center);
      } else if (this.currentLog() === undefined || (this.currentLog()?.text.length ?? 0) === 0) {
        Text(this.ms().logsEmpty)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ top: 24 })
          .width('100%')
          .textAlign(TextAlign.Center);
      } else {
        Row({ space: 8 }) {
          Blank();
          Button(this.ms().copyLogs)
            .height(32)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(9)
            .onClick((): void => {
              const txt = this.currentLog()?.text ?? '';
              if (txt.length > 0) {
                copyTextToPasteboard(txt);
                this.store.showToast(this.ms().copied);
              }
            });
        }
        .width('100%');

        Text(this.currentLog()?.text ?? '')
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .padding(12)
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .width('100%');
      }
    }
    .width('100%');
  }

  @Builder
  private SettingsTab() {
    Column({ space: 12 }) {
      // Enabled switch
      Row({ space: 10 }) {
        Text(this.ms().enabledToggle)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        this.ServerToggle();
      }
      .width('100%')
      .padding(14)
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line });

      // Connection
      Column({ space: 8 }) {
        Text(this.ms().connectionSection)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink3)
          .width('100%');

        if (this.server!.spec.type === 'stdio') {
          Text(this.ms().commandLineLabel)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%');
          TextInput({ text: this.editCommand })
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(9)
            .height(40)
            .onChange((v: string): void => { this.editCommand = v; });
        } else {
          Text(this.ms().addressLabel)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%');
          TextInput({ text: this.editUrl })
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(9)
            .height(40)
            .onChange((v: string): void => { this.editUrl = v; });
        }
      }
      .width('100%')
      .padding(14)
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line });

      // Auth & Keys
      Column({ space: 8 }) {
        Text(this.ms().authAndKeysSection)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink3)
          .width('100%');

        Row({ space: 8 }) {
          Button(this.ms().configureKeys)
            .layoutWeight(1)
            .height(36)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .onClick((): void => { this.keysSheetOpen = true; });
          if (this.configuredKeys.length > 0) {
            Text(this.ms().keysConfiguredCount.replace('{n}', String(this.configuredKeys.length)))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.success);
          }
          if (this.heldKeys.length > 0) {
            Text(yuyuUiCopy(this.strings.language).mcpKeysHeld)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.warning);
          }
        }
        .width('100%');
      }
      .width('100%')
      .padding(14)
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line });

      // Run mode & timeouts
      Column({ space: 8 }) {
        Text(this.ms().runModeSection)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink3)
          .width('100%');

        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(['session', 'folder', 'all', 'agent'] as RunMode[], (mode: RunMode) => {
            Text(mode === 'session' ? this.ms().runModeSession
              : (mode === 'folder' ? this.ms().runModeFolder
                : (mode === 'all' ? this.ms().runModeAll : this.ms().runModeAgent)))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(this.editRunMode === mode ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.editRunMode === mode ? this.palette.primaryInk : this.palette.ink2)
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .margin({ right: 6, bottom: 6 })
              .borderRadius(9)
              .backgroundColor(this.editRunMode === mode ? this.palette.primaryBg : this.palette.subtle)
              .onClick((): void => { this.editRunMode = mode; });
          }, (mode: RunMode): string => mode);
        }
        .width('100%');

        Row({ space: 10 }) {
          Column({ space: 4 }) {
            Text(this.ms().idleMinutesLabel)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            TextInput({ text: this.editIdleMinutes })
              .type(InputType.Number)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(9)
              .constraintSize({ minHeight: 40 })
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .onChange((v: string): void => { this.editIdleMinutes = v; });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          Column({ space: 4 }) {
            Text(this.ms().startSecondsLabel)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            TextInput({ text: this.editStartSeconds })
              .type(InputType.Number)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(9)
              .constraintSize({ minHeight: 40 })
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .onChange((v: string): void => { this.editStartSeconds = v; });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%');

        Button(this.saving ? this.ms().saving : this.ms().save)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(11)
          .enabled(!this.saving)
          .onClick((): void => this.saveSettingsForm());
      }
      .width('100%')
      .padding(14)
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line });

      // Remove server
      if (this.confirmRemove) {
        Column({ space: 8 }) {
          Text(this.ms().removeServerConfirm.replace('{name}', this.server!.title))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
          Row({ space: 8 }) {
            Button(this.ms().cancel)
              .layoutWeight(1)
              .height(38)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .onClick((): void => { this.confirmRemove = false; });
            Button(this.ms().removeConfirmAction)
              .layoutWeight(1)
              .height(38)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(10)
              .enabled(!this.saving)
              .onClick((): void => { void this.removeServer(); });
          }
          .width('100%');
        }
        .width('100%')
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.danger });
      } else {
        Button(this.ms().removeServer)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .backgroundColor(this.palette.dangerTint)
          .borderRadius(12)
          .onClick((): void => { this.confirmRemove = true; });
      }
    }
    .width('100%');
  }

  private goBack(): void {
    if (this.tab === 'overview') this.onBack();
    else this.tab = 'overview';
  }

  build() {
    Column({ space: 0 }) {
      // Top navigation bar
      // Top bar (40vp Back + overflow menu; secondary advanced tabs return to Summary)
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.goBack() });
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.back)
        .onClick((): void => this.goBack());

        if (this.tab !== 'overview') {
          Text(this.tabLabel(this.tab))
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
            .maxLines(1);
        } else {
          Blank();
        }

        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.ovMore)
        .enabled(this.server !== null)
        .bindMenu(this.OverflowMenu);
      }
      .width('100%')
      .height(56)
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center);

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .padding({ left: 16, right: 16, bottom: 8 })
          .width('100%');
      }

      if (this.loadFailed) {
        Column({ space: 12 }) {
          Text(this.store.hostOnline(this.hostId) ? marketControls(this.strings.language).serverChanged
            : marketControls(this.strings.language).installOffline)
            .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);
          Button(this.ms().retry).onClick((): void => { void this.loadAll(); });
        }.width('100%').padding(20);
      }

      if (this.loading && this.server === null) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 });
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center);
      } else if (this.server !== null) {
        Scroll() {
          Column() {
            if (this.tab === 'overview') {
              this.OverviewTab();
            } else if (this.tab === 'agents') {
              this.AgentAccess();
            } else if (this.tab === 'tools') {
              this.ToolsTab();
            } else if (this.tab === 'calls') {
              this.CallsTab();
            } else if (this.tab === 'logs') {
              this.LogsTab();
            } else {
              this.SettingsTab();
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 32 + this.bottomInset });
        }
        .align(Alignment.Top)
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      } else if (!this.loadFailed) {
        Text(this.ms().serverRemoved).fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center).width('100%').layoutWeight(1);
      }

      // Separate zero-size sheet anchors
      Column().width(0).height(0).bindSheet($$this.keysSheetOpen, this.KeysSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.connectSheetOpen, this.ConnectSheetBuilder, {
        height: SheetSize.MEDIUM,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.reviewSheetOpen, this.ReviewSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.terminalSheetOpen, this.TerminalSheetBuilder, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet($$this.uninstallConfirmOpen, this.UninstallConfirmBuilder, {
        height: SheetSize.FIT_CONTENT,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
