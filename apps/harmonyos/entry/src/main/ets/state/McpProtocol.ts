// Pure TS wire protocol builders & parsers for Pillar 5 — Full MCP Library, Server Inspector,
// Tool-Diff Review, Terminal & Apps Sync, Keys/OAuth, Session MCP, and real-time `market.*` events.

import { orderedContents } from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceRedesign';
import type {
  McpAgentCost,
  McpCallRecord,
  McpCheck,
  McpCheckState,
  McpConfigSource,
  McpConnectStart,
  McpDiscoveryFileError,
  McpDiscoveryResult,
  McpDiscoveryRowFull,
  McpDiscoverySourceFull,
  McpImportChoice,
  McpInstanceInfo,
  McpLibraryServer,
  McpMarketConnection,
  McpOpenConnectResult,
  McpProjectsScope,
  McpRunConfig,
  McpServerInsight,
  McpServerLog,
  McpServerSpec,
  McpSpecHeaderOrEnv,
  McpStatusPlace,
  McpStatusResult,
  McpStatusServer,
  McpStatusTool,
  McpTerminalBackup,
  McpTerminalDrift,
  McpTerminalFileChange,
  McpTerminalOffPlan,
  McpTerminalPlan,
  McpTerminalPlanEntry,
  McpTerminalPlanImport,
  McpTerminalRow,
  McpToolChangesFull,
  McpToolDefinition,
  McpToolDiff,
  McpToolGuardMode,
  McpToolInfo,
  McpToolParamSpec,
} from '../../../../../yuyu_kit/src/main/ets/index';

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

function num(v: unknown, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function strArr(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') out.push(v[i] as string);
  }
  return out;
}

// MARK: - Specs, Servers & Checks Parsers

export function buildDetectSignInParams(url: string): Object {
  return { url, headers: [] };
}

export function parseDetectedSignIn(raw: Object | null): 'browser' | 'device' | 'agent' | 'failed' {
  const oauth = obj(raw)?.oauth;
  if (oauth === null) return 'agent';
  const flow = obj(oauth)?.flow;
  return flow === 'browser' || flow === 'device' ? flow : 'failed';
}

export function parseMcpSpec(raw: unknown): McpServerSpec {
  const o = obj(raw);
  const rawType = str(o?.type);
  const type: 'stdio' | 'http' | 'sse' = rawType === 'http' || rawType === 'sse' ? rawType : 'stdio';
  const headers: McpSpecHeaderOrEnv[] = [];
  const env: McpSpecHeaderOrEnv[] = [];
  const parsePairs = (rawList: unknown, target: McpSpecHeaderOrEnv[]): void => {
    if (Array.isArray(rawList)) {
      for (let i = 0; i < rawList.length; i++) {
        const it = obj(rawList[i]);
        if (it === undefined) continue;
        const name = str(it.name);
        if (name.length === 0) continue;
        target.push({
          name,
          value: optStr(it.value),
          input: it.input === true || it.isSecret === true,
          secret: it.secret === true || it.isSecret === true,
          description: optStr(it.description),
        });
      }
    } else {
      const rec = obj(rawList);
      if (rec !== undefined) {
        const keys = Object.keys(rec);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          const val = rec[k];
          if (typeof val === 'string') {
            target.push({ name: k, value: val, input: false });
          } else {
            const vo = obj(val);
            if (vo !== undefined) {
              target.push({
                name: k,
                value: optStr(vo.value),
                input: vo.input === true,
                secret: vo.secret === true,
                description: optStr(vo.description),
              });
            }
          }
        }
      }
    }
  };
  parsePairs(o?.headers, headers);
  parsePairs(o?.env, env);
  const oauthObj = obj(o?.oauth);
  const rawFlow = optStr(oauthObj?.flow);
  const oauthFlow: 'browser' | 'device' | undefined = rawFlow === 'browser' || rawFlow === 'device' ? rawFlow : undefined;
  return {
    type,
    command: optStr(o?.command),
    args: strArr(o?.args),
    url: optStr(o?.url),
    transport: optStr(o?.transport),
    oauthFlow,
    headers,
    env,
  };
}

function parseConfigSource(raw: unknown): McpConfigSource | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const path = str(o.path);
  if (path.length === 0) return null;
  return {
    path,
    agentId: optStr(o.agentId),
    app: optStr(o.app),
    project: optStr(o.project),
    entryName: optStr(o.entryName),
  };
}

