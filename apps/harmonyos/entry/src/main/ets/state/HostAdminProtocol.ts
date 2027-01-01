// Wire protocol parsers & encoders for Kettu Host Administration RPCs & live events:
// host.info, settings.*, diagnostics.*, host.report, computer.*, updates.*, host.load.*,
// sharing.*, plugins.*, remote.*, notifications.*, sessions.idleRelease.

import { PLUGIN_NOTICE_KINDS } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type {
  AutoCompactThresholdValue,
  CloudflareAccountChoice,
  CloudflareConnectionResult,
  ComputerUseAllowedApp,
  ComputerUseStatus,
  DeviceActivityEntry,
  DeviceReport,
  DeviceReportFile,
  DiagnosticsStopRecordingResult,
  HostAddedAgent,
  HostBattery,
  HostBatteryPowerState,
  HostDebugStatus,
  HostDetails,
  HostDiagnosticsStatus,
  HostKind,
  HostLoad,
  HostLoadDisk,
  HostLoadIO,
  HostLoadMemory,
  HostLoadNetwork,
  HostMemoryState,
  HostNotificationChoices,
  HostNotificationsPatch,
  HostNotificationsState,
  HostLightModelConfig,
  HostSettings,
  HostSettingsAgent,
  HostSettingsIdleSessions,
  HostSettingsPatch,
  HostUpdateStateKind,
  HostUpdateStatus,
  IdleReleaseRule,
  IdleReleaseState,
  InstalledYuyuPlugin,
  OwnRelayCheck,
  OwnRelayConfig,
  PluginAllowanceItem,
  PluginContents,
  PluginChannelDecl,
  PluginHeldUpdate,
  PluginItem,
  PluginServer,
  PluginSetting,
  PluginSettingValue,
  PluginSource,
  PublishedArtifact,
  RecordedSpan,
  RelayGroup,
  RelayRegionSample,
  RelayRoutingMode,
  ReportExtra,
  ReportRange,
  ShareAccess,
  SharingAutoBlocked,
  UnansweredArtifact,
  SharingStatus,
  SharingTarget,
  SubmittedReport,
  UpdateBusySummary,
  UpdateConfirmationAction,
  UpdateConfirmationRequest,
  UpdateHostConfirmation,
  UpdateInitiator,
  UpdateOutcome,
  UpdateRestartWhenIdle,
} from '../../../../../yuyu_kit/src/main/ets/index';
import {
  parseMemoryLayers,
  parsePluginMemoryBackendDecl,
} from './MemoryProtocol';
import { parsePluginSettingsList } from './MarketplaceProtocol';
import {
  AGY_AUTO_COMPACT_MAX_PERCENT,
  AGY_AUTO_COMPACT_MIN_PERCENT,
  hostSupportsAgyAutoCompact,
  isRawOfficialEndpoint,
  isRelayGroup,
  isRelayRoutingMode,
  normalizeRelayOrder,
  parseComputerPermission,
  parseHttpOrigin,
  validAutoFixLimit,
  RELAY_URL,
  safeOfficialRegionName,
  sanitizePowerLoad,
} from '../../../../../yuyu_kit/src/main/ets/index';

export { hostSupportsAgyAutoCompact };

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function optTrimmedStr(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function num(v: unknown, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function bool(v: unknown, fallback: boolean = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function optBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') out.push(v[i] as string);
  }
  return out;
}

function strMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = obj(v);
  if (raw === undefined) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof raw[k] === 'string') out[k] = raw[k] as string;
  }
  return out;
}

function nestedStrMap(v: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  const raw = obj(v);
  if (raw === undefined) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const inner = obj(raw[k]);
    if (inner !== undefined) out[k] = strMap(inner);
  }
  return out;
}

// ---------------------------------------------------------------------------
// host.info
// ---------------------------------------------------------------------------

export function parseHostDetails(raw: unknown): HostDetails | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const rawKind = str(o.kind);
  const kind: HostKind = rawKind === 'desktop' ? 'desktop' : rawKind === 'daemon' ? 'daemon' : 'other';
  const accountObj = obj(o.account);
  const email = optStr(accountObj?.email);
  return {
    name: str(o.name),
    system: str(o.system) || str(o.platform),
    arch: str(o.arch),
    version: str(o.version),
    kind,
    deviceId: str(o.deviceId),
    cloudEnabled: optBool(o.cloudEnabled),
    computerUse: optBool(o.computerUse),
    storage: optBool(o.storage),
    sessionImportV2: optBool(o.sessionImportV2),
    account: email !== undefined ? { email } : undefined,
    sharing: optBool(o.sharing),
    remoteDataControl: optBool(o.remoteDataControl),
    configSync: optBool(o.configSync),
    ownRelay: optBool(o.ownRelay),
    dualRelay: optBool(o.dualRelay),
    multiRelay: optBool(o.multiRelay),
    relayMeasure: optBool(o.relayMeasure),
    remoteDownloadOnly: optBool(o.remoteDownloadOnly),
  };
}

// ---------------------------------------------------------------------------
// settings.get / settings.update / settings.changed
// ---------------------------------------------------------------------------

function lightModel(value: WireObject | undefined): HostLightModelConfig | undefined {
  if (value?.mode === 'small' || value?.mode === 'session') return { mode: value.mode };
  if (value?.mode !== 'pinned') return undefined;
  const agentId = str(value.agentId);
  const model = str(value.model);
  if (!agentId || !model.trim()) return undefined;
  return { mode: 'pinned', agentId, model };
}

function parseHostSettingsAgents(agents: WireObject | undefined): Record<string, HostSettingsAgent> | undefined {
  if (agents === undefined) return undefined;
  const out = new Map<string, HostSettingsAgent>();
  for (const [id, item] of Object.entries(agents)) {
    const entry = obj(item);
    if (entry === undefined) continue;
    const raw = entry.autoCompactThreshold;
    const autoCompactThreshold: AutoCompactThresholdValue | undefined =
      raw === false || (typeof raw === 'number' && Number.isInteger(raw) &&
        raw >= AGY_AUTO_COMPACT_MIN_PERCENT && raw <= AGY_AUTO_COMPACT_MAX_PERCENT)
        ? raw
        : undefined;
    const permissionModes = optBool(entry.permissionModes);
    if (autoCompactThreshold !== undefined || permissionModes !== undefined) {
      const agent: HostSettingsAgent = {};
      if (autoCompactThreshold !== undefined) agent.autoCompactThreshold = autoCompactThreshold;
      if (permissionModes !== undefined) agent.permissionModes = permissionModes;
      out.set(id, agent);
    }
  }
  return out.size > 0 ? Object.fromEntries(out) : undefined;
}

