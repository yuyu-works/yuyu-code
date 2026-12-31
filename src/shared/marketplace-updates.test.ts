import { describe, expect, it } from 'vitest'
import {
  communityUpdateVersion,
  deriveMarketplaceUpdateSummary,
  deriveSidebarMarketplaceSignal,
  executeBatchUpdates,
  mapThemeMarketplaceUpdateOutcome,
  marketplaceSummaryItems,
  marketplaceSummaryNames,
  selectBatchUpdateSummaryToast,
  summarizeBatchUpdateOutcomes,
} from './marketplace-updates'
import type { MarketSkill } from './marketplace'
import type { NativePluginRecord } from './native-plugins'
import type { InstalledYuyuPlugin } from './plugins'
import type { WireWorkflowEntry, Workflow } from './workflow'

function makeWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    format: 1,
    name: 'Review PR',
    description: 'Reviews pull requests',
    locales: {},
    sendBackLimit: 2,
    steps: [
      {
        id: 'review',
        name: 'Review',
        by: 'agent',
        prompt: 'Inspect the diff and leave comments.',
        handIn: 'document',
        youReview: true,
        hint: null,
        outcomes: [{ name: 'done', to: [], end: 'done', limit: null }],
        tools: { mcp: ['github'], skills: ['code-review'] },
        reviewOf: [],
      },
    ],
    ...overrides,
  }
}

function makeNativePlugin(overrides: Partial<NativePluginRecord> = {}): NativePluginRecord {
  return {
    id: 'sh.kettu.remote-desktop',
    manifest: {
      id: 'sh.kettu.remote-desktop',
      name: 'Remote Desktop',
      version: '1.5.0',
      publisher: '@yuyu-works',
      official: true,
      runtimeTier: 3,
      category: 'desktop',
      platforms: ['darwin'],
      arches: ['arm64'],
      binaryName: 'yuyu-remote-desktop',
      sizeBytes: 2_000_000,
      sha256: 'a'.repeat(64),
      urls: { mirror: 'https://example.com/a', github: 'https://example.com/b' },
      minProtocolVersion: 1,
      maxProtocolVersion: 1,
    },
    compatible: true,
    platformLabel: 'macOS',
    installState: 'installed',
    installProgress: null,
    installError: null,
    installedVersion: '1.4.0',
    previousVersion: null,
    latestVersion: '1.5.0',
    updateAvailable: true,
    updateNotes: null,
    checkingUpdate: false,
    updateDeferred: false,
    activeSessionCount: 0,
    activeSessionLabel: null,
    lastCheckedAt: null,
    installedPath: '/tmp/yuyu-remote-desktop',
    diskBytes: 2_000_000,
    enabled: true,
    runState: { state: 'running' },
    runDetail: null,
    permissions: {
      transport: 'stdio-json',
      tccPermissions: [],
      notarized: true,
      sha256Verified: true,
      signingIdentity: null,
      summary: 'Local helper',
    },
    where: [],
    settings: [],
    ...overrides,
  }
}

function makePlugin(overrides: Partial<InstalledYuyuPlugin> = {}): InstalledYuyuPlugin {
  return {
    id: 'p1234567890ab',
    source: { kind: 'kettu', id: 'listing-plugin' },
    development: false,
    enabled: true,
    installedAt: 1,
    updatedAt: 1,
    revision: '1.0.0',
    origin: '@kettu-labs/linear',
    contents: {
      name: 'linear',
      title: 'Linear',
      description: 'Linear plugin',
      version: '1.0.0',
      author: 'Kettu',
      homepage: null,
      repository: null,
      license: null,
      titles: {},
      descriptions: {},
      kettu: null,
      icon: null,
      skills: [],
      servers: [],
      commands: [],
      roles: [],
      workflows: [],
      themes: [],
      templates: [],
      script: null,
      permissions: [],
      events: [],
      settings: [],
      tools: [],
      views: [],
      mentions: [],
      links: [],
      hooks: false,
      warnings: [],
    },
    kept: { skills: [], servers: [], workflows: [] },
    previous: null,
    held: null,
    availableUpdate: null,
    updateError: null,
    ...overrides,
  }
}

