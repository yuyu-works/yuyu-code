import { describe, expect, it } from 'vitest'
import {
  allowsPagePublishing,
  evaluateEffectivePolicy,
  OFFICIAL_INSTANCE_ID,
  type InstanceAccountSession,
  type ManagedDevicePolicy,
  type SavedInstanceRecord,
} from './index'

const INSTANCE_ID = '00000000-0000-4000-8000-000000000010'

function makePrivateInstance(overrides: Partial<SavedInstanceRecord> = {}): SavedInstanceRecord {
  return {
    id: INSTANCE_ID,
    storageKey: 'a'.repeat(32),
    origin: 'https://yuyu.company.example',
    name: 'Company Internal',
    mode: 'self-hosted',
    egress: 'internal',
    recovery: 'members-only',
    minimumClientVersion: '0.2.0',
    identityProviders: [
      { type: 'oidc', issuer: 'https://sso.company.example', start: '/api/auth/oidc/start' },
    ],
    endpoints: {
      account: 'https://yuyu.company.example',
      token: '/api/oauth/token',
      revoke: '/api/oauth/revoke',
      me: '/api/v1/me',
    },
    modules: ['account'],
    certificate: null,
    policy: null,
    lastPolicyVersion: 0,
    managedLocked: false,
    addedAt: 1000,
    lastVerifiedAt: 1000,
    ...overrides,
  }
}

