import { afterEach, describe, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import type { McpRunState } from '@shared/mcp-insight'
import { McpProblems } from '../host/mcp-problems'
import { setLocale } from '../i18n'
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
    const deps = {
      mcp: { problems: (sid: string) => problems.of(sid) },
      agents: { name: () => 'Claude Code' },
      diagnostics: { log: () => {} },
    }

    setLocale('en')
    const enLive = makeLive('s-en')
    const enFirst = mcpNotices(enLive, null, deps)
    expect(enFirst).toEqual([
      {
        severity: 'warning',
        title: 'rea did not connect',
        description:
          "/opt/homebrew/bin/rea was not found on this computer. Install it, or change its path on the server's page in the Marketplace, then restart the session.",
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
    const deps = {
      mcp: { problems: (sid: string) => problems.of(sid) },
      agents: { name: () => 'Claude Code' },
      diagnostics: { log: () => {} },
    }

    setLocale('zh-CN')
    expect(mcpNotices(makeLive(), null, deps)).toEqual([
      {
        severity: 'warning',
        title: 'rea 没有连上',
        description: 'Command not found: /opt/homebrew/bin/rea',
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
    const deps = {
      mcp: { problems: (sid: string) => problems.of(sid) },
      agents: { name: () => 'Claude Code' },
      diagnostics: { log: () => {} },
    }

    setLocale('en')
    const [notice] = mcpNotices(makeLive(), null, deps)
    expect(notice?.description).toContain('/opt/bin/rea-[redacted] was not found on this computer.')
    expect(notice?.description).not.toContain('fixture-key-999')
  })
})
