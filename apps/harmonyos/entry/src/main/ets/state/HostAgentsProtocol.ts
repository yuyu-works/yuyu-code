// Wire protocol parsers for Kettu Host Agents, Harnesses, Providers, Environment,
// Claude settings, Light Agents, and Auto-Compact RPCs & live events.

import type {
  AgentAccountInfo,
  AgentApiKeyInfo,
  AgentAuthMethod,
  AgentCliInfo,
  AgentInstallMethod,
  AgentPackageInfo,
  AgentProviderAccount,
  AgentProviderInfo,
  AgentProviderMethod,
  AgentTaskInfo,
  AutoCompactRow,
  AutoCompactSettings,
  ClaudeCompactRow,
  ClaudeSettings,
  HarnessUninstallPlan,
  HostEnvironmentInfo,
  LightAgentChoice,
  RichAgentStatus,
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

function bool(v: unknown, fallback: boolean = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') out.push(v[i] as string);
  }
  return out;
}

function parseApiKey(v: unknown): AgentApiKeyInfo | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  return {
    set: bool(o.set, false) || optStr(o.hint) !== undefined,
    env: optStr(o.env),
    hint: optStr(o.hint) ?? optStr(o.preview),
    source: optStr(o.source),
  };
}

function parseAccount(v: unknown): AgentAccountInfo | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  return {
    signedIn: bool(o.signedIn, optStr(o.email) !== undefined || optStr(o.label) !== undefined),
    email: optStr(o.email),
    plan: optStr(o.plan),
    label: optStr(o.label) ?? optStr(o.name),
    needsLogin: typeof o.needsLogin === 'boolean' ? o.needsLogin : undefined,
  };
}

function parseProvider(v: unknown): AgentProviderInfo | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  const id = optStr(o.id);
  if (id === undefined) return undefined;
  const accounts: AgentProviderAccount[] = [];
  if (Array.isArray(o.accounts)) {
    for (let i = 0; i < o.accounts.length; i++) {
      const a = obj(o.accounts[i]);
      if (a === undefined) continue;
      const aid = optStr(a.id) ?? optStr(a.email) ?? `acc-${i}`;
      accounts.push({
        id: aid,
        label: str(a.label) || str(a.name) || str(a.email) || aid,
        email: optStr(a.email),
        active: bool(a.active, false),
      });
    }
  }
  const methods: AgentProviderMethod[] = [];
  if (Array.isArray(o.methods)) {
    for (let i = 0; i < o.methods.length; i++) {
      const m = obj(o.methods[i]);
      if (m === undefined) continue;
      const mid = optStr(m.id);
      if (mid === undefined) continue;
      methods.push({
        id: mid,
        label: str(m.label) || mid,
        kind: str(m.kind) || 'action',
        url: optStr(m.url),
        hint: optStr(m.hint),
      });
    }
  }
  return {
    id,
    name: str(o.name) || id,
    connected: bool(o.connected, false),
    enabled: bool(o.enabled, true),
    apiKey: parseApiKey(o.apiKey),
    account: parseAccount(o.account),
    accounts,
    methods,
    modelsCount: optNum(o.modelsCount),
    note: optStr(o.note),
  };
}

