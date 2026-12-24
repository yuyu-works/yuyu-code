import { expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { SERVICE_BRIDGE_NAME, SERVICE_NAME } from '../service-name'
import { bridgeEntry, libraryServers } from './servers'

const NOTES: MarketServer = {
  id: 'manual:notes',
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec: { type: 'stdio', command: 'notes-server', args: [], env: [] },
  agents: 'all',
  on: true,
}

it.each([
  ['win32', [{ name: 'SystemRoot', value: 'C:\\WINDOWS' }]],
  ['darwin', []],
] as const)('starts every bridge of a session with the same variables on %s', (platform, more) => {
  const access = { origin: 'http://127.0.0.1:4100', token: 'session-token', allow: () => {} }
  const env = { SYSTEMROOT: 'C:\\WINDOWS', PATH: '/bin', OPENAI_API_KEY: 'sk-users-own' }
  const options = { bridge: '/app/kettu-mcp-bridge', platform, env }
  const bridgeTo = (server: string) => ({
    type: 'stdio',
    command: '/app/kettu-mcp-bridge',
    args: ['mcp', 'connect', server, '--agent', 'doubao'],
    env: [
      { name: 'KETTU_MCP_URL', value: 'http://127.0.0.1:4100' },
      { name: 'KETTU_MCP_TOKEN', value: 'session-token' },
      ...more,
    ],
    secret: true,
  })

  const transports = { mcpHttp: false, mcpSse: false, mcpStdio: true }
  expect(
    libraryServers([NOTES], new Map(), 'doubao', transports, { ...options, router: access }),
  ).toEqual([{ name: 'notes', ...bridgeTo('notes') }])
  expect(
    bridgeEntry({ name: SERVICE_NAME }, SERVICE_BRIDGE_NAME, 'doubao', access, options),
  ).toEqual({ name: 'kettu', ...bridgeTo('kettu:session') })
})
