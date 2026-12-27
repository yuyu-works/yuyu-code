import { describe, expect, it, vi } from 'vitest'
import type { ConfigSyncState } from '@shared/config-sync'
import { HELP, parseCommand } from './args'
import { formatSyncBytes, syncInitReport, syncStatusReport } from './sync-cli'

vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  CLOUD_SYNC: true,
}))

function makeState(overrides: Partial<ConfigSyncState> = {}): ConfigSyncState {
  return {
    plan: 'free',
    cloudOff: false,
    enabled: true,
    keyInitialized: true,
    keyFingerprint: 'a1b2c3d4e5f6',
    status: 'idle',
    lastSyncAt: Date.UTC(2026, 11, 9, 12, 0, 0),
    error: null,
    vaultGeneration: 2,
    objectCount: 12,
    syncedDomainCount: 12,
    usedBytes: 524_288,
    quotaBytes: 1024 * 1024 * 1024,
    backendId: 'own-relay',
    availableBackends: [
      { id: 'kettu-cloud', name: 'Kettu Cloud', kind: 'official', requiresPro: false },
      { id: 'own-relay', name: 'Self-hosted Relay', kind: 'own-relay', requiresPro: false },
    ],
    coreDomains: {
      settings: true,
      themes: true,
      skills: true,
      mcp: true,
      workflows: true,
      'commands-roles': true,
      plugins: true,
      memory: true,
      secrets: true,
      'hosts-network': true,
      'tasks-board': true,
      'client-prefs': true,
    },
    optionalDomains: {
      botPersonas: false,
      routines: false,
      sshBookmarks: true,
      modelProviders: true,
    },
    relayPushEnabled: true,
    autoTrustPairedKeyHandoff: true,
    requireExecutableGate: false,
    pendingApprovals: [],
    conflicts: [],
    snapshots: [],
    maxSnapshots: 10,
    onlinePeers: [{ hostId: 'peer-1', name: 'Mac Studio', platform: 'darwin' }],
    handoff: null,
    lastKeyVerifiedAt: null,
    managePlanUrl: 'https://www.kettu.sh/pricing',
    ...overrides,
  }
}

describe('kettu sync CLI parsing', () => {
  it('parses what sync confirm confirms', () => {
    expect(parseCommand(['sync', 'confirm'])).toEqual({ kind: 'sync-confirm', confirm: null })
    expect(parseCommand(['sync', 'confirm', 'account'])).toEqual({
      kind: 'sync-confirm',
      confirm: 'account',
    })
    expect(parseCommand(['sync', 'confirm', 'all']).kind).toBe('usage')
  })

  it('parses all sync subcommands cleanly', () => {
    expect(parseCommand(['sync'])).toEqual({ kind: 'sync-status' })
    expect(parseCommand(['sync', 'status'])).toEqual({ kind: 'sync-status' })
    expect(parseCommand(['sync', 'init'])).toEqual({ kind: 'sync-init' })
    expect(parseCommand(['sync', 'now'])).toEqual({ kind: 'sync-now', acceptReset: false })
    expect(parseCommand(['sync', 'now', '--accept-reset'])).toEqual({
      kind: 'sync-now',
      acceptReset: true,
    })
    expect(parseCommand(['sync', 'on'])).toEqual({ kind: 'sync-set-enabled', enabled: true })
    expect(parseCommand(['sync', 'off'])).toEqual({ kind: 'sync-set-enabled', enabled: false })
    expect(parseCommand(['sync', 'restore', 'ABCD-EFGH-1234'])).toEqual({
      kind: 'sync-restore',
      recoveryCode: 'ABCD-EFGH-1234',
    })
    expect(parseCommand(['sync', 'handoff'])).toEqual({
      kind: 'sync-handoff',
      targetHostId: null,
    })
    expect(parseCommand(['sync', 'handoff', 'peer-1'])).toEqual({
      kind: 'sync-handoff',
      targetHostId: 'peer-1',
    })
    expect(parseCommand(['sync', 'domain', 'secrets', 'off'])).toEqual({
      kind: 'sync-set-domain',
      domain: 'secrets',
      enabled: false,
    })
    expect(parseCommand(['sync', 'domain', 'memory', 'on'])).toEqual({
      kind: 'sync-set-domain',
      domain: 'memory',
      enabled: true,
    })
    expect(parseCommand(['sync', 'domain', 'modelProviders', 'on'])).toEqual({
      kind: 'sync-set-domain',
      domain: 'modelProviders',
      enabled: true,
    })
    expect(parseCommand(['sync', 'backend', 'own-relay'])).toEqual({
      kind: 'sync-set-backend',
      backendId: 'own-relay',
    })
    expect(parseCommand(['sync', 'auto-trust', 'off'])).toEqual({
      kind: 'sync-set-auto-trust',
      enabled: false,
    })
    expect(parseCommand(['sync', 'gate', 'on'])).toEqual({
      kind: 'sync-set-gate',
      enabled: true,
    })
    expect(parseCommand(['sync', 'reset'])).toEqual({ kind: 'sync-reset', yes: false })
    expect(parseCommand(['sync', 'reset', '--yes'])).toEqual({ kind: 'sync-reset', yes: true })
    expect(parseCommand(['sync', 'reset', '-y'])).toEqual({ kind: 'sync-reset', yes: true })
    expect(HELP).toContain('sync [status]')
    expect(HELP).toContain('sync handoff [<host-id>]')
  })

  it('rejects invalid sync arguments and unknown domains', () => {
    expect(parseCommand(['sync', 'bogus']).kind).toBe('usage')
    expect(parseCommand(['sync', 'restore']).kind).toBe('usage')
    expect(parseCommand(['sync', 'backend']).kind).toBe('usage')
    expect(parseCommand(['sync', 'domain', 'nope', 'on']).kind).toBe('usage')
    expect(parseCommand(['sync', 'domain', 'secrets', 'maybe']).kind).toBe('usage')
    expect(parseCommand(['sync', 'auto-trust', 'yes']).kind).toBe('usage')
    expect(parseCommand(['sync', 'gate']).kind).toBe('usage')
    expect(parseCommand(['sync', 'status', '-y']).kind).toBe('usage')
    expect(parseCommand(['sync', 'status', '--accept-reset']).kind).toBe('usage')
  })
})