function makeWorkflowEntry(overrides: Partial<WireWorkflowEntry> = {}): WireWorkflowEntry {
  const wf = makeWorkflow()
  return {
    id: 'review-pr',
    name: wf.name,
    source: 'user',
    approval: 'approved',
    hash: 'h1',
    workflow: wf,
    file: '/tmp/review-pr.yaml',
    addedAt: 1,
    approvedAt: 1,
    changedAt: null,
    problems: [],
    pins: {},
    enabled: true,
    origin: {
      kind: 'community',
      listingId: 'wf-listing-1',
      handle: 'kettu-labs',
      slug: 'review-pr',
      version: '1.2.0',
      official: true,
    },
    ...overrides,
  }
}

describe('communityUpdateVersion', () => {
  it('returns newer version, moves withdrawn installs to current, and ignores taken-down listings', () => {
    expect(
      communityUpdateVersion(
        { state: 'listed', current: '1.3.0', versions: ['1.2.0', '1.3.0'] },
        '1.2.0',
      ),
    ).toBe('1.3.0')
    expect(
      communityUpdateVersion({ state: 'listed', current: '1.2.0', versions: ['1.2.0'] }, '1.2.0'),
    ).toBeNull()
    expect(
      communityUpdateVersion({ state: 'listed', current: '1.1.0', versions: ['1.1.0'] }, '1.2.0'),
    ).toBe('1.1.0')
    expect(communityUpdateVersion({ state: 'taken-down' }, '1.2.0')).toBeNull()
  })
})