function parseIdleSessions(idle: WireObject | undefined): HostSettingsIdleSessions | undefined {
  if (idle === undefined) return undefined;
  const settings: HostSettingsIdleSessions = {
    release: str(idle.release),
    compact: optBool(idle.compact),
    compactMinPercent: optNum(idle.compactMinPercent),
    compactLeadMinutes: optNum(idle.compactLeadMinutes),
    compactShortCache: optBool(idle.compactShortCache),
  };
  const compactBotMain = optBool(idle.compactBotMain);
  if (compactBotMain !== undefined) settings.compactBotMain = compactBotMain;
  if (idle.enabled !== undefined) settings.enabled = bool(idle.enabled, true);
  if (idle.minutes !== undefined) settings.minutes = Math.round(num(idle.minutes, 30));
  if (idle.maxLive !== undefined) settings.maxLive = optNum(idle.maxLive);
  return settings;
}

export function parseHostSettings(raw: unknown): HostSettings | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const gen = obj(o.general) ?? {};
  const har = obj(o.harness) ?? {};
  const proxy = obj(o.proxy) ?? {};
  const term = obj(o.terminal) ?? {};
  const git = obj(o.git) ?? {};
  const limit = optNum(git.autoFixMaxFailures);
  const mcp = obj(o.mcp) ?? {};
  const upd = obj(o.updates) ?? {};
  const usage = obj(o.usage) ?? {};
  const rem = obj(o.remote) ?? {};
  const direct = obj(rem.direct) ?? {};
  const idle = obj(o.idleSessions);
  const wf = obj(o.workflow);
  const steps = optNum(wf?.maxWorkingSteps);
  const cloud = obj(o.cloud);
  const cua = obj(o.computerUse);
  const diag = obj(o.diagnostics);

  const addedAgents: HostAddedAgent[] = [];
  if (Array.isArray(o.addedAgents)) {
    for (let i = 0; i < o.addedAgents.length; i++) {
      const item = obj(o.addedAgents[i]);
      if (item === undefined) continue;
      const id = str(item.id);
      if (id.length === 0) continue;
      addedAgents.push({
        id,
        name: str(item.name) || id,
        command: str(item.command),
        args: strArray(item.args),
        env: strMap(item.env),
        color: optStr(item.color),
      });
    }
  }

  return {
    general: {
      locale: str(gen.locale),
      theme: str(gen.theme) || 'system',
      themeId: str(gen.themeId),
      defaultAgent: gen.defaultAgent === null ? '' : optStr(gen.defaultAgent),
      defaultAgentUnset: optStr(gen.defaultAgentUnset),
      lastUsedAgent: optTrimmedStr(gen.lastUsedAgent),
      sessionSort: str(gen.sessionSort),
      showAgentInList: bool(gen.showAgentInList, true),
      lightModel: lightModel(obj(gen.lightModel)),
      strictPermissions: optBool(gen.strictPermissions),
      agentPasswords: optBool(gen.agentPasswords),
      promptSuggestions: optBool(gen.promptSuggestions),
      sessionTitles: optBool(gen.sessionTitles),
      routinePausePercent: optNum(gen.routinePausePercent),
    },
    harness: {
      disabled: strArray(har.disabled),
      disabledProviders: strArray(har.disabledProviders),
      binaries: strMap(har.binaries),
      colors: strMap(har.colors),
      names: strMap(har.names),
      args: strMap(har.args),
      env: nestedStrMap(har.env),
      modes: strMap(har.modes),
      models: strMap(har.models),
      effort: strMap(har.effort),
    },
    agents: parseHostSettingsAgents(obj(o.agents)),
    addedAgents,
    agentOrder: Array.isArray(o.agentOrder) ? strArray(o.agentOrder) : undefined,
    startModes: strMap(o.startModes),
    disabledAgents: Array.isArray(o.disabledAgents) ? strArray(o.disabledAgents) : undefined,
    proxy: {
      mode: str(proxy.mode) || 'environment',
      url: str(proxy.url),
      noProxy: str(proxy.noProxy),
      applyToBrowser: bool(proxy.applyToBrowser, false),
    },
    terminal: {
      shell: str(term.shell),
      shellPath: str(term.shellPath),
      fontSize: num(term.fontSize, 13),
    },
    git: {
      commitStyle: str(git.commitStyle),
      prStyle: str(git.prStyle),
      worktreeRoot: str(git.worktreeRoot),
      backgroundFetch: optBool(git.backgroundFetch),
      autoFixMaxFailures: validAutoFixLimit(limit) ? limit : undefined,
      newSessionWorkspace: optStr(git.newSessionWorkspace),
    },
    mcp: {
      enabled: bool(mcp.enabled, true),
      disabledTools: strArray(mcp.disabledTools),
    },
    updates: {
      autoDownload: bool(upd.autoDownload, true),
      automatic: str(upd.automatic),
      channel: str(upd.channel) || 'stable',
    },
    usage: {
      enabled: bool(usage.enabled, true),
      alert: bool(usage.alert, true),
    },
    remote: {
      enabled: bool(rem.enabled, true),
      relay: bool(rem.relay, true),
      direct: bool(direct.enabled, true),
      directPort: Math.round(num(direct.port, 0)),
      lan: bool(direct.web, false),
      terminal: optBool(rem.terminal),
      preventSleep: optStr(rem.preventSleep),
      name: optStr(rem.name),
      discoverable: optBool(rem.discoverable),
      ownRelayEnabled: optBool(rem.ownRelayEnabled),
      ownRelay: optStr(rem.ownRelay) ?? optStr(obj(rem.ownRelay)?.url),
      ownRelayPin: optStr(rem.ownRelayPin) ?? optStr(obj(rem.ownRelay)?.pin),
      ownRelayAccessKeySet: optBool(rem.ownRelayAccessKeySet),
      ownRelayInsecure: optBool(rem.ownRelayInsecure),
      relayMode: isRelayRoutingMode(rem.relayMode) ? (rem.relayMode as RelayRoutingMode) : undefined,
      officialRelay: optBool(rem.officialRelay),
      communityRelay: optBool(rem.communityRelay),
      ownRelays: parseOwnRelayConfigs(rem.ownRelays),
      relayOrder: Array.isArray(rem.relayOrder)
        ? normalizeRelayOrder(strArray(rem.relayOrder), parseOwnRelayConfigs(rem.ownRelays) ?? [])
        : undefined,
      webhookRelayId: rem.webhookRelayId === null ? null : optStr(rem.webhookRelayId),
      allowUserForwards: optBool(rem.allowUserForwards),
      allowLanForwards: optBool(rem.allowLanForwards),
      inbox: obj(rem.inbox) !== undefined ? {
        dir: optStr(obj(rem.inbox)?.dir),
        requireConfirm: bool(obj(rem.inbox)?.requireConfirm, false),
      } : undefined,
    },
    idleSessions: parseIdleSessions(idle),
    workflow: wf !== undefined ? {
      enabled: bool(wf.enabled, true),
      maxWorkingSteps: steps !== undefined && Number.isInteger(steps) && steps >= 1 && steps <= 12 ? steps : undefined,
    } : undefined,
    cloud: cloud !== undefined ? { enabled: bool(cloud.enabled, true) } : undefined,
    computerUse: cua !== undefined ? {
      enabled: bool(cua.enabled, false),
      pauseOnUse: bool(cua.pauseOnUse, bool(cua.pauseOnUser, true)),
      stopShortcut: str(cua.stopShortcut),
      allowedApps: parseAllowedApps(cua.allowedApps ?? cua.alwaysAllowedApps),
    } : undefined,
    diagnostics: diag !== undefined ? { verboseUntil: optNum(diag.verboseUntil) } : undefined,
  };
}

