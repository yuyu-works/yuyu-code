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
  ConfigChoice,
  HarnessUninstallPlan,
  HostEnvironmentInfo,
  HostSettings,
  LightAgentChoice,
  ModelChoiceOptionEntry,
  RichAgentStatus,
  SessionConfig,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { hostMessage, isHostVersionKnownOlderThan, parseHostMessage } from '../../../../../yuyu_kit/src/main/ets/index';
import { AGENT_DOT_COLORS } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { yuyuAgentText } from '../yuyu/YuyuAgentText';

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
    kind: optStr(o.kind),
    signedIn: bool(o.signedIn, o.kind !== 'none' && (optStr(o.email) !== undefined || optStr(o.label) !== undefined)),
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
        needsAuth: typeof a.needsAuth === 'boolean' ? a.needsAuth : undefined,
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
    connected: bool(o.connected, accounts.some((a: AgentProviderAccount): boolean => a.needsAuth !== true)),
    takesKey: methods?.some((method: AgentProviderMethod): boolean => method.type === 'key') === true,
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
  const pkgObj = obj(o.package) ?? obj(o.pkg);
  const taskObj = obj(o.task);
  const stateStr = str(o.state);

  const cli: AgentCliInfo | undefined = cliObj !== undefined ? {
    found: program !== undefined,
    path: optStr(program?.path),
    version: optStr(cliObj.version) ?? optStr(program?.version) ?? optStr(cliObj.installed),
    latest: optStr(obj(cliObj.update)?.version),
    updateCommand: optStr(obj(cliObj.update)?.command),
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
    lines: strArray(taskObj.lines ?? taskObj.log ?? taskObj.progress),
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
  const uninstalled = o.uninstalled === true;
  const binaryOverride = optStr(o.binaryOverride);
  const problem = obj(program?.problem);
  const problemKind = optStr(problem?.kind);
  const wrongProgram = problemKind === 'failed' && problem?.wrongProgram === true;
  const broken = !uninstalled && stateStr === 'not-installed' &&
    problemKind !== undefined && problemKind !== 'too-old';
  const cliFound = bool(cliObj?.found, program !== undefined || optStr(cliObj?.installed) !== undefined) &&
    !wrongProgram;
  const installedOnDisk = isHarnessInstalledFromWire(o, stateStr, missing, uninstalled, binaryOverride, pkgObj, pkg, cliFound);

  // The user's own program comes first: updating it brings the package along.
  const cliUpdate = optStr(obj(cliObj?.update)?.version);
  const pkgUpdate = obj(o.release) !== undefined || pkgObj !== undefined ? obj(o.update) : undefined;
  const runs = cliObj !== undefined ? cli?.version : optStr(o.version);
  const carried = optStr(pkgUpdate?.cliVersion);
  // An update that brings no newer agent is named by the version of its package.
  const bringsProgram = obj(o.release) === undefined && carried !== undefined && carried !== runs;
  const latestVersion = cliUpdate ?? (bringsProgram ? carried : optStr(pkgUpdate?.adapterVersion));
  const offered = latestVersion !== undefined;
  // With its checks off the computer marks every update as skipped, so that says nothing about this one.
  const checksOff = o.updateChecksOff === true;
  const updateAvailable = offered && !checksOff && o.updateSkipped !== true;

  // The host adds agents beside a harness's default one, as `<harness>~<name>`.
  const custom = o.isDefault === false;
  const harnessId = optStr(o.harnessId) ?? id.split('~')[0];
  const detail = optStr(o.detail);
  const problemDetail = detail ?? (broken ? optStr(problem?.reason) : undefined);
  const detailMessage = parseHostMessage(o.detailTemplate) ??
    (broken ? parseHostMessage(problem?.reasonTemplate) : undefined);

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
    uninstalled,
    hidden: o.hidden === true,
    installed,
    outdated,
    enabled: o.disabled !== true && o.enabled !== false,
    custom,
    added: custom && obj(o.plugin) === undefined,
    program: optStr(obj(o.program)?.command),
    takesProgram: o.program !== null,
    color: AGENT_DOT_COLORS.find((dot) => dot.id === o.color)?.hex,
    binary: binaryOverride,
    takesBinary: o.program !== null,
    cli,
    pkg,
    releaseVersion,
    apiKey: parseApiKey(o.apiKey),
    account: parseAccount(o.account),
    canVerifyLogin: o.canVerifyLogin === true,
    accountFree: stateStr === 'ready' && o.account === null && o.apiKey === null && signIn === 'unknown' && o.canLogout === false &&
      o.supportsLogout !== true && Array.isArray(o.authMethods) && o.authMethods.length === 0 &&
      o.signInWaits !== true && !o.subscription && !o.gateway ? true : undefined,
    signIn,
    credentialExpired,
    subscription: parseSubscription(o.subscription),
    officialDisabled,
    hasUsableProvider,
    authMethods,
    providers,
    installMethods,
    broken,
    wrongProgram,
    detail: problemDetail,
    detailMessage,
    manualSetup: !installed && harnessId === 'profer' && installMethods.length === 0 ? {
      detail: detail ?? '',
      message: parseHostMessage(o.detailTemplate) ?? (detail === undefined ? hostMessage('detect.hint.profer') : undefined),
    } : undefined,
    task,
    updateAvailable,
    updateOnOwnPage: updateAvailable || (offered && checksOff),
    updateRoute: cliUpdate !== undefined ? 'cli' : (offered ? 'package' : undefined),
    programVersion: runs,
    updateFromVersion: cliUpdate !== undefined || bringsProgram ? runs : releaseVersion ?? pkg?.version,
    latestVersion,
    updateSkipped: o.updateSkipped === true,
    supportsUninstall: typeof o.supportsUninstall === 'boolean'
      ? o.supportsUninstall
      : (!uninstalled && (o.custom === true || installedOnDisk)),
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

/** Matches desktop's `isHarnessInstalled` / `programHere` predicate on raw `agents.list` entries. */
function isHarnessInstalledFromWire(
  o: WireObject,
  stateStr: string,
  missing: boolean,
  uninstalled: boolean,
  binaryOverride: string | undefined,
  pkgObj: WireObject | undefined,
  pkg: AgentPackageInfo | undefined,
  cliFound: boolean,
): boolean {
  if (uninstalled) return false;
  if (binaryOverride !== undefined && binaryOverride.trim().length > 0) return true;
  const awaitsPkg = pkgObj !== undefined && pkg?.installed !== true && stateStr === 'available' &&
    !(pkgObj.isSdk === true && cliFound);
  if (awaitsPkg) return false;
  if (cliFound) return true;

  const reasonObj = obj(o.reason);
  let reasonKind = optStr(reasonObj?.kind);
  if (reasonKind === undefined && missing) {
    reasonKind = stateStr === 'not-installed' ? 'not-installed' : 'needs-node';
  }
  const hasRelease = obj(o.release) !== undefined;

  if (pkgObj !== undefined) {
    if (pkg?.installed !== true) {
      return hasRelease && reasonKind !== 'not-installed' && reasonKind !== 'no-version';
    }
    if (!missing) return true;
    return reasonKind !== undefined && reasonKind !== 'not-installed' && reasonKind !== 'no-version';
  }

  if (!missing) {
    if (optStr(o.binaryCommand) !== undefined && o.binaryPath === null && !hasRelease) return false;
    return stateStr.length > 0 || hasRelease || optStr(o.binaryPath) !== undefined;
  }
  return hasRelease && reasonKind !== undefined && reasonKind !== 'not-installed' && reasonKind !== 'no-version';
}

export interface HostUninstallAgentEntry {
  id: string;
  harnessId?: string;
  registered?: boolean;
}

export interface HostHarnessUninstallOps {
  uninstall: (harnessId: string, removeProgram: boolean) => Promise<string | undefined>;
  removeAgent: (agentId: string) => Promise<void>;
  markUninstalled: (harnessId: string) => Promise<void>;
}

/**
 * Uninstalls a harness on the host in the same 3-step sequence as desktop and iOS:
 * 1. `agents.uninstall` to remove app-managed files (and optionally run the CLI uninstaller).
 * 2. `settings.removeAgent(..., trash: false)` for every registered agent on this harness.
 * 3. `settings.update` with `agents.<harnessId> = { uninstalled: true, enabled: false }`.
 */
export async function runHostHarnessUninstall(
  harnessId: string,
  allAgents: ReadonlyArray<HostUninstallAgentEntry>,
  ops: HostHarnessUninstallOps,
  removeProgram: boolean = false,
  language: string = 'en',
): Promise<string | undefined> {
  const registeredIds: string[] = [];
  for (let i = 0; i < allAgents.length; i++) {
    const candidate = allAgents[i];
    const candidateHarness = candidate.harnessId ?? candidate.id.split('~')[0];
    if (candidateHarness === harnessId && candidate.registered !== false && !registeredIds.includes(candidate.id)) {
      registeredIds.push(candidate.id);
    }
  }
  // Every added Codex account needs its own confirmation, even on an older computer.
  if (harnessId === 'codex' && registeredIds.some((id: string): boolean => id !== harnessId)) {
    throw new Error(yuyuAgentText(language).removeCodexAccountsFirst);
  }
  const uninstallError = await ops.uninstall(harnessId, removeProgram);
  for (let i = 0; i < registeredIds.length; i++) {
    await ops.removeAgent(registeredIds[i]);
  }
  await ops.markUninstalled(harnessId);
  return uninstallError;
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

const HARNESSES_WITH_ADDED_AGENTS: string[] = [
  'claude-code', 'codex', 'deepseek', 'codebuddy', 'antigravity', 'zcode', 'kiro', 'trae',
];

/** The harnesses on the computer an agent can be added to, by their own agents. */
export function harnessesToAddTo(agents: RichAgentStatus[]): RichAgentStatus[] {
  return agents.filter((agent: RichAgentStatus): boolean =>
    !agent.added && agent.available && HARNESSES_WITH_ADDED_AGENTS.includes(agent.harnessId ?? ''));
}

/** The harnesses whose agents have a mode for new sessions on the computer; it refuses one for any other. */
const START_MODE_HARNESSES: string[] = [
  'qoder', 'qoder-cn', 'claude-code', 'codex', 'deepseek', 'antigravity', 'grok', 'pi', 'omp',
];

const QODER_START_MODE_MIN_HOST_VERSION: string = '0.2.18';
const QODER_START_MODES: string[] = ['default', 'acceptEdits', 'auto', 'yolo'];
const START_MODE_CHARS: number = 64;

export function takesStartMode(harnessId: string, hostVersion?: string): boolean {
  if (!START_MODE_HARNESSES.includes(harnessId)) return false;
  if ((harnessId === 'qoder' || harnessId === 'qoder-cn') &&
    isHostVersionKnownOlderThan(hostVersion, QODER_START_MODE_MIN_HOST_VERSION)) {
    return false;
  }
  return true;
}

/** Permission modes offered as a new-session default for `options`, matching host `isStartMode` and iOS `startModeChoices`. */
export function startModeChoices(
  settings: HostSettings | undefined,
  options: ModelChoiceOptionEntry | undefined,
  hostVersion?: string,
): ConfigChoice[] {
  if (settings === undefined || options === undefined) return [];
  const modeOption = options.config.find((c: SessionConfig): boolean =>
    c.category === 'mode' && (c.type === undefined || c.type === 'select') && typeof c.value !== 'boolean');
  if (modeOption === undefined) return [];
  const tilde = options.agentId.indexOf('~');
  const harness = tilde >= 0 ? options.agentId.substring(0, tilde) : options.agentId;
  if (harness === 'qoder' || harness === 'qoder-cn') {
    if (isHostVersionKnownOlderThan(hostVersion, QODER_START_MODE_MIN_HOST_VERSION)) return [];
    return modeOption.choices.filter((choice: ConfigChoice): boolean => QODER_START_MODES.includes(choice.value));
  }
  if (harness === 'pi' && settings.agents?.pi?.permissionModes !== true) {
    return [];
  }
  if (!takesStartMode(harness, hostVersion)) return [];
  return modeOption.choices.filter((choice: ConfigChoice): boolean =>
    choice.value.length > 0 && choice.value.length <= START_MODE_CHARS);
}

/** The computer keeps one list of the agents turned off, and takes it whole. */
export function agentsTurnedOff(current: string[], agentId: string, enabled: boolean): string[] {
  const others = current.filter((id: string): boolean => id !== agentId);
  return enabled ? others : [...others, agentId];
}