describe('deriveMarketplaceUpdateSummary & deriveSidebarMarketplaceSignal', () => {
  it('returns blank signal when everything is up to date', () => {
    const summary = deriveMarketplaceUpdateSummary({
      includeLocalNative: true,
      nativePlugins: [makeNativePlugin({ updateAvailable: false })],
      plugins: [makePlugin()],
      workflows: [makeWorkflowEntry()],
    })
    expect(summary.attentionCount).toBe(0)
    expect(summary.updateCount).toBe(0)
    expect(deriveSidebarMarketplaceSignal(summary)).toBeNull()
  })

  it('counts routine updates across kinds, holds workflow versions and skips deferred natives', () => {
    const summary = deriveMarketplaceUpdateSummary({
      includeLocalNative: true,
      includeLocalThemes: true,
      nativePlugins: [
        makeNativePlugin({
          id: 'sh.kettu.remote-desktop',
          updateAvailable: true,
          updateDeferred: true,
        }),
        makeNativePlugin({
          id: 'sh.kettu.dynamic-island',
          manifest: {
            ...makeNativePlugin().manifest,
            id: 'sh.kettu.dynamic-island',
            name: 'Dynamic Island',
          },
          updateAvailable: true,
          updateDeferred: false,
        }),
      ],
      plugins: [
        makePlugin({
          availableUpdate: { version: '1.1.0', revision: '1.1.0', foundAt: 10 },
        }),
      ],
      keptSkills: [
        {
          id: 'skill-pdf',
          name: 'pdf-slides',
          description: 'PDF skill',
          source: 'catalog',
          origin: 'official',
          version: '1.0.0',
          agents: 'all',
          on: true,
        },
      ],
      skillUpdates: {
        'skill-pdf': { id: 'skill-pdf', current: '1.0.0', latest: '1.1.0', hasUpdate: true },
      },
      servers: [
        {
          id: 'kettu:abcdef2345',
          name: 'linear',
          title: 'Linear MCP',
          source: 'kettu',
          version: '1.0.0',
          spec: {
            type: 'http',
            url: 'https://example.com',
            transport: 'streamable-http',
            headers: [],
          },
          agents: 'all',
          on: true,
        },
      ],
      workflows: [makeWorkflowEntry()],
      installedThemes: [
        {
          id: 'theme-1',
          name: 'Nord',
          marketplace: { listingId: 'theme-listing-1', version: '1.0.0' },
        },
      ],
      standings: {
        abcdef2345: { state: 'listed', current: '1.1.0', versions: ['1.0.0', '1.1.0'] },
        'wf-listing-1': { state: 'listed', current: '1.3.0', versions: ['1.2.0', '1.3.0'] },
        'theme-listing-1': { state: 'listed', current: '1.1.0', versions: ['1.0.0', '1.1.0'] },
      },
    })

    // A new workflow version is read before it runs, and the approved one works until then.
    expect(summary.attentionCount).toBe(0)
    expect(summary.deferredUpdateCount).toBe(1)
    expect(summary.updateCount).toBe(6)
    expect(summary.workflowsHeld).toBe(1)
    expect(summary.byKind).toEqual({
      plugins: { attention: 0, updates: 2 },
      skills: { attention: 0, updates: 1 },
      mcp: { attention: 0, updates: 1 },
      workflows: { attention: 0, updates: 1 },
      themes: { attention: 0, updates: 1 },
    })
    expect(deriveSidebarMarketplaceSignal(summary)).toEqual({ kind: 'updates', count: 6 })
  })

  it('prioritizes fox-orange attention count over routine updates when blocking items exist', () => {
    const summary = deriveMarketplaceUpdateSummary({
      includeLocalNative: true,
      nativePlugins: [
        makeNativePlugin({
          updateAvailable: true,
          runState: { state: 'failed', reason: 'crashed', detail: 'Exited' },
        }),
      ],
      plugins: [
        makePlugin({
          held: {
            version: '2.0.0',
            revision: '2.0.0',
            script: true,
            permissions: ['tools'],
            foundAt: 2,
          },
        }),
      ],
      workflows: [
        makeWorkflowEntry({ id: 'wf-high', approval: 'approved' }),
        makeWorkflowEntry({ id: 'wf-changed', approval: 'changed' }),
      ],
      standings: {
        'wf-listing-1': { state: 'listed', current: '2.0.0', versions: ['1.2.0', '2.0.0'] },
      },
    })

    expect(summary.attentionCount).toBe(3)
    expect(summary.updateCount).toBe(2)
    expect(summary.pluginsHeld).toBe(1)
    expect(summary.workflowsHeld).toBe(1)
    expect(summary.readyUpdateCount).toBe(3)
    expect(summary.byKind.plugins).toEqual({ attention: 2, updates: 1 })
    expect(summary.byKind.workflows).toEqual({ attention: 1, updates: 1 })
    expect(deriveSidebarMarketplaceSignal(summary)).toEqual({ kind: 'attention', count: 3 })
  })

  it('excludes disabled extensions, never-connected OAuth MCPs, orphaned tool changes, inactive themes, and skipped versions', () => {
    const summary = deriveMarketplaceUpdateSummary({
      includeLocalNative: true,
      includeLocalThemes: true,
      activeThemeIds: ['theme-active'],
      nativePlugins: [
        // Disabled native plugin with update + failed runState + recall while previously off
        makeNativePlugin({
          id: 'sh.kettu.remote-desktop',
          enabled: false,
          updateAvailable: true,
          runState: { state: 'failed', reason: 'crashed', detail: 'Exited' },
          recall: {
            id: 'r-off',
            reason: { en: 'Bad', 'zh-CN': '坏' },
            recalledAt: 1,
            stopped: true,
            wasEnabled: false,
          },
        }),
        // Enabled native plugin whose update version was explicitly skipped
        makeNativePlugin({
          id: 'sh.kettu.dynamic-island',
          manifest: {
            ...makeNativePlugin().manifest,
            id: 'sh.kettu.dynamic-island',
            name: 'Dynamic Island',
            version: '1.5.0',
          },
          enabled: true,
          latestVersion: '1.5.0',
          updateAvailable: true,
        }),
      ],
      plugins: [
        // Disabled Kettu plugin with held + availableUpdate + recall while previously off
        makePlugin({
          id: 'p000000000001',
          enabled: false,
          held: {
            version: '2.0.0',
            revision: '2.0.0',
            script: true,
            permissions: ['tools'],
            foundAt: 2,
          },
          availableUpdate: { version: '1.2.0', revision: '1.2.0', foundAt: 2 },
          recall: {
            id: 'r-off-plugin',
            reason: { en: 'Bad', 'zh-CN': '坏' },
            recalledAt: 1,
            stopped: true,
            wasEnabled: false,
          },
        }),
      ],
      keptSkills: [
        {
          id: 'skill-off',
          name: 'disabled-skill',
          description: 'Disabled',
          source: 'catalog',
          origin: 'official',
          version: '1.0.0',
          agents: 'all',
          on: false,
        },
        {
          id: 'skill-skipped',
          name: 'skipped-skill',
          description: 'Skipped',
          source: 'catalog',
          origin: 'official',
          version: '1.0.0',
          agents: 'all',
          on: true,
        },
      ],
      skillUpdates: {
        'skill-off': { id: 'skill-off', current: '1.0.0', latest: 'sha-new', hasUpdate: true },
        'skill-skipped': {
          id: 'skill-skipped',
          current: '1.0.0',
          latest: 'sha-skip',
          hasUpdate: true,
        },
      },
      servers: [
        // Disabled community MCP with update + error + toolChanges
        {
          id: 'kettu:mcp-off',
          name: 'mcp-off',
          title: 'Disabled MCP',
          source: 'kettu',
          version: '1.0.0',
          spec: {
            type: 'http',
            url: 'https://off.example.com',
            transport: 'streamable-http',
            headers: [],
          },
          agents: 'all',
          on: false,
        },
        // Enabled OAuth MCP that was never signed in (disconnected) + skipped community update
        {
          id: 'kettu:mcp-never',
          name: 'mcp-never',
          title: 'Never Connected MCP',
          source: 'kettu',
          version: '1.0.0',
          spec: {
            type: 'http',
            url: 'https://never.example.com',
            transport: 'streamable-http',
            headers: [],
            oauth: { flow: 'browser' },
          },
          agents: 'all',
          on: true,
        },
        // Enabled OAuth MCP that is connected despite a stale needs-sign-in check
        {
          id: 'mcp-connected',
          name: 'mcp-connected',
          title: 'Connected MCP',
          source: 'registry',
          version: '1.0.0',
          spec: {
            type: 'http',
            url: 'https://ok.example.com',
            transport: 'streamable-http',
            headers: [],
            oauth: { flow: 'browser' },
          },
          agents: 'all',
          on: true,
        },
      ],
      mcpChecks: {
        'kettu:mcp-off': { state: 'error', reason: 'cannot-connect', detail: 'down' },
        'kettu:mcp-never': { state: 'needs-sign-in' },
        'mcp-connected': { state: 'needs-sign-in' },
      },
      connections: {
        'kettu:mcp-never': { state: 'disconnected' },
        'mcp-connected': { state: 'connected', account: 'alice' },
      },
      toolChanges: {
        'kettu:mcp-off': {
          serverId: 'kettu:mcp-off',
          guard: 'hold',
          added: [],
          removed: [],
          changed: [],
          since: 1,
        },
        'mcp-deleted-orphan': {
          serverId: 'mcp-deleted-orphan',
          guard: 'hold',
          added: [],
          removed: [],
          changed: [],
          since: 1,
        },
      },
      workflows: [
        makeWorkflowEntry({ id: 'wf-off', enabled: false, approval: 'pending' }),
        makeWorkflowEntry({ id: 'wf-skipped', enabled: true, approval: 'approved' }),
      ],
      installedThemes: [
        {
          id: 'theme-inactive',
          name: 'Inactive Theme',
          marketplace: { listingId: 'theme-listing-1', version: '1.0.0' },
        },
        {
          id: 'theme-active',
          name: 'Active Skipped Theme',
          marketplace: { listingId: 'theme-listing-2', version: '1.0.0' },
        },
      ],
      standings: {
        'mcp-off': { state: 'listed', current: '2.0.0', versions: ['1.0.0', '2.0.0'] },
        'mcp-never': { state: 'listed', current: '1.1.0', versions: ['1.0.0', '1.1.0'] },
        'wf-listing-1': { state: 'listed', current: '1.3.0', versions: ['1.2.0', '1.3.0'] },
        'theme-listing-1': { state: 'listed', current: '1.1.0', versions: ['1.0.0', '1.1.0'] },
        'theme-listing-2': { state: 'listed', current: '1.2.0', versions: ['1.0.0', '1.2.0'] },
      },
      skippedUpdates: {
        'native:sh.kettu.dynamic-island': '1.5.0',
        'skill:skill-skipped': 'sha-skip',
        'mcp:kettu:mcp-never': '1.1.0',
        'wf:wf-skipped': '1.3.0',
        'theme:theme-active': '1.2.0',
      },
    })

    expect(summary.attentionCount).toBe(0)
    expect(summary.updateCount).toBe(0)
    expect(summary.mcpSignIn).toBe(0)
    expect(summary.mcpToolChanges).toBe(0)
    expect(summary.themesUpdates).toBe(0)
    expect(deriveSidebarMarketplaceSignal(summary)).toBeNull()
  })

  it('still surfaces active recalls (wasEnabled true/omitted), expired OAuth MCPs, and newer versions past a skipped one', () => {
    const summary = deriveMarketplaceUpdateSummary({
      includeLocalNative: true,
      includeLocalThemes: true,
      activeThemeIds: ['theme-active'],
      plugins: [
        makePlugin({
          id: 'p000000000002',
          enabled: false,
          recall: {
            id: 'r-on',
            reason: { en: 'Malicious', 'zh-CN': '恶意' },
            recalledAt: 1,
            stopped: true,
            wasEnabled: true,
          },
        }),
      ],
      servers: [
        {
          id: 'mcp-expired',
          name: 'mcp-expired',
          title: 'Expired MCP',
          source: 'registry',
          version: '1.0.0',
          spec: {
            type: 'http',
            url: 'https://exp.example.com',
            transport: 'streamable-http',
            headers: [],
            oauth: { flow: 'browser' },
          },
          agents: 'all',
          on: true,
        },
      ],
      connections: {
        'mcp-expired': { state: 'needs-reconnect', reason: 'expired' },
      },
      installedThemes: [
        {
          id: 'theme-active',
          name: 'Active Theme',
          marketplace: { listingId: 'theme-listing-2', version: '1.0.0' },
        },
      ],
      standings: {
        'theme-listing-2': {
          state: 'listed',
          current: '1.3.0',
          versions: ['1.0.0', '1.2.0', '1.3.0'],
        },
      },
      skippedUpdates: {
        'theme:theme-active': '1.2.0',
      },
    })

    expect(summary.pluginsError).toBe(1)
    expect(summary.mcpSignIn).toBe(1)
    expect(summary.attentionCount).toBe(2)
    expect(summary.themesUpdates).toBe(1)
    expect(summary.updateCount).toBe(1)
    expect(deriveSidebarMarketplaceSignal(summary)).toEqual({ kind: 'attention', count: 2 })
  })
})