export function encodeHostSettingsPatch(patch: HostSettingsPatch): WireObject {
  const out: WireObject = {};
  if (patch.general !== undefined) {
    const g: WireObject = {};
    if (patch.general.locale !== undefined) g.locale = patch.general.locale;
    if (patch.general.theme !== undefined) g.theme = patch.general.theme;
    if (patch.general.themeId !== undefined) g.themeId = patch.general.themeId;
    if (patch.general.defaultAgent !== undefined) g.defaultAgent = patch.general.defaultAgent || null;
    if (patch.general.defaultAgentUnset !== undefined) g.defaultAgentUnset = patch.general.defaultAgentUnset;
    if (patch.general.sessionSort !== undefined) g.sessionSort = patch.general.sessionSort;
    if (patch.general.showAgentInList !== undefined) g.showAgentInList = patch.general.showAgentInList;
    if (patch.general.lightModel !== undefined) g.lightModel = patch.general.lightModel;
    if (patch.general.strictPermissions !== undefined) g.strictPermissions = patch.general.strictPermissions;
    if (patch.general.agentPasswords !== undefined) g.agentPasswords = patch.general.agentPasswords;
    if (patch.general.promptSuggestions !== undefined) g.promptSuggestions = patch.general.promptSuggestions;
    if (patch.general.sessionTitles !== undefined) g.sessionTitles = patch.general.sessionTitles;
    out.general = g;
  }
  if (patch.agents !== undefined) {
    const agents: WireObject = {};
    const keys = Object.keys(patch.agents);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const entry = patch.agents[key];
      if (entry === undefined) continue;
      const item: WireObject = {};
      if (entry.enabled !== undefined) item.enabled = entry.enabled;
      if (entry.autoCompactThreshold !== undefined) item.autoCompactThreshold = entry.autoCompactThreshold;
      if (entry.uninstalled !== undefined) item.uninstalled = entry.uninstalled;
      if (Object.keys(item).length > 0) agents[key] = item;
    }
    if (Object.keys(agents).length > 0) out.agents = agents;
  }
  const disabled = patch.disabledAgents;
  if (disabled !== undefined) out.disabledAgents = Array.isArray(disabled) ? disabled : disabled.list;
  if (patch.startModes !== undefined) out.startModes = patch.startModes;
  if (patch.terminal !== undefined) out.terminal = { shellPath: patch.terminal.shellPath };
  if (patch.proxy !== undefined) {
    const p: WireObject = {};
    if (patch.proxy.mode !== undefined) p.mode = patch.proxy.mode;
    if (patch.proxy.mode === 'custom') {
      p.url = patch.proxy.url ?? '';
      p.noProxy = patch.proxy.noProxy ?? '';
      if (patch.proxy.applyToBrowser === true) p.applyToBrowser = true;
    }
    out.proxy = p;
  }
  if (patch.git !== undefined) {
    const g: WireObject = {};
    if (patch.git.commitStyle !== undefined) g.commitStyle = patch.git.commitStyle;
    if (patch.git.prStyle !== undefined) g.prStyle = patch.git.prStyle;
    if (patch.git.worktreeRoot !== undefined) g.worktreeRoot = patch.git.worktreeRoot;
    if (patch.git.backgroundFetch !== undefined) g.backgroundFetch = patch.git.backgroundFetch;
    if (validAutoFixLimit(patch.git.autoFixMaxFailures)) g.autoFixMaxFailures = patch.git.autoFixMaxFailures;
    out.git = g;
  }
  if (patch.mcp !== undefined) {
    const m: WireObject = {};
    if (patch.mcp.enabled !== undefined) m.enabled = patch.mcp.enabled;
    if (patch.mcp.disabledTools !== undefined) m.disabledTools = patch.mcp.disabledTools;
    out.mcp = m;
  }
  if (patch.updates !== undefined) {
    const u: WireObject = {};
    if (patch.updates.autoDownload !== undefined) u.autoDownload = patch.updates.autoDownload;
    if (patch.updates.automatic !== undefined) u.automatic = patch.updates.automatic;
    if (patch.updates.channel !== undefined) u.channel = patch.updates.channel;
    out.updates = u;
  }
  if (patch.usage !== undefined) {
    const u: WireObject = {};
    if (patch.usage.enabled !== undefined) u.enabled = patch.usage.enabled;
    if (patch.usage.alert !== undefined) u.alert = patch.usage.alert;
    out.usage = u;
  }
  if (patch.remote !== undefined) {
    const r: WireObject = {};
    if (patch.remote.enabled !== undefined) r.enabled = patch.remote.enabled;
    if (patch.remote.relay !== undefined) r.relay = patch.remote.relay;
    const direct: WireObject = {};
    if (patch.remote.direct !== undefined) direct.enabled = patch.remote.direct;
    if (patch.remote.lan !== undefined) direct.web = patch.remote.lan;
    if (patch.remote.directPort !== undefined) direct.port = patch.remote.directPort > 0 ? patch.remote.directPort : null;
    if (Object.keys(direct).length > 0) r.direct = direct;
    if (patch.remote.terminal !== undefined) r.terminal = patch.remote.terminal;
    if (patch.remote.discoverable !== undefined) r.discoverable = patch.remote.discoverable;
    if (patch.remote.ownRelayEnabled !== undefined) r.ownRelayEnabled = patch.remote.ownRelayEnabled;
    if (patch.remote.relayMode !== undefined) r.relayMode = patch.remote.relayMode;
    if (patch.remote.officialRelay !== undefined) r.officialRelay = patch.remote.officialRelay;
    if (patch.remote.communityRelay !== undefined) r.communityRelay = patch.remote.communityRelay;
    if (patch.remote.relayOrder !== undefined) r.relayOrder = patch.remote.relayOrder;
    if (patch.remote.webhookRelayId !== undefined) r.webhookRelayId = patch.remote.webhookRelayId;
    if (patch.remote.name !== undefined) r.name = patch.remote.name;
    if (patch.remote.allowUserForwards !== undefined) r.allowUserForwards = patch.remote.allowUserForwards;
    if (patch.remote.allowLanForwards !== undefined) r.allowLanForwards = patch.remote.allowLanForwards;
    if (patch.remote.inboxRequireConfirm !== undefined) r.inbox = { requireConfirm: patch.remote.inboxRequireConfirm };
    out.remote = r;
  }
  if (patch.idleSessions !== undefined) {
    const idle: WireObject = {};
    if (patch.idleSessions.enabled !== undefined) idle.enabled = patch.idleSessions.enabled;
    if (patch.idleSessions.release !== undefined) idle.release = patch.idleSessions.release;
    if (patch.idleSessions.minutes !== undefined) idle.minutes = patch.idleSessions.minutes;
    if (patch.idleSessions.maxLive !== undefined) idle.maxLive = patch.idleSessions.maxLive;
    if (patch.idleSessions.compact !== undefined) idle.compact = patch.idleSessions.compact;
    if (patch.idleSessions.compactBotMain !== undefined) idle.compactBotMain = patch.idleSessions.compactBotMain;
    if (patch.idleSessions.compactMinPercent !== undefined) idle.compactMinPercent = patch.idleSessions.compactMinPercent;
    if (patch.idleSessions.compactLeadMinutes !== undefined) idle.compactLeadMinutes = patch.idleSessions.compactLeadMinutes;
    if (patch.idleSessions.compactShortCache !== undefined) idle.compactShortCache = patch.idleSessions.compactShortCache;
    out.idleSessions = idle;
  }
  if (patch.workflow !== undefined) {
    const wf: WireObject = {};
    if (patch.workflow.enabled !== undefined) wf.enabled = patch.workflow.enabled;
    if (patch.workflow.maxWorkingSteps !== undefined) wf.maxWorkingSteps = patch.workflow.maxWorkingSteps;
    out.workflow = wf;
  }
  if (patch.cloud !== undefined) {
    const c: WireObject = {};
    if (patch.cloud.enabled !== undefined) c.enabled = patch.cloud.enabled;
    out.cloud = c;
  }
  if (patch.diagnostics !== undefined) {
    const d: WireObject = {};
    if (patch.diagnostics.verbose !== undefined) d.verbose = patch.diagnostics.verbose;
    if (patch.diagnostics.verboseUntil !== undefined) d.verboseUntil = patch.diagnostics.verboseUntil;
    out.diagnostics = d;
  }
  return out;
}