// Only an absent scope means all projects. Never label a partial list as complete.
export function mcpScopeReadable(server: McpLibraryServer): boolean {
  const raw = obj(server.raw)?.projects;
  if (raw === undefined) return true;
  const paths = obj(raw)?.paths;
  return server.projects !== undefined && Array.isArray(paths) &&
    paths.length === server.projects.paths.length && server.projects.paths.every(path => path.length > 0);
}

export function parseMcpLibraryServer(raw: unknown): McpLibraryServer | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const id = str(o.id);
  const name = str(o.name);
  if (id.length === 0 || name.length === 0) return null;
  const spec = parseMcpSpec(o.spec);
  const runObj = obj(o.run);
  const rawMode = str(runObj?.mode);
  const mode: 'session' | 'folder' | 'all' | 'agent' =
    rawMode === 'folder' || rawMode === 'all' || rawMode === 'agent' ? rawMode : 'session';
  const defaultStart = spec.type === 'http' || spec.type === 'sse' ? 60 : 30;
  const run: McpRunConfig = {
    mode,
    idleMinutes: Math.max(1, Math.round(num(runObj?.idleMinutes, 10))),
    startSeconds: Math.max(5, Math.round(num(runObj?.startSeconds, defaultStart))),
  };
  const projObj = obj(o.projects);
  const projects: McpProjectsScope | undefined = projObj !== undefined && (projObj.mode === 'only' || projObj.mode === 'except')
    ? { mode: projObj.mode, paths: strArr(projObj.paths) }
    : undefined;
  const importedFrom: McpConfigSource[] = [];
  if (Array.isArray(o.importedFrom)) {
    for (let i = 0; i < o.importedFrom.length; i++) {
      const s = parseConfigSource(o.importedFrom[i]);
      if (s !== null) importedFrom.push(s);
    }
  }
  const agents: 'all' | string[] = o.agents === 'all' ? 'all' : (Array.isArray(o.agents) ? strArr(o.agents) : 'all');
  const terminal: boolean | undefined = typeof o.terminal === 'boolean' ? o.terminal : undefined;
  return {
    id,
    name,
    title: str(o.title) || name,
    source: str(o.source, 'manual'),
    version: typeof o.version === 'string' ? o.version : null,
    site: optStr(o.site),
    spec,
    agents,
    on: o.on !== false,
    run,
    toolsOff: strArr(o.toolsOff),
    projects,
    importedFrom,
    terminal,
    raw: o as Object,
  };
}

export interface McpInstallChange {
  hostId: string;
  id: string;
  previous: Object | null;
  written: Object;
  writtenRevision?: string;
  verified: boolean;
  restorePending: boolean;
  restoring?: Promise<void>;
  onRestored?: () => void;
  checkKeys?: boolean;
}

function serverFields(server: Object): Record<string, Object> {
  const saved = server as Record<string, Object>;
  const fields: Record<string, Object> = {};
  for (const key of Object.keys(saved)) {
    if (key !== 'keyTargets') fields[key] = saved[key];
  }
  return fields;
}

/** The host derives key targets independently of the submitted server, including on restore. */
export function matchesMcpInstall(written: Object, submitted: Object): boolean {
  return orderedContents(serverFields(written)) === orderedContents(serverFields(submitted));
}

/** An incomplete list cannot prove absence or be sent back as a legacy full patch. */
export function mcpInstallServers(settings: Object | null): McpLibraryServer[] | null {
  const list = obj(obj(settings)?.marketplace)?.mcp;
  if (!Array.isArray(list)) return null;
  const servers = parseMcpLibraryServersFromSettings(settings);
  if (servers.length !== list.length || new Set(servers.map((s: McpLibraryServer): string => s.id)).size !== list.length) {
    return null;
  }
  return servers;
}

export function parseMcpLibraryServersFromSettings(rawSettings: unknown): McpLibraryServer[] {
  const s = obj(rawSettings);
  const market = obj(s?.marketplace);
  const list = market?.mcp;
  if (!Array.isArray(list)) return [];
  const versions = obj(s?.mcpKeyTargetVersions);
  const revisions = obj(s?.mcpServerRevisions);
  const out: McpLibraryServer[] = [];
  for (let i = 0; i < list.length; i++) {
    const parsed = parseMcpLibraryServer(list[i]);
    if (parsed === null) continue;
    if (versions) parsed.keyTargetVersion = optStr(versions[parsed.id]);
    const revision = optStr(revisions?.[parsed.id]);
    if (revision && /^[a-f0-9]{64}$/.test(revision)) parsed.serverRevision = revision;
    out.push(parsed);
  }
  return out;
}

