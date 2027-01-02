// 1:1 port of Kettu for iOS McpTypes.swift, McpCommand.swift, McpImportPlan.swift,
// McpToolChanges.swift, and SessionMcp.swift.

export type McpCheckState = 'checking' | 'connected' | 'needs-sign-in' | 'project-only' | 'error';

export interface McpCheck {
  state: McpCheckState;
  tools?: number;
  startMs?: number;
  initializeMs?: number;
  toolsMs?: number;
  reason?: string;
  step?: string;
  seconds?: number;
  status?: number;
  detail?: string;
  /** Its saved keys were given for another address or command: the computer asks before it uses them. */
  held?: boolean;
}

export function mcpCheckFailure(check: McpCheck, command: string | undefined, url: string | undefined,
  language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  const detail = check.detail?.trim() ?? '';
  const suffix = detail ? (zh ? '（' + detail + '）' : ' (' + detail + ')') : '';
  if (check.reason === 'command-not-found') {
    const name = detail || command?.trim();
    if (!name) return zh ? '找不到命令' : 'Command not found';
    return zh ? '找不到命令：' + name : 'Command not found: ' + name;
  }
  if (check.reason === 'exited') return (zh ? '启动后退出' : 'Exited after start') + suffix;
  if (check.reason === 'timeout') {
    const step = check.step?.trim();
    if (!step || check.seconds === undefined || !Number.isFinite(check.seconds)) {
      return zh ? '等待回答超时' : 'The check timed out';
    }
    return zh ? step + ' ' + check.seconds + ' 秒没有回答' : 'No answer to ' + step + ' in ' + check.seconds + ' s';
  }
  if (check.reason === 'missing-variable') {
    if (!detail) return zh ? '未设置所需的环境变量' : 'A required environment variable is not set';
    return zh ? '没设 ' + detail : detail + ' is not set';
  }
  if (check.reason === 'http' || check.reason === 'cannot-connect') {
    // Show only the host, never the credentials, path or query.
    const match = /^https?:\/\/([^/?#\s]+)/i.exec(url?.trim() ?? '');
    const authority = match ? match[1] : '';
    const host = authority.slice(authority.lastIndexOf('@') + 1);
    if (check.reason === 'http') {
      if (!host || check.status === undefined || !Number.isFinite(check.status)) {
        return zh ? 'HTTP 请求失败' : 'HTTP request failed';
      }
      return host + (zh ? ' 返回 HTTP ' : ' returned HTTP ') + check.status;
    }
    if (!host) return zh ? '连不上服务器' : 'Can’t connect to the server';
    return (zh ? '连不上 ' : 'Can’t connect to ') + host;
  }
  return (zh ? '检查失败' : 'Check failed') + suffix;
}

export interface McpCheckStep {
  phase: 'start' | 'initialize' | 'tools';
  ms: number;
  tools?: number;
}

/** Older hosts can omit a duration. Zero is a measured step, not a missing one. */
export function mcpCheckSteps(check: McpCheck | undefined): McpCheckStep[] {
  const steps: McpCheckStep[] = [];
  if (check?.state !== 'connected') return steps;
  if (check.startMs !== undefined && check.startMs >= 0 && Number.isFinite(check.startMs)) {
    steps.push({ phase: 'start', ms: check.startMs });
  }
  if (check.initializeMs !== undefined && check.initializeMs >= 0 && Number.isFinite(check.initializeMs)) {
    steps.push({ phase: 'initialize', ms: check.initializeMs });
  }
  if (check.toolsMs !== undefined && check.toolsMs >= 0 && Number.isFinite(check.toolsMs)) {
    steps.push({ phase: 'tools', ms: check.toolsMs, tools: check.tools });
  }
  return steps;
}

export interface McpMarketConnection {
  state: 'connected' | 'disconnected' | 'needs-reconnect' | 'error';
  account?: string;
  reason?: string;
  message?: string;
}

export interface McpConnectStart {
  loginId: string;
  kind: 'browser' | 'device' | 'open';
  url?: string;
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  openedOnHost?: boolean;
}

export interface McpOpenConnectResult {
  opened: boolean;
}

export interface McpToolInfo {
  name: string;
  summary: string;
  bytes: number;
  tags: string[];
  off: boolean;
  change?: 'added' | 'changed';
  held?: boolean;
}

export interface McpAgentCost {
  agentId: string;
  carry: string;
  tokens: number;
}

export interface McpServerInsight {
  serverId: string;
  tools: McpToolInfo[] | null;
  agents: McpAgentCost[];
}

export interface McpInstanceInfo {
  id: string;
  sharing: string;
  sessionId?: string;
  folder: string;
  startedAt?: number;
  lastCallAt?: number;
  stopsAt?: number;
  running: boolean;
}

export interface McpCallRecord {
  at: number;
  serverId: string;
  sessionId?: string;
  agentId?: string;
  tool: string;
  ms: number;
  bytes: number;
  result: string;
  error?: string;
  folder?: string;
  app?: string;
}

export interface McpServerLog {
  instance: string;
  serverId: string;
  sessionId?: string;
  folder: string;
  running: boolean;
  text: string;
}

export type McpToolGuardMode = 'hold' | 'note' | 'by-agent';

export interface McpToolChangesFull {
  serverId: string;
  guard: McpToolGuardMode;
  added: string[];
  changed: string[];
  removed: string[];
  since: number;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  properties: McpToolParamSpec[];
}

export interface McpToolParamSpec {
  name: string;
  typeText: string;
}

export interface McpToolDiff {
  name: string;
  kind: 'added' | 'changed' | 'removed';
  before?: McpToolDefinition;
  after?: McpToolDefinition;
}

export interface McpDiffLine {
  added: boolean;
  text: string;
}

export interface McpConfigSource {
  path: string;
  agentId?: string;
  app?: string;
  project?: string;
  entryName?: string;
}

export interface McpSpecHeaderOrEnv {
  name: string;
  value?: string;
  input: boolean;
  secret?: boolean;
  description?: string;
}

export interface McpServerSpec {
  type: 'stdio' | 'http' | 'sse';
  command?: string;
  args: string[];
  url?: string;
  transport?: string;
  oauthFlow?: 'browser' | 'device';
  headers: McpSpecHeaderOrEnv[];
  env: McpSpecHeaderOrEnv[];
}

export interface McpRunConfig {
  mode: 'session' | 'folder' | 'all' | 'agent';
  idleMinutes: number;
  startSeconds: number;
}

export interface McpProjectsScope {
  mode: 'only' | 'except';
  paths: string[];
}

export interface McpLibraryServer {
  id: string;
  name: string;
  title: string;
  source: string;
  version: string | null;
  site?: string;
  spec: McpServerSpec;
  agents: 'all' | string[];
  on: boolean;
  run: McpRunConfig;
  toolsOff: string[];
  projects?: McpProjectsScope;
  importedFrom: McpConfigSource[];
  terminal?: boolean;
  /** Read-only version from the same settings response as this server. */
  keyTargetVersion?: string;
  serverRevision?: string;
  /** Preserved raw server JSON object for lossless round-trip writes via `settings.update` `mcpEdit`. */
  raw?: Object;
}

export interface McpDiscoverySourceFull {
  id: string;
  name: string;
  path: string;
  agentId?: string;
  app?: string;
  project?: string;
  keys: string[];
  imported: boolean;
}

export interface McpDiscoveryFileError {
  source: McpConfigSource;
  reason: string;
  line?: number;
}

export interface McpDiscoveryRowFull {
  id: string;
  name: string;
  spec: McpServerSpec;
  sources: McpDiscoverySourceFull[];
  differentKeys: string[];
  existing: string[];
  nameConflict: boolean;
  isNew: boolean;
}

export interface McpDiscoveryResult {
  servers: McpDiscoveryRowFull[];
  errors: McpDiscoveryFileError[];
  notice: string | null;
}

export interface McpImportChoice {
  id: string;
  sourceId?: string;
  name: string;
  agents: 'all' | string[];
  another?: boolean;
}

export interface McpTerminalRow {
  target: string;
  file: string;
  on: boolean;
  unsupported?: string;
  own: number;
  backedUpAt?: number;
  changed: number;
  error?: string;
  shared: string[];
}

export interface McpTerminalFileChange {
  path: string;
  keys: string[];
  kind: string;
  tools?: number;
  before: string;
  after: string;
}

export interface McpTerminalPlanImport {
  name: string;
  command: string;
  keys: boolean;
}

export interface McpTerminalPlanEntry {
  name: string;
  replaces: boolean;
}

export interface McpTerminalPlan {
  target: string;
  id: string;
  files: McpTerminalFileChange[];
  imports: McpTerminalPlanImport[];
  entries: McpTerminalPlanEntry[];
}

export interface McpTerminalOffPlan {
  target: string;
  back: McpTerminalPlanImport[];
  removed: string[];
  tools: number;
}

/** An entry Kettu wrote in a terminal's or an app's file that was changed outside Kettu. */
export interface McpTerminalDrift {
  name: string;
  /** `unknown` for a change this app does not know. */
  kind: 'changed' | 'removed' | 'unknown';
  /** What the file's entry runs or connects to now; empty when the computer cannot read the entry. */
  command?: string;
  keys: boolean;
}

/** `file` keeps what the file has now, `kettu` puts Kettu's entry back. */
export interface McpDriftChoice {
  name: string;
  choice: 'file' | 'kettu';
}

export interface McpTerminalBackup {
  id: string;
  at: number;
  reason: string;
  servers: number;
  first: boolean;
}

export interface McpStatusTool {
  name: string;
  description: string;
}

export interface McpStatusServer {
  name: string;
  title: string;
  builtIn: boolean;
  running: boolean;
  error?: string;
  tools: McpStatusTool[];
}

export interface McpStatusPlace {
  agentId: string;
  path: string;
  exists: boolean;
  project: boolean;
  listCommand?: string;
}

export interface McpStatusResult {
  servers: McpStatusServer[];
  places: McpStatusPlace[];
}

// MARK: - Pure Domain Logic Helpers

export function mcpToolChangesCount(changes: McpToolChangesFull | null | undefined): number {
  if (changes === null || changes === undefined) return 0;
  return changes.added.length + changes.changed.length;
}

export function mcpToolChangesHeld(changes: McpToolChangesFull | null | undefined): boolean {
  if (changes === null || changes === undefined) return false;
  return changes.guard === 'hold' && mcpToolChangesCount(changes) > 0;
}

/** Matches iOS `McpCheck.shown(check, oauth, connection)`. */
export function shownMcpCheck(
  check: McpCheck | undefined,
  oauth: boolean,
  connection: McpMarketConnection | undefined,
): McpCheck | undefined {
  if (check?.state === 'checking') return check;
  if (check?.state === 'needs-sign-in' && connection?.state === 'connected') return undefined;
  if (oauth && connection !== undefined) {
    if (connection.state === 'connected') return check;
    if (check?.state === 'error') return check;
    return { state: 'needs-sign-in' };
  }
  return check;
}

/** Matches iOS `McpDiscoveryRow.listedAsFound`. */
export function isDiscoveryRowListedAsFound(row: McpDiscoveryRowFull): boolean {
  if (row.existing.length === 0) return true;
  if (row.differentKeys.length > 0) {
    return row.sources.some((s: McpDiscoverySourceFull): boolean => !s.imported);
  }
  return false;
}

/** Matches iOS `McpImportPlan.validName`. */
export function isValidMcpServerName(name: string): boolean {
  if (name === 'kettu') return false;
  return /^[a-z0-9][a-z0-9_-]{0,47}$/.test(name);
}

/** Computes description diff lines for `McpToolReviewSheet`. */
export function mcpToolDiffDescriptionLines(diff: McpToolDiff): McpDiffLine[] {
  if (diff.kind === 'removed') return [];
  const before = (diff.before?.description ?? '').trim();
  const after = (diff.after?.description ?? '').trim();
  if (diff.kind === 'added') {
    return after.length > 0 ? [{ added: true, text: after }] : [];
  }
  if (before === after) return [];
  const out: McpDiffLine[] = [];
  if (before.length > 0) out.push({ added: false, text: before });
  if (after.length > 0) out.push({ added: true, text: after });
  return out;
}

/** Computes parameter diff lines for `McpToolReviewSheet`. */
export function mcpToolDiffParameterLines(diff: McpToolDiff): McpDiffLine[] {
  if (diff.kind === 'removed') return [];
  const beforeMap = new Map<string, string>();
  const afterMap = new Map<string, string>();
  const bProps = diff.before?.properties ?? [];
  const aProps = diff.after?.properties ?? [];
  for (let i = 0; i < bProps.length; i++) beforeMap.set(bProps[i].name, bProps[i].typeText);
  for (let i = 0; i < aProps.length; i++) afterMap.set(aProps[i].name, aProps[i].typeText);

  if (diff.kind === 'added') {
    if (aProps.length === 0) return [];
    const sorted = aProps.slice().sort((a: McpToolParamSpec, b: McpToolParamSpec): number => a.name.localeCompare(b.name));
    return [{ added: true, text: sorted.map((p: McpToolParamSpec): string => `${p.name}: ${p.typeText}`).join(', ') }];
  }

  const combinedKeys = Array.from(beforeMap.keys()).concat(Array.from(afterMap.keys()));
  const allKeys = Array.from(new Set<string>(combinedKeys)).sort((a: string, b: string): number => a.localeCompare(b));
  const lines: McpDiffLine[] = [];
  for (let i = 0; i < allKeys.length; i++) {
    const k = allKeys[i];
    const oldVal = beforeMap.get(k);
    const newVal = afterMap.get(k);
    if (oldVal === newVal) continue;
    if (oldVal !== undefined) lines.push({ added: false, text: `${k}: ${oldVal}` });
    if (newVal !== undefined) lines.push({ added: true, text: `${k}: ${newVal}` });
  }
  return lines;
}

/** Shell-like command splitter matching iOS `McpCommand.split` (returns null on unclosed quote). */
export function splitMcpCommandLine(line: string): string[] | null {
  const args: string[] = [];
  let cur = '';
  let hasToken = false;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < line.length && (line[i + 1] === '"' || line[i + 1] === '\\')) {
        cur += line[++i];
      } else if (ch === '"') {
        quote = '';
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (hasToken) {
        args.push(cur);
        cur = '';
        hasToken = false;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      hasToken = true;
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (quote.length > 0) return null;
  if (hasToken) args.push(cur);
  return args;
}

/** Shell-like command formatter matching iOS `McpCommand.format`. */
export function formatMcpCommandLine(command: string, args: string[]): string {
  const parts = [command].concat(args);
  const formatted: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length > 0 && /^[a-zA-Z0-9_./:@=+-]+$/.test(p)) {
      formatted.push(p);
    } else {
      formatted.push(`'${p.replace(/'/g, "'\\''")}'`);
    }
  }
  return formatted.join(' ');
}

/** What Kettu's own entry for a server runs or connects to. */
export function mcpSpecCommandLine(spec: McpServerSpec): string {
  if (spec.url !== undefined && spec.url.length > 0) return spec.url;
  const command = spec.command ?? '';
  return command.length > 0 ? formatMcpCommandLine(command, spec.args) : '';
}

/** What the file has now is known, so it can be shown beside Kettu's. */
export function isMcpDriftReadable(drift: McpTerminalDrift): boolean {
  return drift.kind === 'removed' || (drift.kind === 'changed' && (drift.command ?? '').trim().length > 0);
}

/** What is picked before the user picks: the file's version, and nothing for an entry that cannot be read. */
export function firstMcpDriftChoices(drifts: ReadonlyArray<McpTerminalDrift>): McpDriftChoice[] {
  return drifts.filter(isMcpDriftReadable)
    .map((drift: McpTerminalDrift): McpDriftChoice => ({ name: drift.name, choice: 'file' }));
}

/** Whether every entry has a pick, so the choices can be applied. */
export function areMcpDriftsDecided(drifts: ReadonlyArray<McpTerminalDrift>, choices: ReadonlyArray<McpDriftChoice>): boolean {
  return drifts.length > 0 && drifts.every((drift: McpTerminalDrift): boolean =>
    choices.some((choice: McpDriftChoice): boolean => choice.name === drift.name));
}

export function terminalTargetDisplayName(target: string): string {
  if (target === 'app:claude-desktop') return 'Claude Desktop';
  if (target === 'app:cursor') return 'Cursor';
  if (target === 'app:vscode') return 'VS Code';
  if (target === 'app:windsurf') return 'Windsurf';
  if (target === 'app:devin') return 'Devin Desktop';
  if (target === 'app:zed') return 'Zed';
  if (target.startsWith('app:')) return target.slice(4);
  if (target === 'claude-code') return 'Claude Code';
  if (target === 'codex') return 'Codex';
  if (target === 'opencode') return 'OpenCode';
  if (target === 'antigravity') return 'Antigravity';
  if (target === 'gemini') return 'Gemini CLI';
  if (target === 'copilot') return 'GitHub Copilot';
  return target;
}

export function mcpTerminalSwitchDisabled(row: McpTerminalRow): boolean {
  return (row.unsupported !== undefined && row.unsupported.length > 0) ||
    (row.error !== undefined && row.error.length > 0 && !row.on);
}

export function activeMcpTerminalNames(rows: ReadonlyArray<McpTerminalRow>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].on) continue;
    const label = terminalTargetDisplayName(rows[i].target);
    if (!seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
}