// ---------------------------------------------------------------------------
// diagnostics.* & host.report (iOS PR #90)
// ---------------------------------------------------------------------------

export function parseHostDiagnosticsStatus(raw: unknown): HostDiagnosticsStatus {
  const o = obj(raw) ?? {};
  const rec = obj(o.recording);
  const dbg = obj(o.debugMode) ?? obj(o.debug);
  let debugMode: HostDebugStatus | undefined = undefined;
  if (dbg !== undefined) {
    const inspectors: number[] = [];
    if (Array.isArray(dbg.inspectors)) {
      for (let i = 0; i < dbg.inspectors.length; i++) {
        const port = optNum(dbg.inspectors[i]);
        if (port !== undefined && port > 0) inspectors.push(Math.round(port));
      }
    }
    const cdpPort = optNum(dbg.cdpPort);
    const cdpKind = optStr(dbg.cdpKind);
    const file = optStr(dbg.file);
    if (cdpPort !== undefined || inspectors.length > 0 || file !== undefined || dbg.active === true || dbg.enabled === true) {
      debugMode = {
        cdpKind,
        cdpPort: cdpPort !== undefined ? Math.round(cdpPort) : undefined,
        inspectors,
        file,
      };
    }
  }
  return {
    recording: rec !== undefined && optNum(rec.startedAt) !== undefined
      ? { startedAt: num(rec.startedAt), sessionId: optStr(rec.sessionId) }
      : undefined,
    verboseUntil: optNum(o.verboseUntil),
    canClearVerbose: o.canClearVerbose === true,
    logsPath: optStr(o.logsPath),
    debugMode,
  };
}

export function parseDiagnosticsStopResult(raw: unknown): DiagnosticsStopRecordingResult {
  const o = obj(raw) ?? {};
  const spanObj = obj(o.span);
  let span: RecordedSpan | undefined = undefined;
  if (spanObj !== undefined && optNum(spanObj.from) !== undefined && optNum(spanObj.to) !== undefined) {
    span = { from: num(spanObj.from), to: num(spanObj.to) };
  }
  const statusObj = obj(o.status) ?? o;
  return {
    span,
    status: parseHostDiagnosticsStatus(statusObj),
  };
}

export function encodeReportRange(range: ReportRange): WireObject {
  if (range.kind === 'span' && range.from !== undefined && range.to !== undefined) {
    return { kind: 'span', from: Math.round(range.from), to: Math.round(range.to) };
  }
  const kind = range.kind === 'twoDays' ? 'twoDays' : range.kind === 'today' ? 'today' : 'hour';
  return { kind };
}

export function encodeReportExtra(extra: ReportExtra): string[] {
  const out: string[] = [];
  if (extra.titles) out.push('titles');
  if (extra.messages) out.push('messages');
  if (extra.verbose) out.push('verbose');
  if (extra.dumps) out.push('dumps');
  return out;
}

export function parseDeviceReport(raw: unknown): DeviceReport {
  const o = obj(raw) ?? {};
  const files: DeviceReportFile[] = [];
  if (Array.isArray(o.files)) {
    for (let i = 0; i < o.files.length; i++) {
      const f = obj(o.files[i]);
      if (f === undefined) continue;
      const name = str(f.name) || str(f.path);
      if (name.length === 0) continue;
      files.push({ name, size: Math.max(0, Math.round(num(f.size, 0))) });
    }
  }
  return {
    files,
    size: Math.max(0, Math.round(num(o.size, 0))),
    ref: optStr(o.ref),
    zipBase64: optStr(o.zip) ?? optStr(o.bytes),
  };
}

export function parseSubmittedReport(raw: unknown): SubmittedReport | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = optStr(o.id);
  if (id === undefined) return undefined;
  return { id, submittedAt: optStr(o.submittedAt) };
}

// ---------------------------------------------------------------------------
// computer.status (iOS PR #89)
// ---------------------------------------------------------------------------

function parseAllowedApps(raw: unknown): ComputerUseAllowedApp[] {
  if (!Array.isArray(raw)) return [];
  const out: ComputerUseAllowedApp[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item === 'string' && item.length > 0) {
      out.push({ id: item, name: item });
      continue;
    }
    const o = obj(item);
    if (o === undefined) continue;
    const id = optStr(o.id) ?? optStr(o.bundleId) ?? optStr(o.name);
    if (id === undefined) continue;
    out.push({ id, name: optStr(o.name) ?? id });
  }
  return out;
}

export function parseComputerUseStatus(raw: unknown): ComputerUseStatus {
  const o = obj(raw) ?? {};
  const accRaw = optStr(o.accessibility);
  const scrRaw = optStr(o.screenRecording);
  return {
    driver: bool(o.driver, false),
    accessibility: accRaw !== undefined ? parseComputerPermission(accRaw) : undefined,
    screenRecording: scrRaw !== undefined ? parseComputerPermission(scrRaw) : undefined,
    sessionType: optStr(o.sessionType),
    desktop: optStr(o.desktop),
  };
}