/**
 * Builds lossless wire server JSON for `settings.update` `mcpEdit.put` preserving unknown keys,
 * emitting explicit `version: null`, and trimming default `run` / empty `toolsOff` per iOS spec.
 */
export function encodeMcpLibraryServerForPut(server: McpLibraryServer): Object {
  const base: WireObject = {};
  const rawObj = obj(server.raw);
  if (rawObj !== undefined) {
    const keys = Object.keys(rawObj);
    for (let i = 0; i < keys.length; i++) base[keys[i]] = rawObj[keys[i]];
  }
  base.id = server.id;
  base.name = server.name;
  base.title = server.title;
  base.source = server.source;
  base.version = server.version;
  base.agents = server.agents;
  base.on = server.on;

  const existingSpec = obj(base.spec) ?? {};
  const nextSpec: WireObject = {};
  const specKeys = Object.keys(existingSpec);
  for (let i = 0; i < specKeys.length; i++) nextSpec[specKeys[i]] = existingSpec[specKeys[i]];
  nextSpec.type = server.spec.type;
  if (server.spec.type === 'stdio') {
    if (server.spec.command !== undefined) nextSpec.command = server.spec.command;
    nextSpec.args = server.spec.args;
  } else if (server.spec.url !== undefined) {
    nextSpec.url = server.spec.url;
    if (server.spec.oauthFlow !== undefined) {
      const oauth = obj(existingSpec.oauth) ?? {};
      const nextOAuth: WireObject = {};
      for (const key of Object.keys(oauth)) nextOAuth[key] = oauth[key];
      nextOAuth.flow = server.spec.oauthFlow;
      nextSpec.oauth = nextOAuth;
    }
  }
  base.spec = nextSpec;

  const defaultStart = server.spec.type === 'http' || server.spec.type === 'sse' ? 60 : 30;
  const trimmedRun: WireObject = {};
  const oldRun = obj(base.run);
  if (oldRun) {
    for (const key of Object.keys(oldRun)) {
      if (key !== 'mode' && key !== 'idleMinutes' && key !== 'startSeconds') trimmedRun[key] = oldRun[key];
    }
  }
  if (server.run.mode !== 'session') trimmedRun.mode = server.run.mode;
  if (server.run.idleMinutes !== 10) trimmedRun.idleMinutes = server.run.idleMinutes;
  if (server.run.startSeconds !== defaultStart) trimmedRun.startSeconds = server.run.startSeconds;
  if (Object.keys(trimmedRun).length > 0) base.run = trimmedRun;
  else delete base.run;

  if (server.toolsOff.length > 0) base.toolsOff = server.toolsOff;
  else delete base.toolsOff;

  if (server.projects !== undefined) {
    const projects: WireObject = {};
    const previous = obj(base.projects);
    if (previous) {
      for (const key of Object.keys(previous)) projects[key] = previous[key];
    }
    projects.mode = server.projects.mode;
    projects.paths = server.projects.paths;
    base.projects = projects;
  }

  if (typeof server.terminal === 'boolean') base.terminal = server.terminal;
  else delete base.terminal;

  return base as Object;
}

/** Keep the original representation of every field this edit left alone, including omitted defaults. */
export function legacyMcpEntry(server: McpLibraryServer): Object {
  const original = parseMcpLibraryServer(server.raw);
  if (!original) throw new Error('Invalid MCP entry');
  const before = encodeMcpLibraryServerForPut(original) as WireObject;
  const after = encodeMcpLibraryServerForPut(server) as WireObject;
  const result: WireObject = { ...obj(server.raw) };
  for (const key of Object.keys(before)) {
    if (!(key in after)) delete result[key];
  }
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) result[key] = after[key];
  }
  return result;
}

export function buildMcpEditPutParams(servers: McpLibraryServer[]): Object {
  return {
    patch: {
      marketplace: {
        mcpEdit: {
          put: servers.map((s: McpLibraryServer): Object => encodeMcpLibraryServerForPut(s)),
        },
      },
    },
  };
}