export function formatTerminalNameList(names: ReadonlyArray<string>, language: string): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  const isZh = language.toLowerCase().startsWith('zh');
  if (names.length === 2) {
    return isZh ? `${names[0]} 和 ${names[1]}` : `${names[0]} and ${names[1]}`;
  }
  const head = names.slice(0, names.length - 1).join(isZh ? '、' : ', ');
  const tail = names[names.length - 1];
  return isZh ? `${head} 和 ${tail}` : `${head} and ${tail}`;
}

export function isMcpServerAlsoInTerminal(
  rows: ReadonlyArray<McpTerminalRow>,
  server: McpLibraryServer | null | undefined,
): boolean {
  if (server === null || server === undefined) return false;
  return activeMcpTerminalNames(rows).length > 0 && server.terminal !== false;
}

export function isUnsupportedTerminalSettingError(message: string): boolean {
  return /unknown setting\s+"[^"]*\.terminal"/i.test(message) ||
    /\.terminal["']?\s*(is\s+)?(unknown|unsupported|not allowed)/i.test(message);
}

export function isUnknownMethodError(message: string): boolean {
  return /unknown_method/i.test(message) || /unknown method/i.test(message);
}

export function isNotFoundRpcError(message: string): boolean {
  return /not_found/i.test(message) || /\bnot found\b/i.test(message);
}

const SAFE_MCP_TOOL_TAGS: ReadonlyArray<string> = [
  'read-only',
  'readonly',
  'safe',
  'idempotent',
];

/** Returns true if any tag marks the tool as risky (e.g. changes, deletes, write, destructive, exec). */
export function hasRiskToolTags(tags: ReadonlyArray<string>): boolean {
  for (let i = 0; i < tags.length; i++) {
    const normalized = tags[i].trim().toLowerCase();
    if (normalized.length === 0) continue;
    if (SAFE_MCP_TOOL_TAGS.indexOf(normalized) < 0) {
      return true;
    }
  }
  return false;
}

/**
 * Returns added/changed tool names that carry no risk tags so tool-change review can preselect
 * safe tools while leaving tools that modify or delete data unchecked for explicit confirmation.
 */
export function preselectSafeChangedTools(
  diffs: ReadonlyArray<McpToolDiff>,
  tagsByTool: Record<string, ReadonlyArray<string>>,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < diffs.length; i++) {
    const diff = diffs[i];
    if (diff.kind === 'removed') continue;
    const tags = tagsByTool[diff.name] ?? [];
    if (!hasRiskToolTags(tags)) {
      out.push(diff.name);
    }
  }
  return out;
}