// ---------------------------------------------------------------------------
// updates.* & updates.changed (iOS PR #46)
// ---------------------------------------------------------------------------

function parseUpdateInitiator(raw: unknown): UpdateInitiator | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const kind = str(o.kind) || 'local';
  return {
    kind,
    deviceId: optStr(o.deviceId),
    deviceName: optStr(o.deviceName),
  };
}

function parseUpdateBusySummary(raw: unknown): UpdateBusySummary {
  const o = obj(raw) ?? {};
  return {
    sessions: Math.max(0, Math.round(num(o.sessions, 0))),
    waitableSessions: Math.max(0, Math.round(num(o.waitableSessions, 0))),
    terminals: Math.max(0, Math.round(num(o.terminals, 0))),
    unsavedFiles: Math.max(0, Math.round(num(o.unsavedFiles, 0))),
  };
}

function parseConfirmationChoices(raw: unknown): UpdateConfirmationAction[] {
  if (!Array.isArray(raw)) return ['now', 'cancel'];
  const out: UpdateConfirmationAction[] = [];
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (v === 'now' || v === 'whenIdle' || v === 'cancel') out.push(v);
  }
  return out;
}

function parseNotesMap(raw: unknown): Record<string, string[]> | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const out: Record<string, string[]> = {};
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    out[k] = strArray(o[k]);
  }
  return out;
}

export function parseHostUpdateStatus(raw: unknown): HostUpdateStatus {
  const o = obj(raw) ?? {};
  const stObj = obj(o.state);
  const rawKind = stObj !== undefined ? str(stObj.kind) : str(o.state);
  const validKinds: string[] = ['off', 'idle', 'checking', 'available', 'moving', 'downloading', 'ready', 'error'];
  const stateKind = (validKinds.includes(rawKind) ? rawKind : 'idle') as HostUpdateStateKind;

  const confObj = obj(o.confirmation);
  const confirmation: UpdateConfirmationRequest | undefined = confObj !== undefined && optStr(confObj.requestId) !== undefined ? {
    requestId: str(confObj.requestId),
    version: optStr(confObj.version),
    initiator: parseUpdateInitiator(confObj.initiator) ?? { kind: 'local' },
    busy: parseUpdateBusySummary(confObj.busy),
    choices: parseConfirmationChoices(confObj.choices),
    requestedAt: num(confObj.requestedAt, 0),
  } : undefined;

  const hcObj = obj(o.hostConfirmation);
  const hostConfirmation: UpdateHostConfirmation | undefined = hcObj !== undefined ? {
    platform: str(hcObj.platform),
    kind: str(hcObj.kind) || 'unknown',
    version: optStr(hcObj.version),
    initiator: parseUpdateInitiator(hcObj.initiator) ?? { kind: 'local' },
    startedAt: num(hcObj.startedAt, 0),
  } : undefined;

  const rwiObj = obj(o.restartWhenIdle);
  const restartWhenIdle: UpdateRestartWhenIdle | undefined = rwiObj !== undefined ? {
    sessions: Math.max(0, Math.round(num(rwiObj.sessions, 0))),
    terminals: Math.max(0, Math.round(num(rwiObj.terminals, 0))),
  } : undefined;

  const outObj = obj(o.outcome);
  const outcome: UpdateOutcome | undefined = outObj !== undefined ? {
    kind: str(outObj.kind) || 'failed',
    code: str(outObj.code) || 'unknown',
    message: optStr(outObj.message),
    requestId: optStr(outObj.requestId),
    by: optStr(outObj.by),
    at: num(outObj.at, 0),
  } : undefined;

  const stVersion = optStr(stObj?.version);
  return {
    stateKind,
    offReason: stateKind === 'off' ? optStr(stObj?.reason) : undefined,
    checkedAt: stateKind === 'idle' ? optNum(stObj?.checkedAt) : optNum(o.checkedAt),
    availableVersion: stateKind === 'available' ? (stVersion ?? optStr(o.availableVersion)) : optStr(o.availableVersion),
    availableMode: stateKind === 'available' ? (optStr(stObj?.mode) ?? 'install') : undefined,
    downloadUrl: stateKind === 'available' ? optStr(stObj?.downloadUrl) : undefined,
    movingVersion: stateKind === 'moving' ? stVersion : undefined,
    downloadingVersion: stateKind === 'downloading' ? stVersion : undefined,
    downloadingPercent: stateKind === 'downloading' ? optNum(stObj?.percent) : undefined,
    readyVersion: stateKind === 'ready' ? (stVersion ?? optStr(o.readyVersion)) : optStr(o.readyVersion),
    readyNotes: stateKind === 'ready' ? parseNotesMap(stObj?.notes) : undefined,
    errorMessage: stateKind === 'error' ? optStr(stObj?.message) : optStr(o.errorMessage),
    current: str(o.current) || str(o.currentVersion),
    mode: str(o.mode) || 'install',
    readOnly: bool(o.readOnly, false),
    updatedFrom: optStr(o.updatedFrom),
    dismissed: optStr(o.dismissed),
    manual: bool(o.manual, false),
    restartWhenIdle,
    phase: optStr(o.phase),
    requestId: optStr(o.requestId),
    initiator: parseUpdateInitiator(o.initiator),
    confirmation,
    hostConfirmation,
    outcome,
    progress: optNum(o.progress),
    moveFailed: bool(o.moveFailed, false),
    githubUnreachable: bool(o.githubUnreachable, false),
    replaces: optStr(o.replaces),
  };
}

// ---------------------------------------------------------------------------
// host.load.watch & host.load event (iOS PR #1)
// ---------------------------------------------------------------------------