describe('kettu sync CLI report formatting', () => {
  it('explains sync issues without printing the conflict notice storage ID', () => {
    const slot = 'conflict-notice-' + 'a'.repeat(64)
    const report = syncStatusReport(
      makeState({
        issues: [
          { domain: 'settings', itemId: slot, title: slot, reason: 'item_limit' },
          { domain: 'settings', itemId: 'other', title: 'Other', reason: 'invalid' },
          {
            domain: 'optional',
            itemId: 'model-provider:relay',
            title: 'Studio Relay',
            reason: 'legacy_provider_headers',
          },
          {
            domain: 'plugins',
            itemId: 'kettu:notes',
            title: 'Notes',
            reason: 'plugin_download_failed',
          },
          { domain: 'plugins', itemId: 'kettu:tags', title: 'Tags', reason: 'plugin_app_too_old' },
          {
            domain: 'plugins',
            itemId: 'kettu:files',
            title: 'Files',
            reason: 'plugin_review_failed',
          },
        ],
      }),
    )
    expect(report).toContain('Sync conflict notice: cloud item limit reached.')
    expect(report).not.toContain(slot)
    expect(report).toContain('settings Other: invalid')
    expect(report).toContain('Provider Studio Relay: custom request headers')
    expect(report).toContain('remove those headers')
    expect(report).toContain('Plugin Notes: download failed')
    expect(report).toContain('try again later')
    expect(report).not.toContain('plugin_download_failed')
    expect(report).toContain('Plugin Tags: requires a newer version')
    expect(report).toContain('Plugin Files: could not verify Marketplace approval')
  })

  it.each([
    ['Studio Mac', 'Studio Mac'],
    ['', 'Another computer'],
  ])('explains where to resolve a sync conflict reported by "%s"', (deviceName, label) => {
    const slot = 'conflict-notice-' + 'b'.repeat(64)
    const report = syncStatusReport(
      makeState({ peerConflictNotices: [{ id: 'notice', slot, deviceName }] }),
    )
    expect(report).toContain(
      `${label} has a sync conflict. Choose which copy to keep on that computer.`,
    )
    expect(report).not.toContain(slot)
  })

  it('formats byte sizes and complete sync reports', () => {
    expect(formatSyncBytes(0)).toBe('0 B')
    expect(formatSyncBytes(512)).toBe('512 B')
    expect(formatSyncBytes(2048)).toBe('2.0 KB')
    expect(formatSyncBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatSyncBytes(2 * 1024 * 1024 * 1024)).toBe('2.00 GB')

    const report = syncStatusReport(makeState())
    expect(report).toContain('Cloud sync: on (idle)')
    expect(report).toContain('Self-hosted Relay (own-relay)')
    expect(report).toContain('auto-trust-handoff=on')
    expect(report).toContain('executable-gate=off')
    expect(report).toContain('memory, secrets, hosts-network, tasks-board, client-prefs')
    expect(report).toContain('Mac Studio (peer-1)')

    const uninit = syncStatusReport(makeState({ keyInitialized: false, enabled: false }))
    expect(uninit).toContain('kettu sync init')
    expect(uninit).toContain('kettu sync handoff [host-id]')

    const initText = syncInitReport(makeState(), {
      recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
      segments: ['AAAA', 'BBBB', 'CCCC', 'DDDD'],
      fingerprint: 'a1b2c3d4e5f6',
      verifiedAt: Date.now(),
    })
    expect(initText).toContain('AAAA-BBBB-CCCC-DDDD')
    expect(initText).toContain('Fingerprint: a1b2c3d4e5f6')

    const disabledReport = syncStatusReport(
      makeState({
        backendId: 'kettu-cloud',
        availableBackends: [
          { id: 'kettu-cloud', name: 'Kettu Cloud', kind: 'official', requiresPro: false },
          {
            id: 'own-relay',
            name: 'Self-hosted Relay',
            kind: 'own-relay',
            requiresPro: false,
            disabled: true,
            unavailableReason: 'missing_access_key',
          },
        ],
      }),
    )
    expect(disabledReport).toContain('own-relay (unavailable: missing_access_key)')

    const mismatchReport = syncStatusReport(
      makeState({
        status: 'generation_mismatch',
        vaultGeneration: 1,
        error: 'Vault generation mismatch: local=1, remote=2',
      }),
    )
    expect(mismatchReport).toContain('Cloud sync: on (generation_mismatch)')
    expect(mismatchReport).toContain('kettu sync confirm generation')

    const missingPluginReport = syncStatusReport(
      makeState({
        enabled: false,
        status: 'error',
        backendId: 'plugin:p112233445566:webdav',
        availableBackends: [
          { id: 'kettu-cloud', name: 'Kettu Cloud', kind: 'official', requiresPro: false },
        ],
        error: 'Sync backend plugin "plugin:p112233445566:webdav" is not installed or enabled',
      }),
    )
    expect(missingPluginReport).toContain('Cloud sync: off (error)')
    expect(missingPluginReport).toContain('Backend:    plugin:p112233445566:webdav (unavailable)')
    expect(missingPluginReport).toContain('kettu sync backend <id>')
  })
})
