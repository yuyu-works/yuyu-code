import { describe, expect, it } from 'vitest'
import type { BotCardFields } from '../bot-card-fields'
import type { BotToolItem } from '../bot-tools'
import {
  hasAllShownParts,
  heldNeedsFullConsent,
  isShownPart,
  LEGACY_HIGH_PERMISSIONS,
  needsFullConsent,
  partsOf,
  SHOWN_PARTS,
} from './shown-parts'

const baseBot: BotCardFields = {
  name: 'Helper',
  handle: 'helper',
  description: '',
  avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
  agentId: 'claude-code',
  model: null,
  effort: null,
  targets: [],
  scope: { level: 'read', web: false },
  limits: {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  },
}

const skillTool: BotToolItem = {
  kind: 'skill',
  id: 'skill-1',
  name: 'review',
  source: 'local',
}

const mcpTool: BotToolItem = {
  kind: 'mcp',
  id: 'mcp-1',
  name: 'github',
  source: 'manual',
}

describe('partsOf', () => {
  it('requires files only when a bot_channel_reply carries files', () => {
    expect(partsOf({ kind: 'bot_channel_reply' })).toEqual([])
    expect(partsOf({ kind: 'bot_channel_reply', files: [] })).toEqual([])
    expect(
      partsOf({
        kind: 'bot_channel_reply',
        files: [{ name: 'report.pdf', size: 120, kind: 'file' }],
      }),
    ).toEqual(['files'])
  })

  it('requires tools when bot_change changes ownTools or installedTools, except on delete', () => {
    expect(partsOf({ kind: 'bot_change', action: 'create', bot: baseBot, before: null })).toEqual(
      [],
    )
    expect(
      partsOf({
        kind: 'bot_change',
        action: 'create',
        bot: { ...baseBot, ownTools: [skillTool] },
        before: null,
      }),
    ).toEqual(['tools'])
    expect(
      partsOf({
        kind: 'bot_change',
        action: 'create',
        bot: { ...baseBot, installedTools: false },
        before: null,
      }),
    ).toEqual(['tools'])
    expect(
      partsOf({
        kind: 'bot_change',
        action: 'update',
        bot: { ...baseBot, name: 'Renamed', ownTools: [skillTool] },
        before: { ...baseBot, ownTools: [skillTool] },
      }),
    ).toEqual([])
    expect(
      partsOf({
        kind: 'bot_change',
        action: 'update',
        bot: { ...baseBot, ownTools: [skillTool, mcpTool] },
        before: { ...baseBot, ownTools: [skillTool] },
      }),
    ).toEqual(['tools'])
    expect(
      partsOf({
        kind: 'bot_change',
        action: 'update',
        bot: { ...baseBot, ownTools: [] },
        before: { ...baseBot, ownTools: [skillTool] },
      }),
    ).toEqual(['tools'])
    expect(
      partsOf({
        kind: 'bot_change',
        action: 'update',
        bot: { ...baseBot, installedTools: false },
        before: baseBot,
      }),
    ).toEqual(['tools'])
    expect(
      partsOf({
        kind: 'bot_change',
        action: 'delete',
        bot: { ...baseBot, ownTools: [skillTool], installedTools: false },
        before: null,
      }),
    ).toEqual([])
  })

  it('requires handoff when bot_target_access carries handoff', () => {
    expect(partsOf({ kind: 'bot_target_access' })).toEqual([])
    expect(
      partsOf({
        kind: 'bot_target_access',
        handoff: {
          botId: 'bot-2',
          name: 'Ops',
          handle: 'ops',
          text: 'Check status',
        },
      }),
    ).toEqual(['handoff'])
  })

  it('requires folderTrust when project_mcp sets folderTrust', () => {
    expect(partsOf({ kind: 'project_mcp' })).toEqual([])
    expect(partsOf({ kind: 'project_mcp', folderTrust: false })).toEqual([])
    expect(partsOf({ kind: 'project_mcp', folderTrust: true })).toEqual(['folderTrust'])
  })

  it('requires allowedTools only for plugin extension_change installs with allowedTools', () => {
    const baseInstall = {
      kind: 'plugin' as const,
      installedId: null,
      listingId: null,
      name: 'demo',
      title: 'Demo',
      publisher: null,
      trust: 'community' as const,
      sourceKind: 'local' as const,
      sourceLabel: '/tmp/demo',
      risk: 'high' as const,
    }
    expect(partsOf({ kind: 'extension_change', install: null })).toEqual([])
    expect(partsOf({ kind: 'extension_change', install: baseInstall })).toEqual([])
    expect(
      partsOf({ kind: 'extension_change', install: { ...baseInstall, allowedTools: [] } }),
    ).toEqual([])
    expect(
      partsOf({
        kind: 'extension_change',
        install: { ...baseInstall, kind: 'skill', allowedTools: ['Bash(git:*)'] },
      }),
    ).toEqual([])
    expect(
      partsOf({
        kind: 'extension_change',
        install: { ...baseInstall, allowedTools: ['Bash(git:*)'] },
      }),
    ).toEqual(['allowedTools'])
    const server = { name: 'tracker', type: 'sse' as const, runs: 'https://tracker.example.com' }
    for (const inputs of [{ variables: ['TEAM'] }, { usesSecrets: true }]) {
      const required = partsOf({
        kind: 'extension_change',
        install: { ...baseInstall, servers: [{ ...server, ...inputs }] },
      })
      expect(required).toEqual(['serverInputs'])
      expect(hasAllShownParts(['allowedTools'], required)).toBe(false)
    }
  })
})