export function parseHostLoad(raw: unknown): HostLoad | undefined {
  const outer = obj(raw);
  if (outer === undefined) return undefined;
  const o = obj(outer.load) ?? outer;
  const cpuObj = obj(o.cpu);
  const memObj = obj(o.memory);
  if (cpuObj === undefined || memObj === undefined) return undefined;
  const diskObj = obj(o.disk);
  const ioObj = obj(o.io);
  const netObj = obj(o.network);
  const batObj = obj(o.battery);
  const pwrObj = obj(o.power);

  const rawMemState = str(memObj.state);
  const memState: HostMemoryState = rawMemState === 'plenty' || rawMemState === 'tight' || rawMemState === 'critical'
    ? rawMemState : 'unknown';

  const memory: HostLoadMemory = {
    used: Math.max(0, num(memObj.used, 0)),
    total: Math.max(0, num(memObj.total, 0)),
    state: memState,
  };

  const disk: HostLoadDisk | undefined = diskObj !== undefined ? {
    name: str(diskObj.name),
    free: Math.max(0, num(diskObj.free, 0)),
    total: Math.max(0, num(diskObj.total, 0)),
  } : undefined;

  const io: HostLoadIO | undefined = ioObj !== undefined ? {
    readPerSecond: Math.max(0, num(ioObj.readPerSecond, 0)),
    writePerSecond: Math.max(0, num(ioObj.writePerSecond, 0)),
  } : undefined;

  const network: HostLoadNetwork | undefined = netObj !== undefined ? {
    receivePerSecond: Math.max(0, num(netObj.receivePerSecond, 0)),
    sendPerSecond: Math.max(0, num(netObj.sendPerSecond, 0)),
  } : undefined;

  const battery: HostBattery | undefined = batObj !== undefined ? {
    percent: optNum(batObj.percent),
    charging: bool(batObj.charging, false),
    onBattery: bool(batObj.onBattery, false),
    minutesLeft: optNum(batObj.minutesLeft),
  } : undefined;

  const rawBatState = optStr(pwrObj?.batteryState);
  const batPowerState: HostBatteryPowerState | undefined =
    rawBatState === 'charging' || rawBatState === 'discharging' || rawBatState === 'idle' ? rawBatState : undefined;

  const power = pwrObj !== undefined ? sanitizePowerLoad(
    optNum(pwrObj.systemWatts),
    optNum(pwrObj.cpuWatts),
    optNum(pwrObj.batteryWatts),
    batPowerState,
  ) : undefined;

  return {
    at: num(o.at, Date.now()),
    cpu: {
      percent: Math.min(100, Math.max(0, num(cpuObj.percent, 0))),
      cores: Math.max(1, Math.round(num(cpuObj.cores, 1))),
    },
    memory,
    disk,
    io,
    network,
    battery,
    power,
    container: bool(o.container, false),
  };
}

// ---------------------------------------------------------------------------
// sharing.* & sharing.changed
// ---------------------------------------------------------------------------

function shareAccess(value: unknown): ShareAccess {
  if (value === 'private' || value === 'code' || value === 'public') return value;
  throw new Error('Invalid sharing access');
}

function parsePublishedArtifact(raw: unknown): PublishedArtifact | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = optStr(o.id);
  const url = optStr(o.url);
  if (!id?.trim() || !url?.trim()) return undefined;
  const rawTarget = str(o.target);
  const target: SharingTarget = rawTarget === 'cloudflare' ? 'cloudflare' : rawTarget === 'kettu' || rawTarget.length === 0 ? 'kettu' : 'other';
  const uncertain = optStr(o.unconfirmed);
  return {
    id,
    url,
    version: Math.max(1, Math.round(num(o.version, 1))),
    publishedAt: num(o.publishedAt, 0),
    target,
    otherAccount: bool(o.otherAccount, false),
    accountEmail: optStr(o.accountEmail),
    access: shareAccess(o.access),
    takenDown: optBool(o.takenDown),
    unconfirmed: uncertain === 'private' || uncertain === 'code' || uncertain === 'public' ? uncertain : undefined,
    code: uncertain === undefined && o.takenDown !== true ? optStr(o.code) : undefined,
    codeLocked: bool(o.codeLocked, false),
  };
}

export function parseSharingStatus(raw: unknown): SharingStatus {
  const o = obj(raw);
  const kObj = obj(o?.kettu);
  if (!o || !kObj || !Array.isArray(o.published)) throw new Error('Missing sharing status');
  const accObj = obj(kObj.account);
  const storObj = obj(kObj.storage);
  const cfObj = obj(o.cloudflare);
  const autoObj = obj(o.auto);

  const published: PublishedArtifact[] = [];
  for (let i = 0; i < o.published.length; i++) {
    const item = parsePublishedArtifact(o.published[i]);
    if (!item) throw new Error('Missing published page');
    published.push(item);
  }

  const unanswered: UnansweredArtifact[] = [];
  if (o.unanswered !== undefined) {
    if (!Array.isArray(o.unanswered)) throw new Error('Invalid unanswered list');
    for (let i = 0; i < o.unanswered.length; i++) {
      const entry = obj(o.unanswered[i]);
      const id = optStr(entry?.id);
      if (!entry || !id?.trim()) throw new Error('Missing unanswered page');
      unanswered.push({
        id,
        access: entry.access === undefined ? undefined : shareAccess(entry.access),
        otherAccount: optBool(entry.otherAccount),
        unmatched: optBool(entry.unmatched),
      });
    }
  }

  const blocked: SharingAutoBlocked[] = [];
  if (autoObj !== undefined && Array.isArray(autoObj.blocked)) {
    const rawBlocked = autoObj.blocked as unknown[];
    for (let i = 0; i < rawBlocked.length; i++) {
      const b = obj(rawBlocked[i]);
      if (b === undefined) continue;
      const id = optStr(b.id);
      if (id !== undefined) blocked.push({ id, reason: str(b.reason) || 'blocked' });
    }
  }

  return {
    unanswered: unanswered.length > 0 ? unanswered : undefined,
    kettu: {
      offered: optBool(kObj.offered),
      unreached: optBool(kObj.unreached),
      accountEmail: optStr(accObj?.email),
      storage: storObj !== undefined ? { used: num(storObj.used, 0), limit: num(storObj.limit, 0) } : undefined,
    },
    cloudflare: cfObj !== undefined && optStr(cfObj.accountId) !== undefined ? {
      accountId: str(cfObj.accountId),
      subdomain: str(cfObj.subdomain),
      plainText: bool(cfObj.plainText, false),
    } : undefined,
    published,
    auto: autoObj !== undefined ? { enabled: bool(autoObj.enabled, false), blocked } : undefined,
  };
}

export function parseCloudflareConnectResult(raw: unknown): CloudflareConnectionResult {
  const o = obj(raw) ?? {};
  if (Array.isArray(o.accounts)) {
    const choices: CloudflareAccountChoice[] = [];
    for (let i = 0; i < o.accounts.length; i++) {
      const item = obj(o.accounts[i]);
      if (item === undefined) continue;
      const id = optStr(item.id);
      if (id === undefined) continue;
      choices.push({ id, name: str(item.name) || id, subdomain: optStr(item.subdomain) });
    }
    return { choices };
  }
  if (o.status !== undefined) {
    return { connected: parseSharingStatus(o.status) };
  }
  return {
    failedReason: optStr(o.failed) ?? 'failed',
    failedMessage: optStr(o.message),
  };
}

// ---------------------------------------------------------------------------
// plugins.* & plugins.changed
// ---------------------------------------------------------------------------

function parsePluginItems(raw: unknown): PluginItem[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = obj(raw[i]);
    if (item === undefined) continue;
    const name = optStr(item.name);
    if (name === undefined) continue;
    out.push({
      name,
      title: optStr(item.title),
      description: str(item.description),
      path: str(item.path),
    });
  }
  return out;
}

function parsePluginSettingValue(v: unknown): PluginSettingValue | undefined {
  if (typeof v === 'boolean') return { kind: 'bool', boolValue: v };
  if (typeof v === 'string') return { kind: 'text', textValue: v };
  return undefined;
}

function parsePluginSettings(raw: unknown): PluginSetting[] {
  return parsePluginSettingsList(raw);
}