describe('evaluateEffectivePolicy', () => {
  it('requires a current server relay list and only lets the device narrow it', () => {
    const first = 'https://one.corp.example'
    const second = 'https://two.corp.example'
    const device: ManagedDevicePolicy = {
      schemaVersion: 1,
      policyVersion: 1,
      allowedRelayOrigins: [second, 'https://three.corp.example'],
    }
    const evaluate = (
      policy: SavedInstanceRecord['policy'],
      managedPolicy: ManagedDevicePolicy | null = device,
    ) =>
      evaluateEffectivePolicy({
        activeInstance: makePrivateInstance({ policy, lastPolicyVersion: 2 }),
        managedPolicy,
        clientVersion: '0.2.5',
        now: 1000,
      }).allowedRelayOrigins
    const list = { policyVersion: 2, allowedRelayOrigins: [first, second] }
    expect(evaluate(list, null)).toEqual([first, second])
    expect(evaluate(list)).toEqual([second])
    expect(evaluate(null)).toEqual([])
    expect(evaluate({ policyVersion: 2 })).toEqual([])
    expect(evaluate({ ...list, policyVersion: 1 })).toEqual([])
    expect(evaluate({ ...list, allowedRelayOrigins: [] })).toEqual([])
    expect(evaluate(list, { ...device, allowedRelayOrigins: [] })).toEqual([])
    const expiresAt = new Date(1000).toISOString()
    expect(evaluate({ ...list, expiresAt })).toEqual([])
    expect(evaluate(list, { ...device, expiresAt })).toEqual([])
  })

  it('applies a sharing-only restriction to the signed-in company space alone', () => {
    const effectivePolicy = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({
        egress: 'hosted',
        mode: 'hosted',
        policy: { policyVersion: 1, allowPublicSharing: false },
        lastPolicyVersion: 1,
      }),
      managedPolicy: null,
      clientVersion: '0.2.5',
    })
    expect(effectivePolicy.allowPublicEgress).toBe(true)
    expect(effectivePolicy.allowPublicSharing).toBe(false)
    const session: InstanceAccountSession = {
      instanceId: INSTANCE_ID,
      account: { id: 'user', instanceAdmin: false, name: null, email: null, avatar: null },
      state: 'signed-in',
      expiresAt: null,
      failure: null,
    }
    const space = {
      activeInstanceId: INSTANCE_ID,
      accounts: { [INSTANCE_ID]: session },
      effectivePolicy,
    }
    expect(allowsPagePublishing(null)).toBe(true)
    expect(allowsPagePublishing({ ...space, activeInstanceId: OFFICIAL_INSTANCE_ID })).toBe(true)
    expect(allowsPagePublishing(space)).toBe(false)
    session.state = 'expired'
    session.sessionEndsAt = 1234
    expect(allowsPagePublishing(space)).toBe(false)
    session.sessionEndsAt = null
    expect(allowsPagePublishing(space)).toBe(true)
    session.state = 'signed-out'
    expect(allowsPagePublishing(space)).toBe(true)
  })

  it('keeps personal and hosted defaults open when unmanaged and on official instance', () => {
    const res = evaluateEffectivePolicy({
      activeInstance: null,
      managedPolicy: null,
      clientVersion: '0.2.5',
      now: Date.parse('2026-12-22T00:00:00Z'),
    })
    expect(res.allowPersonalSpace).toBe(true)
    expect(res.allowPublicEgress).toBe(true)
    expect(res.allowPublicUpdates).toBe(true)
    expect(res.allowOfficialMarketplace).toBe(true)
    expect(res).not.toHaveProperty('allowedRelayOrigins')
    expect(res.blockedReason).toBeNull()
  })

  it('disables all public and official fallbacks for private internal instances', () => {
    const res = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({
        policy: {
          policyVersion: 1,
          // Even if a server policy tries to set allowPublicUpdates=true, internal egress stays closed.
          allowPublicUpdates: true,
          allowOfficialMarketplace: true,
          allowPublicEgress: true,
        },
      }),
      managedPolicy: null,
      clientVersion: '0.2.5',
      now: Date.parse('2026-12-22T00:00:00Z'),
    })
    expect(res.allowPublicEgress).toBe(false)
    expect(res.allowPublicUpdates).toBe(false)
    expect(res.allowOfficialMarketplace).toBe(false)
    expect(res.allowOfficialRelay).toBe(false)
    expect(res.allowCloudSync).toBe(false)
    expect(res.allowPublicSharing).toBe(false)
    expect(res.allowExternalAvatars).toBe(false)
    expect(res.allowSiteIcons).toBe(false)
    expect(res.allowNativePluginDownloads).toBe(false)
  })

  it('enforces disallowPersonalSpace from either managed local policy or server policy', () => {
    const byServer = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({
        policy: { policyVersion: 2, disallowPersonalSpace: true },
      }),
      managedPolicy: null,
      clientVersion: '0.2.5',
    })
    expect(byServer.allowPersonalSpace).toBe(false)

    const managed: ManagedDevicePolicy = {
      schemaVersion: 1,
      policyVersion: 1,
      disallowPersonalSpace: true,
      minimumClientVersion: '0.2.5',
      allowedGitHosts: ['git.company.example', 'gitlab.company.example'],
    }
    // Server policy attempts to relax disallowPersonalSpace and lower version: must fail to relax.
    const narrowed = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({
        minimumClientVersion: '0.1.0',
        policy: {
          policyVersion: 3,
          disallowPersonalSpace: false,
          minimumClientVersion: '0.2.0',
          allowedGitHosts: ['git.company.example', 'github.com'],
        },
      }),
      managedPolicy: managed,
      clientVersion: '0.2.5',
    })
    expect(narrowed.allowPersonalSpace).toBe(false)
    expect(narrowed.minimumClientVersion).toBe('0.2.5')
    expect(narrowed.allowedGitHosts).toEqual(['git.company.example'])
  })

  it('fails closed on expired policy, version rollback, unknown capability, old client, and unreadable managed file', () => {
    const now = Date.parse('2026-12-22T00:00:00Z')

    const expired = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({
        policy: { policyVersion: 2, expiresAt: '2026-12-21T23:59:59Z' },
      }),
      managedPolicy: null,
      clientVersion: '0.2.5',
      now,
    })
    expect(expired.blockedReason).toBe('policy-expired')

    const rollback = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({
        lastPolicyVersion: 5,
        policy: { policyVersion: 4 },
      }),
      managedPolicy: null,
      clientVersion: '0.2.5',
      now,
    })
    expect(rollback.blockedReason).toBe('policy-version-rollback')

    const unsupportedCap = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({
        policy: { policyVersion: 2, requiredCapabilities: ['hardware-tpm-attestation-v9'] },
      }),
      managedPolicy: null,
      clientVersion: '0.2.5',
      now,
    })
    expect(unsupportedCap.blockedReason).toBe('policy-unsupported-capability')
    expect(unsupportedCap.unsupportedCapabilities).toEqual(['hardware-tpm-attestation-v9'])

    const oldClient = evaluateEffectivePolicy({
      activeInstance: makePrivateInstance({ minimumClientVersion: '1.10.0' }),
      managedPolicy: null,
      clientVersion: '0.2.5',
      now,
    })
    expect(oldClient.blockedReason).toBe('client-version-too-old')
    expect(oldClient.requiredMinimumVersion).toBe('1.10.0')

    const unreadableManaged = evaluateEffectivePolicy({
      activeInstance: null,
      managedPolicy: null,
      managedPolicyUnreadable: true,
      clientVersion: '0.2.5',
      now,
    })
    expect(unreadableManaged.blockedReason).toBe('managed-policy-unreadable')
    expect(unreadableManaged.allowPersonalSpace).toBe(false)
    expect(unreadableManaged.allowPublicEgress).toBe(false)
    expect(unreadableManaged.allowedModelEndpoints).toEqual([])
    expect(unreadableManaged.allowedGitHosts).toEqual([])

    const unreadableRegistry = evaluateEffectivePolicy({
      activeInstance: null,
      managedPolicy: null,
      registryUnreadable: true,
      clientVersion: '0.2.5',
      now,
    })
    expect(unreadableRegistry.blockedReason).toBe('registry-unreadable')
    expect(unreadableRegistry.managedLocked).toBe(false)
    expect(unreadableRegistry.allowPersonalSpace).toBe(false)
    expect(unreadableRegistry.allowPublicEgress).toBe(false)
    expect(unreadableRegistry.allowPublicUpdates).toBe(false)
    expect(unreadableRegistry.allowOfficialMarketplace).toBe(false)
    expect(unreadableRegistry.allowOfficialRelay).toBe(false)
    expect(unreadableRegistry.allowCloudSync).toBe(false)
    expect(unreadableRegistry.allowPublicSharing).toBe(false)
    expect(unreadableRegistry.allowExternalAvatars).toBe(false)
    expect(unreadableRegistry.allowSiteIcons).toBe(false)
    expect(unreadableRegistry.allowNativePluginDownloads).toBe(false)
    expect(unreadableRegistry.allowedModelEndpoints).toEqual([])
    expect(unreadableRegistry.allowedGitHosts).toEqual([])

    const bothUnreadable = evaluateEffectivePolicy({
      activeInstance: null,
      managedPolicy: null,
      managedPolicyUnreadable: true,
      registryUnreadable: true,
      clientVersion: '0.2.5',
      now,
    })
    expect(bothUnreadable.blockedReason).toBe('managed-policy-unreadable')
  })
})