export function buildMcpRestoreParams(previous: Object, revision: string): Object {
  const edit: Record<string, Object> = { put: [previous] };
  const marketplace: Record<string, Object> = { mcpEdit: edit, mcpExpectedRevision: revision };
  const patch: Record<string, Object> = { marketplace };
  return { patch };
}

export function buildMcpEditRemoveParams(serverIds: string[]): Object {
  return {
    patch: {
      marketplace: {
        mcpEdit: {
          remove: serverIds,
        },
      },
    },
  };
}

export function buildLegacyMcpFullPatchParams(servers: McpLibraryServer[]): Object {
  return {
    patch: {
      marketplace: {
        mcp: servers.map((s: McpLibraryServer): Object => encodeMcpLibraryServerForPut(s)),
      },
    },
  };
}

export function buildMcpServerIdParams(serverId: string): Object {
  return { serverId };
}

export function buildMcpConnectParams(serverId: string, openOnHost?: boolean): Object {
  if (typeof openOnHost === 'boolean') {
    return { serverId, openOnHost };
  }
  return { serverId };
}

export function buildMcpOpenConnectParams(loginId: string): Object {
  return { loginId };
}

export function buildMcpLoginIdParams(loginId: string): Object {
  return { loginId };
}

export function buildMcpTargetParams(target: string): Object {
  return { target };
}

export function buildMcpNoticeParams(notice: string): Object {
  return { id: notice };
}

export function buildMcpPreviewParams(text: string): Object {
  return { text };
}

export function buildMcpStopInstanceParams(instanceId: string, serverId: string, startedAt?: number): Object {
  if (startedAt === undefined) return { serverId, instance: instanceId };
  return { serverId, instance: instanceId, startedAt };
}

export function parseMcpCheck(raw: unknown): McpCheck | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const rs = str(o.state);
  const state: McpCheckState =
    rs === 'checking' || rs === 'connected' || rs === 'needs-sign-in' || rs === 'project-only' ? rs : 'error';
  const check: McpCheck = {
    state,
    tools: optNum(o.tools) !== undefined ? Math.round(optNum(o.tools) as number) : undefined,
    startMs: optNum(o.startMs),
    initializeMs: optNum(o.initializeMs),
    toolsMs: optNum(o.toolsMs),
    reason: optStr(o.reason) ?? (state === 'error' ? 'exited' : undefined),
    step: optStr(o.step),
    seconds: optNum(o.seconds),
    status: optNum(o.status),
    detail: optStr(o.detail),
  };
  if (state === 'error' && o.held === true) check.held = true;
  return check;
}

export function parseMcpChecksMap(raw: unknown): Record<string, McpCheck> {
  const out: Record<string, McpCheck> = {};
  const o = obj(raw);
  if (o === undefined) return out;
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    const parsed = parseMcpCheck(o[keys[i]]);
    if (parsed !== null) out[keys[i]] = parsed;
  }
  return out;
}

export function parseMcpConnectionsMap(raw: unknown): Record<string, McpMarketConnection> {
  const out: Record<string, McpMarketConnection> = {};
  const o = obj(raw);
  if (o === undefined) return out;
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    const c = obj(o[keys[i]]);
    if (c === undefined) continue;
    const rs = str(c.state);
    const state: 'connected' | 'disconnected' | 'needs-reconnect' | 'error' =
      rs === 'connected' || rs === 'disconnected' || rs === 'needs-reconnect' ? rs : 'error';
    out[keys[i]] = {
      state,
      account: optStr(c.account),
      reason: optStr(c.reason),
      message: optStr(c.message),
    };
  }
  return out;
}

export function parseMcpKeysMap(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const o = obj(raw);
  if (o === undefined) return out;
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    out[keys[i]] = strArr(o[keys[i]]);
  }
  return out;
}

/** The names of the saved keys that wait to be confirmed on the computer, by server id. */
export function parseMcpHeldKeysMap(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const o = obj(raw);
  if (o === undefined) return out;
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    const names = strArr(obj(o[keys[i]])?.names);
    if (names.length > 0) out[keys[i]] = names;
  }
  return out;
}