describe('needsFullConsent', () => {
  it('does not require access for the six legacy high-risk permissions', () => {
    for (const permission of LEGACY_HIGH_PERMISSIONS) {
      expect(needsFullConsent({ permissions: [permission] })).toBe(false)
    }
    expect(needsFullConsent({ permissions: [...LEGACY_HIGH_PERMISSIONS] })).toBe(false)
  })

  it('requires access for newer high-risk permissions and allows, not domain network grants', () => {
    expect(needsFullConsent({ permissions: ['process.run'] })).toBe(true)
    expect(needsFullConsent({ permissions: ['network:*'] })).toBe(true)
    expect(needsFullConsent({ permissions: ['native'] })).toBe(true)
    expect(needsFullConsent({ permissions: ['network:example.com'] })).toBe(false)
    expect(needsFullConsent({ permissions: ['tools', 'sessions.summary'] })).toBe(false)
    expect(
      needsFullConsent({
        permissions: [],
        allows: [{ item: 'skill', name: 'review', kind: 'tool', what: 'Bash(git:*)', high: true }],
      }),
    ).toBe(true)
    expect(needsFullConsent({ permissions: [], allows: [] })).toBe(false)
  })
})

describe('heldNeedsFullConsent', () => {
  it('detects new high permissions, MCP servers, native binaries, and allowances', () => {
    expect(heldNeedsFullConsent({ permissions: ['sessions.content'] })).toBe(false)
    expect(heldNeedsFullConsent({ permissions: ['network:example.com'] })).toBe(false)
    expect(heldNeedsFullConsent({ permissions: ['process.run'] })).toBe(true)
    expect(
      heldNeedsFullConsent({
        permissions: [],
        servers: [{ name: 'local', type: 'stdio', runs: 'node server.js', change: 'added' }],
      }),
    ).toBe(true)
    expect(heldNeedsFullConsent({ permissions: [], native: true })).toBe(true)
    expect(
      heldNeedsFullConsent({
        permissions: [],
        allows: [{ item: 'skill', name: 'review', kind: 'tool', what: 'Read', high: false }],
      }),
    ).toBe(true)
  })
})

describe('SHOWN_PARTS', () => {
  it('recognizes hold as a declared shown part', () => {
    expect(SHOWN_PARTS).toContain('hold')
    expect(isShownPart('hold')).toBe(true)
  })
})
