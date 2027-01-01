import path from 'node:path'
import { isExecutableFile } from '../find-command'
import type { CodexLaunch } from './connection'
import type { ConfigReadResponse, JsonValue } from './protocol'
import type { BuiltSessionConfig } from './resume-mcp'
import type { StdioAccess, StdioProgram } from '../mcp-router/codex-stdio'
import {
  isRecord,
  type ConfiguredMcpServers,
  CODEX_COMPUTER_USE_MCP_SERVERS,
  CODEX_COMPUTER_USE_PLUGIN_RE,
} from './configured-mcp'
import { stdioEnv } from './stdio-env'

const fields = new Set([
  'command',
  'args',
  'env',
  'env_vars',
  'cwd',
  'enabled',
  'environment_id',
  'required',
  'startup_timeout_sec',
  'startup_timeout_ms',
  'tool_timeout_sec',
  'enabled_tools',
  'disabled_tools',
  'tools',
  'default_tools_approval_mode',
  'supports_parallel_tool_calls',
  'tool_input_schema_max_bytes',
  'omit_tools_from',
  'startup_readiness',
])

function program(
  raw: Record<string, unknown>,
  cwd: string,
  launch: CodexLaunch,
): StdioProgram | null {
  if (Object.keys(raw).some((key) => !fields.has(key))) return null
  if (raw.enabled === false || (raw.environment_id && raw.environment_id !== 'local')) return null
  const { command, args = [], env = {}, env_vars = [] } = raw
  if (
    typeof command !== 'string' ||
    !command.trim() ||
    /(?:^|[/\\])(?:kettu-mcp-bridge|node_repl|cua_repl)(?:\.exe)?$/i.test(command)
  )
    return null
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) return null
  if (!isRecord(env) || !Object.values(env).every((value) => typeof value === 'string')) return null
  if (!Array.isArray(env_vars)) return null
  const names: string[] = []
  for (const value of env_vars) {
    if (typeof value === 'string') names.push(value)
    else if (
      isRecord(value) &&
      typeof value.name === 'string' &&
      Object.keys(value).every((k) => k === 'name' || k === 'source') &&
      (value.source == null || value.source === 'local')
    )
      names.push(value.name)
    else return null
  }
  if ([...Object.keys(env), ...names].some((key) => /^KETTU_MCP_(URL|TOKEN|SESSION)$/i.test(key)))
    return null
  const p = launch.platform === 'win32' ? path.win32 : path.posix
  if (raw.cwd != null && (typeof raw.cwd !== 'string' || !p.isAbsolute(raw.cwd))) return null
  const folder = raw.cwd ?? cwd
  // codex-mcp/src/rmcp_client.rs. A short tool deadline must not pay for a cold start.
  const startMs =
    typeof raw.startup_timeout_sec === 'number'
      ? raw.startup_timeout_sec * 1000
      : (raw.startup_timeout_ms ?? 30000)
  const toolSeconds = raw.tool_timeout_sec ?? 300
  if (
    typeof startMs !== 'number' ||
    typeof toolSeconds !== 'number' ||
    startMs <= 0 ||
    startMs > 2147483647 ||
    startMs >= toolSeconds * 1000
  )
    return null
  const host = { ...launch.env, ...launch.spec.env }
  const child = stdioEnv(host, env as Record<string, string>, names, launch.platform)
  return {
    command:
      command.includes('/') || (launch.platform === 'win32' && command.includes('\\'))
        ? p.resolve(folder, command)
        : command,
    args,
    env: child,
    cwd: folder,
    account: host.CODEX_HOME ?? '',
    startMs,
  }
}

export async function routeCodexStdio(
  built: BuiltSessionConfig,
  response: ConfigReadResponse | null,
  configured: ConfiguredMcpServers | null,
  launch: CodexLaunch | null,
  cwd: string,
  access?: StdioAccess,
): Promise<void> {
  if (!access || !launch || !configured?.own.size || !response?.layers?.length) return
  if (!(await isExecutableFile(access.bridge, launch.platform))) return
  const overrides: Record<string, JsonValue> = Object.assign(
    Object.create(null),
    built.config.mcp_servers,
  )
  for (const name of configured.own) {
    if (
      Object.hasOwn(overrides, name) ||
      name === 'node_repl' ||
      CODEX_COMPUTER_USE_MCP_SERVERS.some((key) => key === name) ||
      CODEX_COMPUTER_USE_PLUGIN_RE.test(name)
    )
      continue
    // An effective entry alone cannot prove provenance. Never fold in a project override.
    const sources = response.layers.filter((layer) =>
      Object.hasOwn(layer.config?.mcp_servers ?? {}, name),
    )
    const user = sources[0]
    if (sources.length !== 1 || user?.name?.type !== 'user' || user.disabledReason) continue
    const raw = user.config?.mcp_servers?.[name]
    const active = response.config?.mcp_servers?.[name]
    if (
      !isRecord(raw) ||
      !isRecord(active) ||
      raw.enabled === false ||
      Object.keys(raw).some((key) => !fields.has(key)) ||
      raw.command !== active.command
    )
      continue
    const spec = program(active, cwd, launch)
    if (!spec || spec.command === access.bridge) continue
    const token = access.register(name, spec)
    if (!token) continue
    // Only override transport fields. Codex still owns tool filtering, approval and timeouts.
    overrides[name] = {
      command: access.bridge,
      args: ['mcp', 'connect', 'codex-stdio'],
      env: { KETTU_MCP_URL: access.origin, KETTU_MCP_TOKEN: token },
    }
    built.config.mcp_servers = overrides
  }
}