export function parseInstalledPlugin(raw: unknown): InstalledYuyuPlugin | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = optStr(o.id);
  if (id === undefined) return undefined;
  const srcObj = obj(o.source) ?? {};
  const srcKindStr = str(srcObj.kind);
  const source: PluginSource = srcKindStr === 'github'
    ? { kind: 'github', url: str(srcObj.url) }
    : srcKindStr === 'kettu'
      ? { kind: 'kettu', id: str(srcObj.id) }
      : { kind: 'local', path: str(srcObj.path) };

  const cObj = obj(o.contents) ?? {};
  const servers: PluginServer[] = [];
  if (Array.isArray(cObj.servers)) {
    for (let i = 0; i < cObj.servers.length; i++) {
      const s = obj(cObj.servers[i]);
      if (s === undefined) continue;
      const name = optStr(s.name);
      if (name === undefined) continue;
      servers.push({ name, type: str(s.type) || 'stdio', runs: str(s.runs) });
    }
  }
  const scriptObj = obj(cObj.script);
  const channels: PluginChannelDecl[] = [];
  const channelKinds: Record<string, string[]> = {};
  const choices = obj(o.channelKinds);
  if (Array.isArray(cObj.channels)) {
    for (const rawChannel of cObj.channels) {
      const channel = obj(rawChannel);
      const key = optStr(channel?.id);
      if (!channel || !key || key === '__proto__' || channels.some((c: PluginChannelDecl): boolean => c.id === key)) continue;
      channels.push({ id: key, title: strMap(channel.title), description: strMap(channel.description) });
      const selected = strArray(choices?.[key]);
      channelKinds[key] = PLUGIN_NOTICE_KINDS.filter((kind: string): boolean => selected.includes(kind));
    }
  }
  const contents: PluginContents = {
    channels,
    name: str(cObj.name) || id,
    title: str(cObj.title) || str(cObj.name) || id,
    description: str(cObj.description),
    version: optStr(cObj.version),
    author: optStr(cObj.author),
    homepage: optStr(cObj.homepage),
    repository: optStr(cObj.repository),
    license: optStr(cObj.license),
    titles: strMap(cObj.titles),
    descriptions: strMap(cObj.descriptions),
    kettu: optStr(cObj.kettu),
    icon: optStr(cObj.icon),
    skills: parsePluginItems(cObj.skills),
    servers,
    commands: parsePluginItems(cObj.commands),
    roles: parsePluginItems(cObj.roles),
    workflows: parsePluginItems(cObj.workflows),
    themes: parsePluginItems(cObj.themes),
    templates: parsePluginItems(cObj.templates),
    script: scriptObj !== undefined ? { entry: str(scriptObj.entry), api: Math.round(num(scriptObj.api, 1)) } : undefined,
    memoryBackend: cObj.memoryBackend === null ? null : parsePluginMemoryBackendDecl(cObj.memoryBackend),
    permissions: strArray(cObj.permissions),
    settings: parsePluginSettings(cObj.settings),
    warnings: strArray(cObj.warnings),
  };

  const prevObj = obj(o.previous);
  const heldObj = obj(o.held);
  const available = obj(o.availableUpdate);
  let heldAllows: PluginAllowanceItem[] | undefined = undefined;
  if (heldObj !== undefined && Array.isArray(heldObj.allows)) {
    const parsedAllows: PluginAllowanceItem[] = [];
    for (let i = 0; i < heldObj.allows.length; i++) {
      const aObj = obj(heldObj.allows[i]);
      if (aObj === undefined) continue;
      const itemRaw = str(aObj.item);
      const kindRaw = str(aObj.kind);
      const kind: 'tool' | 'field' | 'runs' | 'unknown' =
        kindRaw === 'tool' || kindRaw === 'field' || kindRaw === 'runs' || kindRaw === 'unknown'
          ? kindRaw
          : 'unknown';
      parsedAllows.push({
        item: itemRaw === 'command' ? 'command' : 'skill',
        name: str(aObj.name),
        kind,
        what: str(aObj.what),
        high: bool(aObj.high, false) || kind === 'unknown' || kind === 'runs',
      });
    }
    if (parsedAllows.length > 0) heldAllows = parsedAllows;
  }
  const held: PluginHeldUpdate | undefined = heldObj !== undefined ? {
    version: optStr(heldObj.version),
    revision: str(heldObj.revision),
    updateToken: optStr(heldObj.updateToken),
    hasContents: heldObj.contents !== undefined,
    hasServerChanges: Array.isArray(heldObj.servers) && heldObj.servers.length > 0,
    script: bool(heldObj.script, false),
    permissions: strArray(heldObj.permissions),
    declared: Array.isArray(heldObj.declared) ? strArray(heldObj.declared) : undefined,
    allows: heldAllows,
    native: heldObj.native === true ? true : undefined,
    foundAt: num(heldObj.foundAt, 0),
  } : undefined;

  const values: Record<string, PluginSettingValue> = {};
  const valsObj = obj(o.values);
  if (valsObj !== undefined) {
    const keys = Object.keys(valsObj);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const parsedVal = parsePluginSettingValue(valsObj[k]);
      if (parsedVal !== undefined) values[k] = parsedVal;
    }
  }

  const activeMemoryLayers = Array.isArray(o.activeMemoryLayers)
    ? parseMemoryLayers(o.activeMemoryLayers)
    : undefined;

  const plugin: InstalledYuyuPlugin = {
    id,
    channelKinds,
    source,
    development: bool(o.development, false),
    enabled: bool(o.enabled, true),
    installedAt: num(o.installedAt, 0),
    updatedAt: num(o.updatedAt, 0),
    revision: optStr(o.revision),
    origin: optStr(o.origin),
    contents,
    previousVersion: optStr(prevObj?.version),
    previousRevision: optStr(prevObj?.revision),
    held,
    availableUpdate: available !== undefined ? {
      revision: str(available.revision),
      version: optStr(available.version),
    } : undefined,
    updateError: optStr(o.updateError),
    values,
    secretsSet: strArray(o.secretsSet),
    scriptState: optStr(o.scriptState),
  };
  if (activeMemoryLayers !== undefined && activeMemoryLayers.length > 0) {
    plugin.activeMemoryLayers = activeMemoryLayers;
  }
  return plugin;
}

