import { afterEach, describe, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import type { McpRunState } from '@shared/mcp-insight'
import { McpProblems } from '../host/mcp-problems'
import { setLocale } from '../i18n'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'
import { mcpNote, mcpNotices } from './mcp-notices'

function makeLive(id = 's1'): Live {
  return {
    id,
    record: { agentId: 'claude-code', acpSessionId: 'acp-1' },
    mcpNoticed: new Set<string>(),
    mcpTold: new Map<string, string>(),
  } as unknown as Live
}

function makeServer(name: string): MarketServer {
  return {
    id: `manual:${name}`,
    name,
    title: name,
    source: 'manual',
    version: null,
    spec: { type: 'stdio', command: '/opt/homebrew/bin/rea', args: [], env: [] },
    agents: 'all',
    on: true,
  }
}

function depsFor(
  problems: McpProblems,
): Pick<SessionManagerDeps, 'mcp' | 'agents' | 'diagnostics'> {
  return {
    mcp: { problems: (sid: string) => problems.of(sid) },
    agents: { name: () => 'Claude Code' },
    diagnostics: { log: () => {} },
  } as unknown as Pick<SessionManagerDeps, 'mcp' | 'agents' | 'diagnostics'>
}

function problemsFor(
  server: MarketServer,
  state: McpRunState,
  mask: (text: string) => string = (text) => text,
): McpProblems {
  return new McpProblems({
    handed: () => new Map([[server.id, { name: server.name, how: 'router' as const }]]),
    server: (id) => (id === server.id ? server : undefined),
    state: () => state,
    changes: () => null,
    off: () => new Set(),
    mask: () => mask,
  })
}

afterEach(() => {
  setLocale('en')
})

describe('mcpNotices and mcpNote for missing commands', () => {
  it('shows localized command-not-found copy in English and Chinese while keeping problemLine and deduplication unchanged', () => {
    const server = makeServer('rea')
    const problems = problemsFor(server, {
      state: 'error',
      reason: 'Command not found: /opt/homebrew/bin/rea',
      at: 1,
      missingCommand: '/opt/homebrew/bin/rea',
    })
    const deps = depsFor(problems)

    setLocale('en')
    const enLive = makeLive('s-en')
    const enFirst = mcpNotices(enLive, null, deps)
    expect(enFirst).toEqual([
      {
        severity: 'warning',
        title: 'rea did not connect',
        description:
          "/opt/homebrew/bin/rea was not found on this computer. Install it, or change its path on the server's page in the Marketplace, then restart the session.",
        mcpServer: { id: server.id, why: 'failed' },
      },
    ])
    // Same problemKey deduplicates subsequent notices even if reason/command differ.
    expect(mcpNotices(enLive, null, deps)).toEqual([])

    const note = mcpNote(enLive, 'turn-1', deps)
    expect(note).toContain('"rea": it did not connect. Its page in the Marketplace says why.')
    expect(note).not.toContain('/opt/homebrew/bin/rea')

    setLocale('zh-CN')
    const zhLive = makeLive('s-zh')
    expect(mcpNotices(zhLive, null, deps)).toEqual([
      {
        severity: 'warning',
        title: 'rea 没有连上',
        description:
          '这台电脑上找不到命令 /opt/homebrew/bin/rea。装好它，或者在市场里打开这个服务器改路径，再重启会话。',
        mcpServer: { id: server.id, why: 'failed' },
      },
    ])
  })

  it('keeps the original reason text for other failures without missingCommand', () => {
    const server = makeServer('rea')
    const problems = problemsFor(server, {
      state: 'error',
      reason: 'Command not found: /opt/homebrew/bin/rea',
      at: 1,
    })
    const deps = depsFor(problems)

    setLocale('zh-CN')
    expect(mcpNotices(makeLive(), null, deps)).toEqual([
      {
        severity: 'warning',
        title: 'rea 没有连上',
        description: 'Command not found: /opt/homebrew/bin/rea',
        mcpServer: { id: server.id, why: 'failed' },
      },
    ])
  })

  it('masks secrets embedded in missingCommand', () => {
    const server = makeServer('rea')
    const problems = problemsFor(
      server,
      {
        state: 'error',
        reason: 'Command not found: /opt/bin/rea-fixture-key-999',
        at: 1,
        missingCommand: '/opt/bin/rea-fixture-key-999',
      },
      (text) => text.replaceAll('fixture-key-999', '[redacted]'),
    )
    const deps = depsFor(problems)

    setLocale('en')
    const [notice] = mcpNotices(makeLive(), null, deps)
    expect(notice?.description).toContain('/opt/bin/rea-[redacted] was not found on this computer.')
    expect(notice?.description).not.toContain('fixture-key-999')
  })
})

describe('mcpNotices mcpServer metadata', () => {
  it('attaches mcpServer for held, key, sign-in, and failed library servers and omits it for copy, project servers, and Antigravity blocked notices', () => {
    const heldServer: MarketServer = { ...makeServer('context7'), id: 'kettu:abcdefgh23' }
    const keyServer: MarketServer = { ...makeServer('linear'), id: 'manual:linear' }
    const signInServer: MarketServer = { ...makeServer('notion'), id: 'manual:notion' }
    const failedServer: MarketServer = { ...makeServer('figma'), id: 'manual:figma' }
    const copyServer: MarketServer = { ...makeServer('github'), id: 'manual:github' }
    const projectServer: MarketServer = {
      ...makeServer('localdb'),
      id: 'project:abcdef0123456789abcdef01',
    }

    const servers = new Map<string, MarketServer>([
      [heldServer.id, heldServer],
      [keyServer.id, keyServer],
      [signInServer.id, signInServer],
      [failedServer.id, failedServer],
      [copyServer.id, copyServer],
      [projectServer.id, projectServer],
    ])
    const problems = new McpProblems({
      handed: () =>
        new Map([
          [heldServer.id, { name: heldServer.name, how: 'router' as const }],
          [signInServer.id, { name: signInServer.name, how: 'router' as const }],
          [failedServer.id, { name: failedServer.name, how: 'router' as const }],
          [projectServer.id, { name: projectServer.name, how: 'router' as const }],
        ]),
      server: (id) => servers.get(id),
      state: (server) => {
        if (server.id === signInServer.id) return { state: 'needs-sign-in' }
        if (server.id === failedServer.id || server.id === projectServer.id) {
          return { state: 'error', reason: 'boom', at: 1 }
        }
        return { state: 'running', instances: 1 }
      },
      changes: (server) =>
        server.id === heldServer.id
          ? {
              serverId: server.id,
              guard: 'hold',
              added: ['resolve_docs'],
              changed: [],
              removed: [],
              since: 1,
            }
          : null,
      off: () => new Set(),
      mask: () => (text) => text,
    })

    const live = makeLive('s-all')
    problems.skip(live.id, keyServer, 'key')
    problems.copy(live.id, copyServer, ['github-own'])

    const deps = depsFor(problems)
    const notices = mcpNotices(live, null, deps)

    expect(notices.find((n) => n.title.includes('context7'))?.mcpServer).toEqual({
      id: heldServer.id,
      why: 'held',
    })
    expect(notices.find((n) => n.title.includes('linear'))?.mcpServer).toEqual({
      id: keyServer.id,
      why: 'key',
    })
    expect(notices.find((n) => n.title.includes('notion'))?.mcpServer).toEqual({
      id: signInServer.id,
      why: 'sign-in',
    })
    expect(notices.find((n) => n.title.includes('figma'))?.mcpServer).toEqual({
      id: failedServer.id,
      why: 'failed',
    })

    const copyNotice = notices.find((n) => n.title.includes('github'))
    expect(copyNotice).toBeDefined()
    expect(copyNotice?.mcpServer).toBeUndefined()

    const projectNotice = notices.find((n) => n.title.includes('localdb'))
    expect(projectNotice).toBeDefined()
    expect(projectNotice?.mcpServer).toBeUndefined()

    // problemKey stays based on server name + why, so a second pass does not repeat notices.
    expect(mcpNotices(live, null, deps)).toEqual([])

    // mcpNote for the agent must not leak internal server ids.
    const note = mcpNote(live, 'turn-1', deps)
    expect(note).not.toBeNull()
    expect(note).not.toContain(heldServer.id)
    expect(note).not.toContain(keyServer.id)
    expect(note).not.toContain(signInServer.id)
    expect(note).not.toContain(failedServer.id)

    // Antigravity blocked notice has no mcpServer.
    const agyLive = {
      ...makeLive('s-agy'),
      record: { agentId: 'antigravity', acpSessionId: 'acp-agy' },
    } as unknown as Live
    const agyNotices = mcpNotices(agyLive, 'end_turn', {
      mcp: { problems: () => [], hasConnected: () => false },
      agents: { name: () => 'Antigravity' },
      diagnostics: { log: () => {} },
    } as unknown as Pick<SessionManagerDeps, 'mcp' | 'agents' | 'diagnostics'>)
    expect(agyNotices).toHaveLength(1)
    expect(agyNotices[0]?.mcpServer).toBeUndefined()
  })
})
