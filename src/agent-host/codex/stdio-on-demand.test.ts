import { expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import type { StdioAccess, StdioProgram } from '../mcp-router/codex-stdio'
import { extractConfiguredMcp } from './configured-mcp'
import type { ConfigReadResponse } from './protocol'
import { sessionConfig } from './resume-mcp'
import { routeCodexStdio } from './stdio-on-demand'

const cwd = process.cwd()
const words = { command: 'codex', args: [], env: { CODEX_HOME: '/alternate' } }
const launch = {
  spec: { ...words, shell: false, display: words },
  env: { HOST: 'private', EXPORTED: 'visible' },
  platform: process.platform as Platform,
}
const server = { command: 'node', args: ['private-value'], env_vars: ['EXPORTED'] }

it('overrides only the transport of an unambiguous enabled user server', async () => {
  const mcp_servers = {
    ok: { ...server, env: { KEY: 'secret' }, disabled_tools: ['remove'], tool_timeout_sec: 90 },
    node_repl: server,
    cua: server,
    cua_repl: server,
    'computer-use': server,
    foreign: { ...server, unknown: true },
    off: { ...server, enabled: false },
    remote: { url: 'https://example.test' },
    executor: { ...server, environment_id: 'remote' },
    tight: { ...server, tool_timeout_sec: 1 },
    replaced: server,
    shadowed: server,
  }
  const response: ConfigReadResponse = {
    config: { mcp_servers },
    layers: [
      { name: { type: 'project' }, config: { mcp_servers: { shadowed: server, unsafe: server } } },
      { name: { type: 'user' }, config: { mcp_servers } },
    ],
  }
  const registered: StdioProgram[] = []
  const access: StdioAccess = {
    origin: 'http://127.0.0.1:1',
    bridge: process.execPath,
    register: (_, spec) => {
      registered.push(spec)
      return 'token'
    },
  }
  const configured = extractConfiguredMcp(response, false)
  const built = sessionConfig(cwd, { projectServers: ['replaced'] }, [cwd], configured)
  await routeCodexStdio(built, response, configured, launch, cwd, access)
  expect(built.config.mcp_servers).toEqual({
    replaced: { enabled: false, command: 'node' },
    ok: {
      command: process.execPath,
      args: ['mcp', 'connect', 'codex-stdio'],
      env: { KETTU_MCP_URL: access.origin, KETTU_MCP_TOKEN: 'token' },
    },
  })
  expect(registered).toEqual([
    {
      command: 'node',
      args: ['private-value'],
      cwd,
      account: '/alternate',
      env: { EXPORTED: 'visible', KEY: 'secret' },
      startMs: 30000,
    },
  ])
  expect(built.dynamicMcpServers.size).toBe(0)
  const original = sessionConfig(cwd, {}, [cwd], configured)
  await routeCodexStdio(original, null, configured, launch, cwd, access)
  await routeCodexStdio(original, response, configured, launch, cwd)
  await routeCodexStdio(original, response, configured, launch, cwd, { ...access, bridge: cwd })
  await routeCodexStdio(original, response, configured, launch, cwd, {
    ...access,
    register: () => null,
  })
  expect(original.config.mcp_servers).toBeUndefined()
  expect(registered).toHaveLength(1)
})