export function parseMcpConnectStart(raw: unknown): McpConnectStart | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const loginId = str(o.loginId);
  const rk = str(o.kind);
  const kind: 'browser' | 'device' | 'open' = rk === 'browser' || rk === 'device' ? rk : 'open';
  const openedOnHost: boolean | undefined = typeof o.openedOnHost === 'boolean' ? o.openedOnHost : undefined;
  return {
    loginId,
    kind,
    url: optStr(o.url),
    userCode: optStr(o.userCode),
    verificationUri: optStr(o.verificationUri),
    expiresAt: optNum(o.expiresAt),
    openedOnHost,
  };
}

export function parseMcpOpenConnectResult(raw: unknown): McpOpenConnectResult {
  const o = obj(raw);
  return { opened: o?.opened === true };
}

// MARK: - Discovery, Import & Add

export function parseMcpDiscoveryRow(raw: unknown): McpDiscoveryRowFull | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const id = str(o.id);
  const name = str(o.name);
  if (id.length === 0 || name.length === 0) return null;
  const sources: McpDiscoverySourceFull[] = [];
  if (Array.isArray(o.sources)) {
    for (let i = 0; i < o.sources.length; i++) {
      const s = obj(o.sources[i]);
      if (s === undefined) continue;
      sources.push({
        id: str(s.id),
        name: str(s.name),
        path: str(s.path),
        agentId: optStr(s.agentId),
        app: optStr(s.app),
        project: optStr(s.project),
        keys: strArr(s.keys),
        imported: s.imported === true,
      });
    }
  }
  return {
    id,
    name,
    spec: parseMcpSpec(o.spec),
    sources,
    differentKeys: strArr(o.differentKeys),
    existing: strArr(o.existing),
    nameConflict: o.nameConflict === true,
    isNew: o.isNew === true,
  };
}

export function parseMcpDiscoveryResult(raw: unknown): McpDiscoveryResult {
  const o = obj(raw);
  const servers: McpDiscoveryRowFull[] = [];
  if (o !== undefined && Array.isArray(o.servers)) {
    for (let i = 0; i < o.servers.length; i++) {
      const row = parseMcpDiscoveryRow(o.servers[i]);
      if (row !== null) servers.push(row);
    }
  }
  const errors: McpDiscoveryFileError[] = [];
  if (o !== undefined && Array.isArray(o.errors)) {
    for (let i = 0; i < o.errors.length; i++) {
      const e = obj(o.errors[i]);
      if (e === undefined) continue;
      const source = parseConfigSource(e.source);
      if (source === null) continue;
      errors.push({ source, reason: str(e.reason, 'unreadable'), line: optNum(e.line) });
    }
  }
  return {
    servers,
    errors,
    notice: typeof o?.notice === 'string' && o.notice.length > 0 ? o.notice : null,
  };
}

export function parseMcpPreviewRows(raw: unknown): McpDiscoveryRowFull[] {
  if (!Array.isArray(raw)) return [];
  const out: McpDiscoveryRowFull[] = [];
  for (let i = 0; i < raw.length; i++) {
    const row = parseMcpDiscoveryRow(raw[i]);
    if (row !== null) out.push(row);
  }
  return out;
}

export function buildMcpImportChoicesParams(choices: McpImportChoice[]): Object {
  const encoded: WireObject[] = [];
  for (let i = 0; i < choices.length; i++) {
    const c = choices[i];
    const row: WireObject = { id: c.id, name: c.name, agents: c.agents };
    if (c.sourceId !== undefined && c.sourceId.length > 0) row.sourceId = c.sourceId;
    if (c.another === true) row.another = true;
    encoded.push(row);
  }
  return { choices: encoded };
}

// MARK: - Insight, Instances, Calls, Logs

export function parseMcpInsights(raw: unknown): McpServerInsight[] {
  if (!Array.isArray(raw)) return [];
  const out: McpServerInsight[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const serverId = str(o.serverId);
    if (serverId.length === 0) continue;
    let tools: McpToolInfo[] | null = null;
    if (Array.isArray(o.tools)) {
      tools = [];
      for (let t = 0; t < o.tools.length; t++) {
        const to = obj(o.tools[t]);
        if (to === undefined) continue;
        const name = str(to.name);
        if (name.length === 0) continue;
        const ch = optStr(to.change);
        tools.push({
          name,
          summary: str(to.summary),
          bytes: Math.max(0, Math.round(num(to.bytes))),
          tags: strArr(to.tags),
          off: to.off === true,
          change: ch === 'added' || ch === 'changed' ? ch : undefined,
          held: to.held === true ? true : undefined,
        });
      }
    }
    const agents: McpAgentCost[] = [];
    if (Array.isArray(o.agents)) {
      for (let a = 0; a < o.agents.length; a++) {
        const ao = obj(o.agents[a]);
        if (ao === undefined) continue;
        const agentId = str(ao.agentId);
        if (agentId.length === 0) continue;
        agents.push({
          agentId,
          carry: str(ao.carry, 'full'),
          tokens: Math.max(0, Math.round(num(ao.tokens))),
        });
      }
    }
    out.push({ serverId, tools, agents });
  }
  return out;
}