describe('marketplace summary items', () => {
  const sha = (head: string): string => head.padEnd(40, '0')
  const skill = (
    overrides: Partial<MarketSkill> & Pick<MarketSkill, 'id' | 'name'>,
  ): MarketSkill => ({
    description: '',
    source: 'catalog',
    origin: 'https://github.com/acme/skills',
    version: null,
    agents: 'all',
    on: true,
    ...overrides,
  })

  it('names each counted update by item, with the versions or commits its source keeps', () => {
    const summary = deriveMarketplaceUpdateSummary({
      includeLocalNative: true,
      keptSkills: [
        skill({ id: 'acme/skills:pdf', name: 'pdf', version: sha('1a2b3c4') }),
        skill({
          id: 'github:acme/tools/pdf',
          name: 'pdf',
          source: 'github',
          version: sha('9f8e7d6'),
        }),
        skill({ id: 'kettu:skillabcde', name: 'release-notes', source: 'kettu', version: '1.0.0' }),
      ],
      skillUpdates: {
        'acme/skills:pdf': {
          id: 'acme/skills:pdf',
          current: sha('1a2b3c4'),
          latest: sha('5d6e7f8'),
          hasUpdate: true,
        },
        'github:acme/tools/pdf': {
          id: 'github:acme/tools/pdf',
          current: sha('9f8e7d6'),
          latest: sha('c5b4a39'),
          hasUpdate: true,
        },
        'kettu:skillabcde': {
          id: 'kettu:skillabcde',
          current: '1.0.0',
          latest: '1.2.0',
          hasUpdate: true,
        },
      },
      plugins: [
        makePlugin({
          source: { kind: 'github', url: 'https://github.com/acme/linear' },
          revision: sha('0aa11bb'),
          availableUpdate: { version: '1.0.0', revision: sha('2cc33dd'), foundAt: 10 },
        }),
      ],
      nativePlugins: [
        makeNativePlugin({ installedVersion: null, latestVersion: '1.6.0' }),
        makeNativePlugin({
          id: 'sh.kettu.dynamic-island',
          manifest: { ...makeNativePlugin().manifest, name: 'Dynamic Island' },
          latestVersion: null,
        }),
      ],
    })

    expect(summary.updateCount).toBe(6)
    expect(summary.updates).toEqual([
      { key: 'skill:acme/skills:pdf', name: 'PDF', versions: '1a2b3c4 → 5d6e7f8' },
      { key: 'skill:github:acme/tools/pdf', name: 'PDF', versions: '9f8e7d6 → c5b4a39' },
      { key: 'skill:kettu:skillabcde', name: 'Release notes', versions: 'v1.0.0 → v1.2.0' },
      { key: 'plugin:p1234567890ab', name: 'Linear', versions: '0aa11bb → 2cc33dd' },
      { key: 'native:sh.kettu.remote-desktop', name: 'Remote Desktop', versions: 'v1.6.0' },
      { key: 'native:sh.kettu.dynamic-island', name: 'Dynamic Island', versions: null },
    ])
    expect(marketplaceSummaryItems(summary)).toEqual(summary.updates)
  })

  it('lists updates before items to review, and each item once', () => {
    const summary = deriveMarketplaceUpdateSummary({
      includeLocalNative: true,
      nativePlugins: [
        makeNativePlugin({ runState: { state: 'failed', reason: 'crashed', detail: 'Exited' } }),
      ],
      plugins: [
        makePlugin({ availableUpdate: { version: '1.1.0', revision: '1.1.0', foundAt: 10 } }),
      ],
      workflows: [
        makeWorkflowEntry({ id: 'wf-a', approval: 'pending' }),
        makeWorkflowEntry({ id: 'wf-b', approval: 'pending' }),
        makeWorkflowEntry({ id: 'wf-c', approval: 'changed' }),
      ],
    })

    expect(summary.attentionCount).toBe(4)
    expect(summary.updateCount).toBe(2)
    expect(marketplaceSummaryItems(summary)).toEqual([
      { key: 'plugin:p1234567890ab', name: 'Linear', versions: 'v1.0.0 → v1.1.0' },
      {
        key: 'native:sh.kettu.remote-desktop',
        name: 'Remote Desktop',
        versions: 'v1.4.0 → v1.5.0',
      },
      { key: 'wf:wf-a', name: 'Review PR', versions: null },
      { key: 'wf:wf-b', name: 'Review PR', versions: null },
      { key: 'wf:wf-c', name: 'Review PR', versions: null },
    ])
  })

  it('shows the first three of four updates, all four after Show all and three after Show fewer', () => {
    const summary = {
      updates: [
        { key: 'mcp:linear', name: 'Linear MCP', versions: 'v1.0.0 → v1.1.0' },
        { key: 'skill:acme/skills:pdf', name: 'PDF', versions: '1a2b3c4 → 5d6e7f8' },
        { key: 'skill:acme/skills:design', name: 'Frontend design', versions: '9f8e7d6 → c5b4a39' },
        { key: 'plugin:p1234567890ab', name: 'Linear', versions: 'v1.0.0 → v1.1.0' },
      ],
      attention: [],
    }
    const firstThree = [
      'Linear MCP v1.0.0 → v1.1.0',
      'PDF 1a2b3c4 → 5d6e7f8',
      'Frontend design 9f8e7d6 → c5b4a39',
    ]

    // As the row first shows, then after Show all, then after Show fewer.
    expect(marketplaceSummaryNames(summary, false)).toEqual({
      shown: firstThree,
      hidden: 1,
      foldable: true,
    })
    expect(marketplaceSummaryNames(summary, true)).toEqual({
      shown: [...firstThree, 'Linear v1.0.0 → v1.1.0'],
      hidden: 0,
      foldable: true,
    })
    expect(marketplaceSummaryNames(summary, false)).toEqual({
      shown: firstThree,
      hidden: 1,
      foldable: true,
    })

    // Three updates all fit, so the row has nothing to show or fold.
    expect(
      marketplaceSummaryNames({ ...summary, updates: summary.updates.slice(0, 3) }, false),
    ).toEqual({ shown: firstThree, hidden: 0, foldable: false })
  })
})