export function parseRichAgentStatus(raw: unknown): RichAgentStatus | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = optStr(o.id);
  if (id === undefined) return undefined;
  const cliObj = obj(o.cli);
  const pkgObj = obj(o.package) ?? obj(o.pkg);
  const taskObj = obj(o.task);
  const stateStr = str(o.state);

  const cli: AgentCliInfo | undefined = cliObj !== undefined ? {
    found: bool(cliObj.found, cliObj.installed !== undefined && cliObj.installed !== null),
    path: optStr(cliObj.path),
    version: optStr(cliObj.version) ?? (typeof cliObj.installed === 'string' ? cliObj.installed : undefined),
    source: optStr(cliObj.source),
  } : undefined;

  const pkg: AgentPackageInfo | undefined = pkgObj !== undefined ? {
    installed: bool(pkgObj.installed, false),
    version: optStr(pkgObj.version),
    latest: optStr(pkgObj.latest),
    updateAvailable: typeof pkgObj.updateAvailable === 'boolean' ? pkgObj.updateAvailable : undefined,
    skippedVersion: optStr(pkgObj.skippedVersion),
  } : undefined;

  const installMethods: AgentInstallMethod[] = [];
  if (Array.isArray(o.installMethods)) {
    for (let i = 0; i < o.installMethods.length; i++) {
      const m = obj(o.installMethods[i]);
      if (m === undefined) continue;
      const mid = optStr(m.id);
      if (mid === undefined) continue;
      installMethods.push({
        id: mid,
        label: str(m.label) || mid,
        command: optStr(m.command),
        recommended: typeof m.recommended === 'boolean' ? m.recommended : undefined,
      });
    }
  }

  const providers: AgentProviderInfo[] = [];
  if (Array.isArray(o.providers)) {
    for (let i = 0; i < o.providers.length; i++) {
      const p = parseProvider(o.providers[i]);
      if (p !== undefined) providers.push(p);
    }
  }

  const authMethods: AgentAuthMethod[] = [];
  if (Array.isArray(o.authMethods)) {
    for (let i = 0; i < o.authMethods.length; i++) {
      const m = obj(o.authMethods[i]);
      if (m === undefined) continue;
      const mid = optStr(m.id);
      const mtype = optStr(m.type);
      if (mid === undefined || mtype === undefined) continue;
      authMethods.push({
        id: mid,
        type: mtype,
        delegated: m.delegated === true,
        name: optStr(m.name),
        description: optStr(m.description),
        command: optStr(m.command),
      });
    }
  }

  const rawSignIn = optStr(o.signIn);
  const signIn: 'unknown' | 'signed-in' | 'required' | 'expired' | undefined =
    rawSignIn === 'unknown' || rawSignIn === 'signed-in' || rawSignIn === 'required' || rawSignIn === 'expired'
      ? rawSignIn
      : undefined;
  const credentialExpired = typeof o.credentialExpired === 'boolean' ? o.credentialExpired : undefined;
  const officialDisabled = typeof o.officialDisabled === 'boolean' ? o.officialDisabled : undefined;

  const task: AgentTaskInfo | undefined = taskObj !== undefined ? {
    id: optStr(taskObj.id) ?? id,
    kind: str(taskObj.kind) || 'install',
    status: str(taskObj.status) || str(taskObj.state) || 'running',
    message: optStr(taskObj.message) ?? optStr(taskObj.error),
    startedAt: optNum(taskObj.startedAt),
    lines: strArray(taskObj.lines ?? taskObj.log),
  } : undefined;

  const missing = stateStr === 'not-installed' || stateStr === 'node-missing' || stateStr === 'node-outdated';
  const available = typeof o.available === 'boolean'
    ? o.available
    : (!missing && o.registered !== false && (pkg?.installed !== false || cli?.found === true));

  const latestVersion = optStr(o.latestVersion) ?? pkg?.latest;
  const updateAvailable = bool(o.updateAvailable, pkg?.updateAvailable === true);

  return {
    id,
    name: str(o.name) || id,
    harnessId: optStr(o.harnessId),
    harnessName: optStr(o.harnessName),
    kind: str(o.kind) || (o.custom === true ? 'custom' : 'builtin'),
    available,
    enabled: o.disabled !== true && o.enabled !== false,
    custom: bool(o.custom, false),
    color: optStr(o.color),
    command: optStr(o.command),
    binary: optStr(o.binary) ?? cli?.path,
    defaultMode: optStr(o.defaultMode),
    defaultModel: optStr(o.defaultModel),
    defaultEffort: optStr(o.defaultEffort),
    cli,
    pkg,
    apiKey: parseApiKey(o.apiKey),
    account: parseAccount(o.account),
    signIn,
    credentialExpired,
    officialDisabled,
    authMethods,
    providers,
    installMethods,
    task,
    updateAvailable,
    latestVersion,
    skippedVersion: optStr(o.skippedVersion) ?? pkg?.skippedVersion,
    supportsUninstall: bool(o.supportsUninstall, pkg?.installed === true || o.custom === true),
    supportsApiKey: bool(o.supportsApiKey, o.apiKey !== undefined),
    supportsLogout: bool(o.supportsLogout, typeof o.canLogout === 'boolean' ? o.canLogout : o.account !== undefined),
    supportsClaudeSettings: typeof o.supportsClaudeSettings === 'boolean' ? o.supportsClaudeSettings : id === 'claude',
    supportsAutoCompact: typeof o.supportsAutoCompact === 'boolean' ? o.supportsAutoCompact : undefined,
    error: optStr(o.error) ?? task?.message,
  };
}