export function parseMcpInstances(raw: unknown): McpInstanceInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: McpInstanceInfo[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const id = str(o.id);
    if (id.length === 0) continue;
    out.push({
      id,
      sharing: str(o.sharing, 'session'),
      sessionId: optStr(o.sessionId),
      folder: str(o.folder),
      startedAt: optNum(o.startedAt),
      lastCallAt: optNum(o.lastCallAt),
      stopsAt: optNum(o.stopsAt),
      running: o.running === true,
    });
  }
  return out;
}

export function buildMcpCallsParams(
  serverId: string,
  failed: boolean,
  sinceMs: number,
  query?: string,
): Object {
  const out: WireObject = {
    serverId,
    failed,
    since: Math.floor(sinceMs), // Host strictly requires integer ms!
  };
  if (query !== undefined && query.trim().length > 0) out.query = query.trim();
  return out;
}

export function parseMcpCallsResponse(raw: unknown): McpCallRecord[] {
  const o = obj(raw);
  const arr = (o !== undefined && Array.isArray(o.calls)) ? o.calls : (Array.isArray(raw) ? raw : []);
  const out: McpCallRecord[] = [];
  for (let i = 0; i < arr.length; i++) {
    const c = obj(arr[i]);
    if (c === undefined) continue;
    const tool = str(c.tool);
    if (tool.length === 0) continue;
    out.push({
      at: num(c.at),
      serverId: str(c.serverId),
      sessionId: optStr(c.sessionId),
      agentId: optStr(c.agentId),
      tool,
      ms: Math.max(0, Math.round(num(c.ms))),
      bytes: Math.max(0, Math.round(num(c.bytes))),
      result: str(c.result, 'ok'),
      error: optStr(c.error),
      folder: optStr(c.folder),
      app: optStr(c.app),
    });
  }
  return out;
}

export function parseMcpLogs(raw: unknown): McpServerLog[] {
  if (!Array.isArray(raw)) return [];
  const out: McpServerLog[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    out.push({
      instance: str(o.instance),
      serverId: str(o.serverId),
      sessionId: optStr(o.sessionId),
      folder: str(o.folder),
      running: o.running === true,
      text: str(o.text),
    });
  }
  return out;
}

// MARK: - Tool Changes & Diffs

export function parseMcpToolChangesItem(raw: unknown): McpToolChangesFull | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const serverId = str(o.serverId);
  if (serverId.length === 0) return null;
  const rg = str(o.guard);
  const guard: McpToolGuardMode = rg === 'note' || rg === 'by-agent' ? rg : 'hold';
  return {
    serverId,
    guard,
    added: strArr(o.added),
    changed: strArr(o.changed),
    removed: strArr(o.removed),
    since: num(o.since),
  };
}

