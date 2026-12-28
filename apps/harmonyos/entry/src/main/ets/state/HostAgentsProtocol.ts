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
  AgentSubscriptionInfo,
  AgentTaskInfo,
  ClaudeSettings,
  HarnessUninstallPlan,
  HostEnvironmentInfo,
  LightAgentChoice,
  RichAgentStatus,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { hostMessage, parseHostMessage } from '../../../../../yuyu_kit/src/main/ets/index';
import { AGENT_DOT_COLORS } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';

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
    id: optStr(o.id),
    signedIn: bool(o.signedIn, optStr(o.email) !== undefined || optStr(o.label) !== undefined),
    email: optStr(o.email),
    plan: optStr(o.tier),
    label: optStr(o.label) ?? optStr(o.name),
  };
}

export function parseSubscription(v: unknown): AgentSubscriptionInfo | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  const date = obj(o.date);
  const day = optStr(date?.day);
  const source = optStr(date?.source);
  return {
    date: day !== undefined && source !== undefined
      ? { day, source, checkedAt: optNum(date?.checkedAt), asOf: optStr(date?.asOf) }
      : undefined,
    renews: o.renews === true,
    renewsSet: o.renewsSet === true,
    stoppedAt: optNum(obj(o.stopped)?.at),
    routines: optNum(o.routines),
    bots: optNum(o.bots),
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
  let methods: AgentProviderMethod[] | undefined = undefined;
  if (Array.isArray(o.methods)) {
    methods = [];
    for (let i = 0; i < o.methods.length; i++) {
      const m = obj(o.methods[i]);
      if (m === undefined) continue;
      const mtype = optStr(m.type);
      if (mtype === undefined) continue;
      methods.push({
        type: mtype,
        label: str(m.label) || mtype,
      });
    }
  }
  return {
    id,
    name: str(o.name) || id,
    connected: accounts.length > 0,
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
  const program = obj(cliObj?.installed);
  const update = obj(o.update);
  const pkgObj = obj(o.package) ?? obj(o.pkg);
  const taskObj = obj(o.task);
  const stateStr = str(o.state);

  const cli: AgentCliInfo | undefined = cliObj !== undefined ? {
    found: program !== undefined,
    path: optStr(program?.path),
    version: optStr(program?.version),
    latest: optStr(obj(cliObj.update)?.version),
  } : undefined;

  // Until a package is installed, the host sends the version it would install.
  const pkg: AgentPackageInfo | undefined = pkgObj !== undefined ? {
    installed: pkgObj.installed === true,
    version: pkgObj.installed === true ? optStr(pkgObj.version) : undefined,
  } : undefined;
  const releaseVersion = optStr(obj(o.release)?.version);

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
        available: bool(m.available, true),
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
  const hasUsableProvider = typeof o.hasUsableProvider === 'boolean' ? o.hasUsableProvider : undefined;

  const task: AgentTaskInfo | undefined = taskObj !== undefined ? {
    id: optStr(taskObj.id) ?? id,
    kind: str(taskObj.kind) || 'install',
    status: str(taskObj.status) || str(taskObj.state) || 'running',
    message: optStr(taskObj.message) ?? optStr(taskObj.error),
    startedAt: optNum(taskObj.startedAt),
    method: optStr(taskObj.method),
    lines: strArray(taskObj.progress),
  } : stateStr === 'installing' || (stateStr === 'failed' && pkg?.installed === false) ? {
    // The host installs its own package without a task and says so in the agent's state.
    id,
    kind: 'install',
    status: stateStr === 'failed' ? 'failed' : 'running',
    message: stateStr === 'failed' ? optStr(o.detail) : undefined,
    lines: strArray(o.progress),
  } : undefined;

  const missing = stateStr === 'not-installed' || stateStr === 'node-missing' || stateStr === 'node-outdated';
  // An SDK installs itself beside the user's own program on the first start.
  const present = o.uninstalled !== true &&
    (pkg === undefined || pkg.installed || (pkgObj?.isSdk === true && program !== undefined));
  const outdated = present && stateStr === 'not-installed' && cli?.latest !== undefined &&
    optStr(obj(program?.problem)?.kind) === 'too-old';
  const installed = present && (!missing || outdated);
  // The computer lists every harness it knows. Only those the user added are agents.
  const available = typeof o.available === 'boolean'
    ? o.available
    : (installed && !outdated && o.registered !== false);

  // The host adds agents beside a harness's default one, as `<harness>~<name>`.
  const custom = o.isDefault === false;
  const harnessId = optStr(o.harnessId) ?? id.split('~')[0];
  const detail = optStr(o.detail);

  return {
    id,
    state: stateStr,
    configDir: optStr(obj(o.configDir)?.runs) ?? optStr(o.configDir),
    name: str(o.name) || id,
    harnessId,
    harnessName: optStr(o.harnessName),
    kind: str(o.kind) || (custom ? 'custom' : 'builtin'),
    available,
    registered: o.registered !== false,
    uninstalled: o.uninstalled === true,
    hidden: o.hidden === true,
    installed,
    outdated,
    enabled: o.disabled !== true && o.enabled !== false,
    custom,
    color: AGENT_DOT_COLORS.find((dot) => dot.id === o.color)?.hex,
    binary: optStr(o.binaryOverride),
    takesBinary: o.program !== null,
    cli,
    pkg,
    releaseVersion,
    apiKey: parseApiKey(o.apiKey),
    account: parseAccount(o.account),
    signIn,
    credentialExpired,
    subscription: parseSubscription(o.subscription),
    officialDisabled,
    hasUsableProvider,
    authMethods,
    providers,
    installMethods,
    manualSetup: !installed && harnessId === 'profer' && installMethods.length === 0 ? {
      detail: detail ?? '',
      message: parseHostMessage(o.detailTemplate) ?? (detail === undefined ? hostMessage('detect.hint.profer') : undefined),
    } : undefined,
    task,
    updateAvailable: update !== undefined,
    latestVersion: optStr(update?.adapterVersion),
    updateSkipped: o.updateSkipped === true,
    supportsUninstall: bool(o.supportsUninstall, pkg?.installed === true),
    supportsApiKey: obj(o.apiKey) !== undefined,
    supportsLogout: bool(o.supportsLogout, typeof o.canLogout === 'boolean' ? o.canLogout : o.account !== undefined),
    supportsClaudeSettings: harnessId === 'claude-code',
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
    const agentId = optStr(item.agentId);
    if (!agentId) continue;
    out.push({ agentId, name: str(item.name) || agentId });
  }
  return out;
}

export function parseClaudeSettings(raw: unknown): ClaudeSettings {
  return { promptCacheTtl: optStr(obj(raw)?.promptCacheTtl) };
}