export function parseRichAgentList(raw: unknown): RichAgentStatus[] {
  if (!Array.isArray(raw)) return [];
  const out: RichAgentStatus[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parseRichAgentStatus(raw[i]);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

export function parseHostEnvironment(raw: unknown): HostEnvironmentInfo {
  const o = obj(raw) ?? {};
  return {
    shellPath: str(o.shellPath),
    detectedShell: optStr(o.detectedShell) ?? optStr(o.shell),
    nodeVersion: optStr(o.nodeVersion) ?? optStr(o.node),
    npmVersion: optStr(o.npmVersion) ?? optStr(o.npm),
    gitVersion: optStr(o.gitVersion) ?? optStr(o.git),
    pathEntries: strArray(o.pathEntries ?? o.paths),
    updatedAt: optNum(o.updatedAt),
  };
}

export function parseHarnessUninstallPlan(raw: unknown): HarnessUninstallPlan {
  const o = obj(raw) ?? {};
  return {
    id: str(o.id),
    name: str(o.name) || str(o.id),
    canUninstall: bool(o.canUninstall, true),
    files: strArray(o.files ?? o.paths),
    warning: optStr(o.warning),
  };
}

export function parseLightAgents(raw: unknown): LightAgentChoice[] {
  const list = Array.isArray(raw) ? raw : (Array.isArray(obj(raw)?.agents) ? (obj(raw)!.agents as unknown[]) : []);
  const out: LightAgentChoice[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = obj(list[i]);
    if (item === undefined) continue;
    const id = optStr(item.id);
    if (id === undefined) continue;
    out.push({
      id,
      name: str(item.name) || id,
      available: bool(item.available, true),
      models: strArray(item.models),
    });
  }
  return out;
}

export function parseClaudeSettings(raw: unknown): ClaudeSettings {
  const o = obj(raw) ?? {};
  const overrides: ClaudeCompactRow[] = [];
  if (Array.isArray(o.modelOverrides)) {
    for (let i = 0; i < o.modelOverrides.length; i++) {
      const r = obj(o.modelOverrides[i]);
      if (r === undefined) continue;
      const model = optStr(r.model);
      if (model === undefined) continue;
      overrides.push({
        model,
        tokens: optNum(r.tokens),
        percent: optNum(r.percent),
      });
    }
  }
  return {
    alwaysThinkingEnabled: typeof o.alwaysThinkingEnabled === 'boolean' ? o.alwaysThinkingEnabled : undefined,
    autoCompactPercent: optNum(o.autoCompactPercent),
    modelOverrides: overrides,
    rawKnown: o !== undefined && Object.keys(o).length > 0,
  };
}

export function parseAutoCompactSettings(raw: unknown): AutoCompactSettings {
  const o = obj(raw) ?? {};
  const rows: AutoCompactRow[] = [];
  if (Array.isArray(o.rows)) {
    for (let i = 0; i < o.rows.length; i++) {
      const r = obj(o.rows[i]);
      if (r === undefined) continue;
      const agentId = optStr(r.agentId) ?? optStr(r.id);
      if (agentId === undefined) continue;
      rows.push({
        agentId,
        agentName: str(r.agentName) || str(r.name) || agentId,
        enabled: bool(r.enabled, false),
        thresholdPercent: optNum(r.thresholdPercent) ?? optNum(r.percent),
        thresholdTokens: optNum(r.thresholdTokens) ?? optNum(r.tokens),
      });
    }
  }
  return {
    enabled: bool(o.enabled, false),
    rows,
  };
}