export function parseMcpToolChangesList(raw: unknown): McpToolChangesFull[] {
  if (!Array.isArray(raw)) return [];
  const out: McpToolChangesFull[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parseMcpToolChangesItem(raw[i]);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

function schemaTypeText(raw: unknown): string {
  const o = obj(raw);
  if (o === undefined) return 'any';
  if (Array.isArray(o.enum)) {
    return o.enum.map((v: unknown): string => JSON.stringify(v)).join(' | ');
  }
  if (o.const !== undefined) return JSON.stringify(o.const);
  if (Array.isArray(o.anyOf)) {
    return o.anyOf.map((sub: unknown): string => schemaTypeText(sub)).join(' | ');
  }
  if (Array.isArray(o.oneOf)) {
    return o.oneOf.map((sub: unknown): string => schemaTypeText(sub)).join(' | ');
  }
  if (typeof o.$ref === 'string') {
    const slash = o.$ref.lastIndexOf('/');
    return slash >= 0 ? o.$ref.slice(slash + 1) : o.$ref;
  }
  if (o.type === 'array') {
    return `${schemaTypeText(o.items)}[]`;
  }
  if (typeof o.type === 'string') return o.type;
  if (Array.isArray(o.type)) return strArr(o.type).join(' | ');
  return o.properties !== undefined ? 'object' : 'any';
}

function parseToolDef(raw: unknown): McpToolDefinition | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const name = str(o.name);
  const properties: McpToolParamSpec[] = [];
  const schema = obj(o.inputSchema);
  const props = obj(schema?.properties);
  if (props !== undefined) {
    const keys = Object.keys(props).sort((a: string, b: string): number => a.localeCompare(b));
    for (let i = 0; i < keys.length; i++) {
      properties.push({ name: keys[i], typeText: schemaTypeText(props[keys[i]]) });
    }
  }
  return { name, description: optStr(o.description), properties };
}

export function parseMcpToolDiffs(raw: unknown): McpToolDiff[] {
  if (!Array.isArray(raw)) return [];
  const out: McpToolDiff[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const name = str(o.name);
    if (name.length === 0) continue;
    const rk = str(o.kind);
    const kind: 'added' | 'changed' | 'removed' = rk === 'added' || rk === 'removed' ? rk : 'changed';
    out.push({
      name,
      kind,
      before: parseToolDef(o.before),
      after: parseToolDef(o.after),
    });
  }
  return out;
}

export function buildAcceptMcpToolsParams(serverId: string, names: string[]): Object {
  return { serverId, names };
}

// MARK: - Terminal & Apps MCP Sync

export function parseMcpTerminalRows(raw: unknown): McpTerminalRow[] {
  if (!Array.isArray(raw)) return [];
  const out: McpTerminalRow[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const target = str(o.target);
    if (target.length === 0) continue;
    out.push({
      target,
      file: str(o.file),
      on: o.on === true,
      unsupported: optStr(o.unsupported),
      own: Math.max(0, Math.round(num(o.own))),
      backedUpAt: optNum(o.backedUpAt),
      changed: Math.max(0, Math.round(num(o.changed))),
      error: optStr(o.error),
      shared: strArr(o.shared),
    });
  }
  return out;
}

export function parseMcpTerminalPlan(raw: unknown): McpTerminalPlan | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const files: McpTerminalFileChange[] = [];
  if (Array.isArray(o.files)) {
    for (let i = 0; i < o.files.length; i++) {
      const f = obj(o.files[i]);
      if (f === undefined) continue;
      files.push({
        path: str(f.path),
        keys: strArr(f.keys),
        kind: str(f.kind, 'servers'),
        tools: optNum(f.tools),
        before: str(f.before),
        after: str(f.after),
      });
    }
  }
  const imports: McpTerminalPlanImport[] = [];
  if (Array.isArray(o.imports)) {
    for (let i = 0; i < o.imports.length; i++) {
      const it = obj(o.imports[i]);
      if (it === undefined) continue;
      imports.push({ name: str(it.name), command: str(it.command), keys: it.keys === true });
    }
  }
  const entries: McpTerminalPlanEntry[] = [];
  if (Array.isArray(o.entries)) {
    for (let i = 0; i < o.entries.length; i++) {
      const e = obj(o.entries[i]);
      if (e === undefined) continue;
      entries.push({ name: str(e.name), replaces: e.replaces === true });
    }
  }
  return { target: str(o.target), id: str(o.id), files, imports, entries };
}

export function parseMcpTerminalOffPlan(raw: unknown): McpTerminalOffPlan | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const back: McpTerminalPlanImport[] = [];
  if (Array.isArray(o.back)) {
    for (let i = 0; i < o.back.length; i++) {
      const b = obj(o.back[i]);
      if (b === undefined) continue;
      back.push({ name: str(b.name), command: str(b.command), keys: b.keys === true });
    }
  }
  return {
    target: str(o.target),
    back,
    removed: strArr(o.removed),
    tools: Math.max(0, Math.round(num(o.tools))),
  };
}

export function parseMcpTerminalDrifts(raw: unknown): McpTerminalDrift[] {
  if (!Array.isArray(raw)) return [];
  const out: McpTerminalDrift[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const name = str(o.name);
    if (name.length === 0) continue;
    out.push({
      name,
      kind: o.kind === 'removed' || o.kind === 'changed' ? o.kind : 'unknown',
      command: optStr(o.command),
      keys: o.keys === true,
    });
  }
  return out;
}