export function parseInstalledPlugins(raw: unknown): InstalledYuyuPlugin[] {
  const list = Array.isArray(raw) ? raw : (Array.isArray(obj(raw)?.plugins) ? (obj(raw)!.plugins as unknown[]) : []);
  const out: InstalledYuyuPlugin[] = [];
  for (let i = 0; i < list.length; i++) {
    const parsed = parseInstalledPlugin(list[i]);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

// ---------------------------------------------------------------------------
// remote.* (Activity, Relays, Own Relay)
// ---------------------------------------------------------------------------

/** What a paired device did, newest first; undefined when the answer is no record. */
export function parseDeviceActivityList(raw: unknown): DeviceActivityEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: DeviceActivityEntry[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = obj(raw[i]);
    if (item === undefined) continue;
    out.push({
      at: num(item.at, 0),
      kind: str(item.kind),
      from: optStr(item.from),
      to: optStr(item.to),
      title: optStr(item.title),
      projectPath: optStr(item.projectPath),
    });
  }
  return out;
}

function parseOwnRelayConfigs(raw: unknown): OwnRelayConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: OwnRelayConfig[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = obj(raw[i]);
    if (item === undefined) continue;
    const id = optStr(item.id);
    const url = optStr(item.url);
    if (id === undefined || url === undefined) continue;
    const rawName = item.name;
    const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : null;
    const rawPin = item.pin;
    const pin = typeof rawPin === 'string' && rawPin.trim().length > 0 ? rawPin.trim() : null;
    out.push({
      id,
      name,
      url: parseHttpOrigin(url)?.origin ?? url,
      pin,
      enabled: bool(item.enabled, true),
    });
  }
  return out;
}

export function parseOwnRelayCheck(raw: unknown): OwnRelayCheck {
  const o = obj(raw) ?? {};
  const features = strArray(o.features);
  const problem = optStr(o.problem);
  return {
    ok: bool(o.ok, false),
    id: optStr(o.id),
    url: optStr(o.url),
    version: optStr(o.version),
    pin: optStr(o.pin),
    tls: optBool(o.tls),
    features: features.length > 0 ? features : undefined,
    problem,
    error: optStr(o.error) ?? optStr(o.message) ?? problem,
    code: optStr(o.code) ?? problem,
  };
}

export function parseRelayRegionSamples(
  raw: unknown,
  language: string = 'en',
  fallbackMain: string = 'Main relay',
  fallbackOfficial: string = 'Official relay',
): RelayRegionSample[] {
  const list = Array.isArray(raw) ? raw : (Array.isArray(obj(raw)?.regions) ? (obj(raw)!.regions as unknown[]) : []);
  const out: RelayRegionSample[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = obj(list[i]);
    if (item === undefined) continue;
    const url = optStr(item.url) ?? '';
    const rawId = optStr(item.id);
    if (url.length === 0 && rawId === undefined) continue;
    const origin = url.length > 0 ? (parseHttpOrigin(url)?.origin ?? url) : '';
    // Never fall back to a raw URL, hostname, or bare IP for the sample id or visible label.
    const safeId = rawId !== undefined && !isRawOfficialEndpoint(rawId)
      ? rawId
      : (origin === RELAY_URL ? 'main' : `region-${i + 1}`);
    const rawName = optStr(item.label) ?? optStr(item.name) ?? '';
    const names = strMap(item.names);
    const safeLabel = safeOfficialRegionName(
      rawName,
      names,
      language,
      origin,
      fallbackMain,
      fallbackOfficial,
    );
    const rawGroup = optStr(item.group);
    const group: RelayGroup | 'main' | undefined = safeId === 'main' || origin === RELAY_URL
      ? 'main'
      : (rawGroup !== undefined && isRelayGroup(rawGroup) ? rawGroup : undefined);
    out.push({
      id: safeId,
      label: safeLabel,
      url,
      rttMs: optNum(item.rttMs) ?? optNum(item.rtt),
      reachable: bool(item.reachable, optNum(item.rttMs) !== undefined || optNum(item.rtt) !== undefined),
      selected: optBool(item.selected),
      group,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// notifications.get / notifications.set (Full choices)
// ---------------------------------------------------------------------------

export function parseHostNotificationsState(raw: unknown): HostNotificationsState {
  const o = obj(raw) ?? {};
  const c = obj(o.choices) ?? {};
  const target = obj(o.target);
  const hostObj = obj(o.host);

  const choices: HostNotificationChoices = {
    permission: optBool(c.permission),
    turnEnded: optBool(c.turnEnded),
    errors: optBool(c.errors),
    routines: optBool(c.routines),
    onlyAway: bool(c.onlyAway, true),
    details: bool(c.details, true),
    muted: strArray(c.muted),
    updates: optBool(c.updates),
    planLimits: optBool(c.planLimits),
    subscriptionExpiry: optBool(c.subscriptionExpiry),
    liveActivityProgress: optBool(c.liveActivityProgress),
    tasks: optBool(c.tasks),
    device: optBool(c.device),
  };

  return {
    choices,
    hasTarget: target !== undefined && (target.apns === true || target.push === true || target.fcm === true || target.hms === true),
    signedIn: bool(o.signedIn, false),
    hostId: optStr(hostObj?.id),
  };
}

export function encodeNotificationsPatch(patch: HostNotificationsPatch): WireObject {
  const choices: WireObject = {};
  if (patch.permission !== undefined) choices.permission = patch.permission;
  if (patch.turnEnded !== undefined) choices.turnEnded = patch.turnEnded;
  if (patch.errors !== undefined) choices.errors = patch.errors;
  if (patch.routines !== undefined) choices.routines = patch.routines;
  if (patch.onlyAway !== undefined) choices.onlyAway = patch.onlyAway;
  if (patch.details !== undefined) choices.details = patch.details;
  if (patch.muted !== undefined) choices.muted = patch.muted;
  if (patch.updates !== undefined) choices.updates = patch.updates;
  if (patch.planLimits !== undefined) choices.planLimits = patch.planLimits;
  if (patch.subscriptionExpiry !== undefined) choices.subscriptionExpiry = patch.subscriptionExpiry;
  if (patch.liveActivityProgress !== undefined) choices.liveActivityProgress = patch.liveActivityProgress;
  if (patch.tasks !== undefined) choices.tasks = patch.tasks;
  if (patch.device !== undefined) choices.device = patch.device;
  return { choices };
}

// ---------------------------------------------------------------------------
// sessions.idleRelease
// ---------------------------------------------------------------------------

export function parseIdleReleaseState(raw: unknown): IdleReleaseState {
  const o = obj(raw) ?? {};
  const rule = obj(o.rule);
  const rules: IdleReleaseRule[] = [];
  if (Array.isArray(o.rules)) {
    for (let i = 0; i < o.rules.length; i++) {
      const r = obj(o.rules[i]);
      if (r === undefined) continue;
      rules.push({
        id: optStr(r.id) ?? `rule-${i}`,
        label: str(r.label) || str(r.name),
        active: bool(r.active, true),
      });
    }
  }
  return {
    enabled: bool(o.enabled, true),
    minutes: Math.round(num(o.minutes, 30)),
    maxLive: optNum(o.maxLive),
    liveCount: Math.max(0, Math.round(num(o.liveCount, 0))),
    releasedCount: Math.max(0, Math.round(num(o.releasedCount, 0))),
    rules,
    rule: rule === undefined ? undefined : {
      outOfView: num(rule.outOfView, 0), inView: num(rule.inView, 0), limit: optNum(rule.limit) ?? null,
    },
  };
}