describe('batch update outcome aggregation', () => {
  it('maps Marketplace theme install results to batch update outcomes', () => {
    expect(mapThemeMarketplaceUpdateOutcome('installed')).toBe('updated')
    expect(mapThemeMarketplaceUpdateOutcome('conflict')).toBe('needs-review')
    expect(mapThemeMarketplaceUpdateOutcome('failed')).toBe('failed')
  })

  it('never emits a success summary toast when all updates fail or are skipped', async () => {
    const errors: string[] = []
    const result = await executeBatchUpdates(
      [
        { name: 'Skill A', run: async () => 'failed' },
        { name: 'Skill B', run: async () => 'skipped' },
        {
          name: 'Theme C',
          run: async () => mapThemeMarketplaceUpdateOutcome('failed'),
        },
        {
          name: 'Plugin D',
          run: async () => {
            throw new Error('network down')
          },
        },
      ],
      (item, err) => errors.push(`${item.name}: ${(err as Error).message}`),
    )

    expect(errors).toEqual(['Plugin D: network down'])
    expect(result.counts).toEqual({
      updated: 0,
      deferred: 0,
      needsReview: 0,
      failed: 3,
      skipped: 1,
    })
    expect(result.toast).toBeNull()
  })

  it('emits a warning review toast instead of success when only theme conflicts occur', async () => {
    const result = await executeBatchUpdates([
      {
        name: 'Nord Theme',
        run: async () => mapThemeMarketplaceUpdateOutcome('conflict'),
      },
      {
        name: 'Failed Skill',
        run: async () => 'failed',
      },
    ])

    expect(result.counts).toEqual({
      updated: 0,
      deferred: 0,
      needsReview: 1,
      failed: 1,
      skipped: 0,
    })
    expect(result.toast).toEqual({ kind: 'reviewOnly', count: 1, tone: 'warning' })
  })

  it('counts only truly updated items in mixed batches covering success, failure, skipped, and conflict', async () => {
    const result = await executeBatchUpdates([
      { name: 'Skill OK', run: async () => 'updated' },
      { name: 'Theme OK', run: async () => mapThemeMarketplaceUpdateOutcome('installed') },
      { name: 'Skill Busy', run: async () => 'skipped' },
      { name: 'MCP Failed', run: async () => 'failed' },
      { name: 'Theme Conflict', run: async () => mapThemeMarketplaceUpdateOutcome('conflict') },
    ])

    expect(result.counts).toEqual({
      updated: 2,
      deferred: 0,
      needsReview: 1,
      failed: 1,
      skipped: 1,
    })
    expect(result.toast).toEqual({
      kind: 'updatedAndReview',
      updated: 2,
      review: 1,
      tone: 'success',
    })
  })

  it('selects updatedAll, deferredOnly, and updatedAndDeferred accurately', () => {
    expect(
      selectBatchUpdateSummaryToast(summarizeBatchUpdateOutcomes(['updated', 'updated'])),
    ).toEqual({ kind: 'updatedAll', count: 2, tone: 'success' })
    expect(selectBatchUpdateSummaryToast(summarizeBatchUpdateOutcomes(['deferred']))).toEqual({
      kind: 'deferredOnly',
      count: 1,
      tone: 'success',
    })
    expect(
      selectBatchUpdateSummaryToast(summarizeBatchUpdateOutcomes(['updated', 'deferred'])),
    ).toEqual({ kind: 'updatedAndDeferred', updated: 1, deferred: 1, tone: 'success' })
    expect(selectBatchUpdateSummaryToast(summarizeBatchUpdateOutcomes(['skipped']))).toBeNull()
  })
})