export function parseMcpTerminalBackups(raw: unknown): McpTerminalBackup[] {
  if (!Array.isArray(raw)) return [];
  const out: McpTerminalBackup[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const id = str(o.id);
    if (id.length === 0) continue;
    out.push({
      id,
      at: num(o.at),
      reason: str(o.reason, 'update'),
      servers: Math.max(0, Math.round(num(o.servers))),
      first: o.first === true,
    });
  }
  return out;
}

export function parseMcpStatus(raw: unknown): McpStatusResult {
  const o = obj(raw);
  const servers: McpStatusServer[] = [];
  if (o !== undefined && Array.isArray(o.servers)) {
    for (let i = 0; i < o.servers.length; i++) {
      const s = obj(o.servers[i]);
      if (s === undefined) continue;
      const tools: McpStatusTool[] = [];
      if (Array.isArray(s.tools)) {
        for (let t = 0; t < s.tools.length; t++) {
          const to = obj(s.tools[t]);
          if (to !== undefined) tools.push({ name: str(to.name), description: str(to.description) });
        }
      }
      servers.push({
        name: str(s.name),
        title: str(s.title) || str(s.name),
        builtIn: s.builtIn === true,
        running: s.running === true,
        error: optStr(s.error),
        tools,
      });
    }
  }
  const places: McpStatusPlace[] = [];
  if (o !== undefined && Array.isArray(o.places)) {
    for (let i = 0; i < o.places.length; i++) {
      const p = obj(o.places[i]);
      if (p === undefined) continue;
      places.push({
        agentId: str(p.agentId),
        path: str(p.path),
        exists: p.exists === true,
        project: p.project === true,
        listCommand: optStr(p.listCommand),
      });
    }
  }
  return { servers, places };
}

// MARK: - Keys, OAuth & Terminal Param Builders

export function buildMarketplaceSetKeysParams(serverId: string, values: Record<string, string | null>,
  expectedTargetVersion?: string): Object {
  const patch: WireObject = { serverId, values };
  return expectedTargetVersion === undefined ? { patch } : { patch, expectedTargetVersion };
}

export function buildMcpTerminalResolveParams(target: string, choices: Record<string, 'file' | 'kettu'>): Object {
  return { target, choices };
}

export function buildMcpTerminalOnParams(target: string, planId: string): Object {
  return { target, planId };
}

export function buildMcpTerminalRestoreParams(target: string, backupId: string): Object {
  return { target, backupId };
}

// MARK: - Real-time `market.*` Event Parsing

export type MarketWireEventKind =
  | 'market.mcpCheckChanged'
  | 'market.discoveryChanged'
  | 'market.mcpToolsChanged'
  | 'market.connectionChanged'
  | 'market.keysChanged';

export interface MarketWireEvent {
  kind: MarketWireEventKind;
  serverId?: string;
  check?: McpCheck;
  toolChanges?: McpToolChangesFull | null;
  connection?: McpMarketConnection;
  loginId?: string;
  error?: string;
}

export function parseMarketWireEvent(type: string, raw: unknown): MarketWireEvent | null {
  const o = obj(raw);
  if (o === undefined) return null;
  if (type === 'market.mcpCheckChanged') {
    const serverId = str(o.serverId);
    const check = parseMcpCheck(o.check);
    return serverId.length > 0 && check !== null ? { kind: 'market.mcpCheckChanged', serverId, check } : null;
  }
  if (type === 'market.discoveryChanged') {
    return { kind: 'market.discoveryChanged' };
  }
  if (type === 'market.mcpToolsChanged') {
    const serverId = str(o.serverId);
    if (serverId.length === 0) return null;
    const toolChanges = o.changes === null || o.changes === undefined ? null : parseMcpToolChangesItem(o.changes);
    return { kind: 'market.mcpToolsChanged', serverId, toolChanges };
  }
  if (type === 'market.connectionChanged') {
    const serverId = str(o.serverId);
    if (serverId.length === 0) return null;
    const connRecord: WireObject = {};
    connRecord[serverId] = o.connection;
    const map = parseMcpConnectionsMap(connRecord);
    return {
      kind: 'market.connectionChanged',
      serverId,
      connection: map[serverId],
      loginId: optStr(o.loginId),
      error: optStr(o.error),
    };
  }
  if (type === 'market.keysChanged') {
    return { kind: 'market.keysChanged' };
  }
  return null;
}
