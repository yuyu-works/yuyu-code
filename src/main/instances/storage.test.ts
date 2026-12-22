import { mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultManagedPolicyPath,
  instanceDataDir,
  instanceStorageKey,
  instancesRootDir,
  MANAGED_POLICY_ENV,
  readInstanceRegistry,
  registryFilePath,
  writeInstanceAccountMeta,
  writeInstanceRegistry,
} from './storage'

describe('instance storage security invariants', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'yuyu-instance-storage-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('S2: ignores YUYU_MANAGED_POLICY_FILE override in packaged builds', () => {
    const env = { [MANAGED_POLICY_ENV]: '/tmp/attacker-nonexistent.json' }
    // Packaged production builds must never allow local env overrides to disable managed policy.
    expect(defaultManagedPolicyPath('darwin', env, true)).toBe(
      '/Library/Application Support/Yuyu Code/managed-policy.json',
    )
    expect(defaultManagedPolicyPath('linux', env, true)).toBe('/etc/yuyu-code/managed-policy.json')
    // Unpackaged development runs may still use the env override.
    expect(defaultManagedPolicyPath('linux', env, false)).toBe('/tmp/attacker-nonexistent.json')
  })

  it('S5: creates instances/ and instances/<key>/ directories with 0o700 permissions on POSIX', async () => {
    if (process.platform === 'win32') return
    const origin = 'https://yuyu.corp.example'
    const id = '11111111-1111-4111-8111-111111111111'
    const key = instanceStorageKey(origin, id)

    await writeInstanceRegistry(tmpDir, {
      version: 1,
      activeInstanceId: 'official',
      instances: [],
    })
    await writeInstanceAccountMeta(tmpDir, key, {
      version: 1,
      instanceId: id,
      origin,
      accountId: 'acct-1',
      instanceAdmin: false,
      name: 'Ada',
      email: 'ada@corp.example',
      signedInAt: Date.now(),
    })

    expect(statSync(instancesRootDir(tmpDir)).mode & 0o777).toBe(0o700)
    expect(statSync(instanceDataDir(tmpDir, key)).mode & 0o777).toBe(0o700)
  })

  it('S6: re-validates origin, endpoints, and identityProviders when reading registry.json', async () => {
    const validOrigin = 'https://yuyu.corp.example'
    const baseRecord = (id: string, origin: string) => ({
      id,
      storageKey: instanceStorageKey(origin, id),
      origin,
      name: 'Corp',
      mode: 'self-hosted',
      egress: 'internal',
      recovery: 'members-only',
      minimumClientVersion: '0.2.0',
      identityProviders: [
        { type: 'oidc', issuer: 'https://sso.corp.example', start: '/api/auth/oidc/start' },
      ],
      endpoints: {
        account: origin,
        token: '/api/oauth/token',
        revoke: '/api/oauth/revoke',
        me: '/api/v1/me',
      },
      modules: ['account'],
      certificate: null,
      policy: null,
      lastPolicyVersion: 0,
      managedLocked: false,
      addedAt: 1,
      lastVerifiedAt: 1,
    })

    // 1. Tampered oidc.start pointing to an external phishing site.
    const evilStart = baseRecord('11111111-1111-4111-8111-111111111111', validOrigin)
    evilStart.identityProviders = [
      { type: 'oidc', issuer: 'https://sso.corp.example', start: 'https://evil.example/phish' },
    ]
    // 2. Tampered endpoints.account pointing to a different origin.
    const evilEndpoints = baseRecord('22222222-2222-4222-8222-222222222222', validOrigin)
    evilEndpoints.endpoints.account = 'https://evil.example'
    // 3. Plain HTTP origin (non-HTTPS).
    const httpOrigin = baseRecord('33333333-3333-4333-8333-333333333333', 'http://corp.example')
    // 4. Legitimate record that should survive validation.
    const clean = baseRecord('44444444-4444-4444-8444-444444444444', validOrigin)

    mkdirSync(instancesRootDir(tmpDir), { recursive: true })
    writeFileSync(
      registryFilePath(tmpDir),
      JSON.stringify({
        version: 1,
        activeInstanceId: clean.id,
        instances: [evilStart, evilEndpoints, httpOrigin, clean],
      }),
    )

    const warn = vi.fn()
    const registry = await readInstanceRegistry(tmpDir, warn)
    expect(registry.instances.map((i) => i.id)).toEqual([clean.id])
    expect(warn).toHaveBeenCalled()
  })
})
