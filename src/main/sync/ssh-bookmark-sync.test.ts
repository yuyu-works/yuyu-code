// Two computers that sync SSH bookmarks through a cloud in memory, each with a vault of its own.

import { generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IdentityCipher } from '../remote-identity'
import { SettingsStore } from '../settings'
import { SshSecretsStore } from '../ssh-secrets'
import { SshVault, sshVaultFile } from '../ssh-vault'
import { InMemorySyncKeyStore } from './crypto'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { ConfigSyncManager } from './manager'
import { SyncBackupStore } from './merge'
import { sealWith } from './test-devices'
import { exportPortableWorkspace, type ExportedSyncItems } from './provider'
import { FakeVault, SettingsAdapter } from './testing/fakes'

const KEY_ONE = `SHA256:${'A'.repeat(43)}`
const KEY_TWO = `SHA256:${'B'.repeat(43)}`
const BOOKMARK = {
  alias: 'build-box',
  host: '192.0.2.10',
  port: 22,
  username: 'ops',
  groups: [],
  tier: 'standard' as const,
  note: '',
}
const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

/** The shared vault in memory names an item by its id alone; bookmarks are in two domains. */
class DomainVault extends FakeVault {
  override async list(params?: { since?: number }) {
    const listed = await super.list(params)
    return {
      ...listed,
      items: listed.items.map((item) => ({ ...item, itemId: item.itemId.split('\0')[1]! })),
    }
  }

  override get(domain: string, itemId: string) {
    return super.get(domain, `${domain}\0${itemId}`)
  }

  override put(params: Parameters<FakeVault['put']>[0]) {
    return super.put({ ...params, itemId: `${params.domain}\0${params.itemId}` })
  }

  override delete(params: Parameters<FakeVault['delete']>[0]) {
    return super.delete({ ...params, itemId: `${params.domain}\0${params.itemId}` })
  }
}

let root: string
let vault: DomainVault
let now: number

async function createDevice(
  name: string,
  cipher: IdentityCipher | null = null,
  syncPasswords = false,
) {
  const dir = path.join(root, name)
  await mkdir(dir, { recursive: true })
  const secrets = await SshSecretsStore.load({
    file: path.join(dir, 'ssh-secrets.json'),
    cipher,
    changed: () => {},
    log,
  })
  const changed = vi.fn()
  const ssh = await SshVault.load({
    file: sshVaultFile(dir),
    secrets,
    changed,
    log,
    sshConfig: { home: dir, file: path.join(dir, 'ssh-config') },
  })
  const adapter = new DesktopLocalSyncAdapter({
    userDataPath: dir,
    settings: await SettingsStore.load(dir),
    sshVault: ssh,
    sshSecrets: secrets,
    log,
  })
  const keyStore = new InMemorySyncKeyStore()
  const manager = new ConfigSyncManager({
    accountId: 'account',
    deviceId: `device-${name}`,
    dataDir: path.join(dir, 'sync'),
    keyStore,
    backend: vault,
    adapter,
    enabledDomains: syncPasswords ? ['hosts-network', 'secrets'] : ['optional', 'hosts-network'],
    optionalDomains: { sshBookmarks: true },
    now: () => now,
  })
  const server = () => ssh.snapshot().servers[0]
  return {
    dir,
    ssh,
    changed,
    secrets,
    adapter,
    keyStore,
    manager,
    server,
    trust: (fingerprint: string) =>
      ssh.trustHostKeys([{ serverId: server()!.id, algorithm: 'ssh-ed25519', fingerprint }]),
    sync: async (automatic = true) => {
      now += 1000
      const result = await manager.sync({ automatic })
      expect(result.status).toBe('ok')
      return result
    },
  }
}

type Device = Awaited<ReturnType<typeof createDevice>>

async function createPair(): Promise<[Device, Device]> {
  const a = await createDevice('a')
  const b = await createDevice('b')
  const { recoveryCode } = await a.manager.initializeNewKey()
  await b.manager.importRecoveryCode(recoveryCode)
  return [a, b]
}

/** Lets both sync in turn, as each does when it hears of the other's upload. */
async function settle(a: Device, b: Device, rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await a.sync()
    await b.sync()
  }
}

/** Expects that neither computer has anything left to say to the other. */
async function expectQuiet(a: Device, b: Device): Promise<void> {
  const uploads = vault.puts
  await settle(a, b, 3)
  expect(vault.puts).toBe(uploads)
  expect(await a.manager.pendingLocalChanges()).toBeNull()
  expect(await b.manager.pendingLocalChanges()).toBeNull()
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kettu-bookmark-sync-'))
  vault = new DomainVault()
  now = 1_790_000_000_000
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('an SSH bookmark on two computers', () => {
  it('takes the host key the other computer verified, and then both are quiet', async () => {
    const [a, b] = await createPair()
    await a.ssh.upsertServer(BOOKMARK)
    await settle(a, b, 1)
    expect(b.server()).toMatchObject({ host: BOOKMARK.host })
    expect(b.server()!.hostKey).toBeUndefined()

    await a.trust(KEY_ONE)
    const uploads = vault.puts
    await settle(a, b)

    expect(b.server()!.hostKey).toMatchObject({ algorithm: 'ssh-ed25519', fingerprint: KEY_ONE })
    // Once for each of the two domains a bookmark is in.
    expect(vault.puts - uploads).toBe(2)
    await expectQuiet(a, b)
    expect(await a.manager.listConflicts()).toEqual([])
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('sees no change in the same host key verified on both', async () => {
    const [a, b] = await createPair()
    await a.ssh.upsertServer(BOOKMARK)
    await settle(a, b, 1)
    await a.trust(KEY_ONE)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await b.trust(KEY_ONE)
    const verifiedAt = b.server()!.hostKey!.verifiedAt
    await settle(a, b)
    expect(b.server()!.hostKey!.verifiedAt).toBe(verifiedAt)
    expect(await b.manager.listConflicts()).toEqual([])
    await expectQuiet(a, b)
  })

  it('does not take the host key of another address', async () => {
    const [a, b] = await createPair()
    await a.ssh.upsertServer(BOOKMARK)
    await settle(a, b, 1)
    await a.ssh.upsertServer({ ...BOOKMARK, id: a.server()!.id, host: '192.0.2.99' })
    await a.trust(KEY_ONE)
    await settle(a, b)
    expect(b.server()).toMatchObject({ host: '192.0.2.99' })
    expect(b.server()!.hostKey).toBeUndefined()
    await expectQuiet(a, b)
  })

  describe('with another host key on each', () => {
    async function createDisagreeing(): Promise<[Device, Device]> {
      const [a, b] = await createPair()
      await a.ssh.upsertServer(BOOKMARK)
      await a.trust(KEY_ONE)
      await settle(a, b, 1)
      expect(b.server()!.hostKey!.fingerprint).toBe(KEY_ONE)
      await a.trust(KEY_TWO)
      await settle(a, b)
      return [a, b]
    }

    it('keeps both as they are and asks, once', async () => {
      const [a, b] = await createDisagreeing()
      expect(a.server()!.hostKey!.fingerprint).toBe(KEY_TWO)
      expect(b.server()!.hostKey!.fingerprint).toBe(KEY_ONE)
      const conflicts = await b.manager.listConflicts()
      expect(conflicts).toHaveLength(1)
      expect((await b.manager.getStatus()).unresolvedConflicts).toBe(1)
      expect(conflicts[0]).toMatchObject({
        localValue: { hostKey: { fingerprint: KEY_ONE } },
        remoteValue: { hostKey: { fingerprint: KEY_TWO } },
      })
      await expectQuiet(a, b)
    })

    it('takes the other one when the user says so', async () => {
      const [a, b] = await createDisagreeing()
      const [conflict] = await b.manager.listConflicts()
      await b.manager.resolveConflict(conflict!.id, 'remote')
      expect(b.server()!.hostKey).toMatchObject({ fingerprint: KEY_TWO })
      expect(await b.manager.listConflicts()).toEqual([])
      await settle(a, b)
      await expectQuiet(a, b)
    })

    it('asks the other computer when the user keeps this one', async () => {
      const [a, b] = await createDisagreeing()
      const [conflict] = await b.manager.listConflicts()
      await b.manager.resolveConflict(conflict!.id, 'local')
      await settle(a, b)
      expect(b.server()!.hostKey!.fingerprint).toBe(KEY_ONE)
      expect(a.server()!.hostKey!.fingerprint).toBe(KEY_TWO)
      expect(await b.manager.listConflicts()).toEqual([])
      expect(await a.manager.listConflicts()).toHaveLength(1)
      await expectQuiet(a, b)
    })

    it('stops asking once the user trusts the same key here', async () => {
      const [a, b] = await createDisagreeing()
      await b.trust(KEY_TWO)
      await settle(a, b)
      expect(await b.manager.listConflicts()).toEqual([])
      await expectQuiet(a, b)
    })
  })

  it('brings the snapshots a loop left back to the limit', async () => {
    const [a, b] = await createPair()
    await a.ssh.upsertServer(BOOKMARK)
    const backups = path.join(b.dir, 'sync', 'backups')
    await mkdir(backups, { recursive: true })
    const unlimited = new SyncBackupStore(backups, sealWith(b.keyStore, 'account'), Infinity)
    for (let i = 0; i < 25; i += 1) {
      await unlimited.createBackup({
        reason: 'pre-sync-apply',
        domains: ['optional'],
        itemCount: 1,
        state: { i },
        automatic: true,
        now: now + i,
      })
    }
    const latestExisting = (await unlimited.listBackups()).slice(0, 9).map(({ id }) => id)
    await settle(a, b, 1)
    const remaining = (await b.manager.listBackups()).map(({ id }) => id)
    expect(remaining).toHaveLength(10)
    expect(remaining.slice(1)).toEqual(latestExisting)
    const files = (await readdir(backups)).filter((name) => name.startsWith('snap_'))
    expect(files.sort()).toEqual(remaining.map((id) => `${id}.sealed.json`).sort())
  })
})

describe('a synced SSH bookmark and its named credential', () => {
  async function localKeyFile(device: Device, passphrase?: string) {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: {
        type: 'pkcs1',
        format: 'pem',
        ...(passphrase ? { cipher: 'aes-256-cbc', passphrase } : {}),
      },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    const keyFilePath = path.join(device.dir, 'local_id_rsa')
    await writeFile(keyFilePath, privateKey, { mode: 0o600 })
    return { privateKey, keyFilePath }
  }

  async function withLocalCredential(authType: 'key_file' | 'ssh_agent', bind = true) {
    const b = await createDevice('b')
    const local = await b.ssh.upsertCredential({
      name: 'Local credential',
      authType,
      ...(authType === 'key_file' ? { keyFilePath: (await localKeyFile(b)).keyFilePath } : {}),
    })
    if (!bind) return { b, local }
    await b.ssh.upsertServer(
      { id: 'srv-shared', ...BOOKMARK, signIn: 'credential', credentialId: local.id },
      { preserveId: true },
    )
    expect(b.server()?.credentialId).toBe(local.id)
    return { b, local }
  }

  function bookmark(credentialId?: string) {
    return {
      domain: 'hosts-network' as const,
      itemId: 'ssh-bookmark:srv-shared',
      value: {
        kind: 'ssh_bookmark',
        id: 'srv-shared',
        ...BOOKMARK,
        signIn: 'credential',
        ...(credentialId ? { credentialId } : {}),
      },
    }
  }

  function managedKey(id: string) {
    return {
      domain: 'hosts-network' as const,
      itemId: `ssh-credential:${id}`,
      value: {
        kind: 'ssh_credential',
        id,
        name: 'Managed key',
        authType: 'managed_key',
        keyAlgorithm: 'ssh-rsa',
        keyFingerprint: KEY_ONE,
      },
    }
  }

  async function expectLocalIssue(issue: 'waiting_credential' | 'source_conflict', id: string) {
    const reopened = await createDevice('b')
    expect(reopened.server()?.credentialId).toBeUndefined()
    expect(reopened.server()?.syncCredentialIssue).toBe(issue)
    expect(reopened.server()?.syncCredentialHint?.id).toBe(id)
    const exported = exportPortableWorkspace(await reopened.adapter.readLocalInput(), {
      optionalDomains: { sshBookmarks: true },
    })
    for (const bucket of [exported['hosts-network'], exported.optional]) {
      const entry = bucket['ssh-bookmark:srv-shared']
      expect(entry).toMatchObject({ kind: 'ssh_bookmark', id: 'srv-shared' })
      expect(entry).not.toHaveProperty('syncCredentialIssue')
      expect(entry).not.toHaveProperty('syncCredentialHint')
    }
  }

  it('waits for the named managed credential and binds it on retry', async () => {
    const { b } = await withLocalCredential('key_file')
    const id = 'cred-managed-from-a'
    const early = await b.adapter.applyRemoteChanges({
      settings: {},
      upserts: [bookmark(id)],
      deletes: [],
    })
    expect(early.upserts).toContainEqual({
      domain: 'hosts-network',
      itemId: 'ssh-bookmark:srv-shared',
      status: 'deferred',
      reason: 'missing_ssh_credential',
      pendingLocalChecksum: expect.any(String),
    })
    expect(b.server()?.credentialId).toBeUndefined()
    expect(b.server()?.syncCredentialIssue).toBe('waiting_credential')
    await expectLocalIssue('waiting_credential', id)

    const settled = await b.adapter.applyRemoteChanges({
      settings: {},
      upserts: [managedKey(id), bookmark(id)],
      deletes: [],
    })
    expect(settled.upserts).toContainEqual({
      domain: 'hosts-network',
      itemId: 'ssh-bookmark:srv-shared',
      status: 'applied',
    })
    expect(b.server()?.credentialId).toBe(id)
    expect(b.server()?.syncCredentialIssue).toBeUndefined()
  })

  it('retries both bookmark domains after a delayed credential without trusting a new address', async () => {
    const [a, b] = await createPair()
    const { id } = await a.ssh.upsertServer(BOOKMARK)
    await settle(a, b, 1)
    const credentialId = 'cred-delayed'
    await a.ssh.upsertSyncedCredential({
      id: credentialId,
      name: 'Managed login',
      authType: 'managed_password',
    })
    await a.ssh.upsertServer({ ...BOOKMARK, id, host: '192.0.2.99', credentialId })
    await a.trust(KEY_ONE)
    const delayed = vi.spyOn(b.ssh, 'upsertSyncedCredential').mockRejectedValue(new Error('Busy'))
    await settle(a, b, 1)
    delayed.mockRestore()
    expect(b.server()?.syncCredentialIssue).toBe('waiting_credential')
    expect(b.server()?.hostKey).toBeUndefined()
    expect(await b.manager.listConflicts()).toEqual([])

    await b.sync()
    expect(b.server()?.credentialId).toBe(credentialId)
    expect(b.server()?.syncCredentialIssue).toBeUndefined()
    expect(b.server()?.hostKey).toBeUndefined()
    await expectQuiet(a, b)
  })

  async function waitingPair() {
    const [a, b] = await createPair()
    const managed = await a.ssh.upsertSyncedCredential({
      id: 'cred-delayed',
      name: 'Managed login',
      authType: 'managed_password',
    })
    const { id } = await a.ssh.upsertServer({ ...BOOKMARK, credentialId: managed.id })
    const delayed = vi.spyOn(b.ssh, 'upsertSyncedCredential').mockRejectedValue(new Error('Busy'))
    await settle(a, b, 1)
    expect(b.server()?.syncCredentialIssue).toBe('waiting_credential')
    return { a, b, id, managed, delayed }
  }

  for (const arrival of ['next round', 'a later round']) {
    it.each(['ssh_agent', 'key_file'] as const)(
      `keeps a local %s chosen while waiting for metadata due in ${arrival}`,
      async (authType) => {
        const { a, b, id, managed, delayed } = await waitingPair()
        const local = await b.ssh.upsertCredential({
          name: 'Local login',
          authType,
          ...(authType === 'key_file' ? { keyFilePath: (await localKeyFile(b)).keyFilePath } : {}),
        })
        await b.ssh.upsertServer({ ...BOOKMARK, id, credentialId: local.id })
        expect(b.server()?.syncCredentialHint?.id).toBe(managed.id)
        const replay = vi.spyOn(b.ssh, 'upsertServer')
        if (arrival === 'a later round') {
          await b.sync()
          expect(b.server()?.credentialId).toBe(local.id)
        }
        delayed.mockRestore()
        await b.sync()
        expect(b.server()?.credentialId).toBe(local.id)
        expect(b.server()?.syncCredentialIssue).toBeUndefined()
        expect(b.server()?.syncCredentialHint).toMatchObject({ id: managed.id, name: managed.name })
        await expectQuiet(a, b)
        expect(a.server()?.credentialId).toBe(managed.id)
        expect(b.server()?.credentialId).toBe(local.id)
        expect(await b.manager.listConflicts()).toEqual([])
        expect(replay).not.toHaveBeenCalled()
        replay.mockRestore()
        const exported = exportPortableWorkspace(await b.adapter.readLocalInput(), {
          optionalDomains: { sshBookmarks: true },
        })
        for (const bucket of [exported['hosts-network'], exported.optional]) {
          expect(JSON.stringify(bucket)).not.toContain(local.id)
          expect(bucket[`ssh-bookmark:${id}`]).not.toHaveProperty('syncCredentialHint')
        }
      },
    )

    it(`propagates a deletion while waiting for metadata due in ${arrival}`, async () => {
      const { a, b, id, delayed } = await waitingPair()
      await b.ssh.deleteServers([id])
      if (arrival === 'a later round') {
        await b.sync()
        expect(b.server()).toBeUndefined()
      }
      delayed.mockRestore()
      await b.sync()
      expect(b.server()).toBeUndefined()
      await settle(a, b, 2)
      expect(a.server()).toBeUndefined()
      expect(b.server()).toBeUndefined()
      expect(await a.manager.listConflicts()).toEqual([])
      expect(await b.manager.listConflicts()).toEqual([])
      await expectQuiet(a, b)
    })
  }

  it('keeps SSH config chosen locally while waiting', async () => {
    const { a, b, id, managed, delayed } = await waitingPair()
    await b.ssh.upsertServer({ ...BOOKMARK, id, signIn: 'ssh_config' })
    delayed.mockRestore()
    await b.sync()
    await expectQuiet(a, b)
    expect(await b.manager.listConflicts()).toEqual([])
    expect(b.server()?.signIn).toBe('ssh_config')
    expect(b.server()?.syncCredentialHint?.name).toBe(managed.name)
    expect(a.server()?.credentialId).toBe(managed.id)
  })

  it('keeps a local choice made after the name arrives but before its password', async () => {
    const { a, b, id, managed, delayed } = await waitingPair()
    delayed.mockRestore()
    await b.sync()
    expect(b.server()?.missingCredentialSecret).toBe('managed_password')
    const agent = await b.ssh.upsertCredential({ name: 'Agent', authType: 'ssh_agent' })
    await b.ssh.upsertServer({ ...BOOKMARK, id, credentialId: agent.id })
    await expectQuiet(a, b)
    await b.secrets.set(managed.id, { password: 'synthetic' })
    await expectQuiet(a, b)
    expect(b.server()?.credentialId).toBe(agent.id)
    expect(b.server()?.syncCredentialHint?.name).toBe(managed.name)
    expect(a.server()?.credentialId).toBe(managed.id)
  })

  it('retries a first bookmark write that did not reach the local vault', async () => {
    const [a, b] = await createPair()
    const { id } = await a.ssh.upsertServer(BOOKMARK)
    const blocked = vi.spyOn(b.ssh, 'upsertServer').mockRejectedValue(new Error('Busy'))
    await settle(a, b, 1)
    blocked.mockRestore()
    expect(b.server()).toBeUndefined()
    await b.sync()
    expect(b.server()?.id).toBe(id)
    await expectQuiet(a, b)
    expect(a.server()?.id).toBe(id)
  })

  // yuyu: Older peers send an explicit sign-in mode but omit the local file ID.
  it('keeps the legacy sign-in behavior when a peer switches to a local file', async () => {
    const [a, b] = await createPair()
    const { id } = await a.ssh.upsertServer({ ...BOOKMARK, signIn: 'ssh_config' })
    await settle(a, b, 1)
    expect(b.server()?.signIn).toBe('ssh_config')
    const { keyFilePath } = await localKeyFile(a)
    const local = await a.ssh.upsertCredential({
      name: 'Local file',
      authType: 'key_file',
      keyFilePath,
    })
    await a.ssh.upsertServer({ ...BOOKMARK, id, signIn: 'credential', credentialId: local.id })
    const exported = exportPortableWorkspace(await a.adapter.readLocalInput(), {
      optionalDomains: { sshBookmarks: true },
    })
    for (const bucket of [exported['hosts-network'], exported.optional]) {
      expect(bucket[`ssh-bookmark:${id}`]).toEqual({ ...bookmark().value, id })
    }
    await settle(a, b, 2)
    expect(b.server()?.signIn).toBe('credential')
    expect(b.server()?.credentialId).toBeUndefined()
    expect(b.server()?.syncCredentialIssue).toBeUndefined()
    expect(a.server()?.credentialId).toBe(local.id)
    await expectQuiet(a, b)
  })

  it('keeps SSH config when a legacy bookmark omits the sign-in mode and credential', async () => {
    const b = await createDevice('b')
    const { id } = await b.ssh.upsertServer({ ...BOOKMARK, signIn: 'ssh_config' })
    const value = { ...BOOKMARK, id, kind: 'ssh_bookmark', note: 'An older bookmark' }
    await b.adapter.applyRemoteChanges({
      settings: {},
      upserts: [{ domain: 'hosts-network', itemId: `ssh-bookmark:${id}`, value }],
      deletes: [],
    })
    expect(b.server()).toMatchObject({ signIn: 'ssh_config', note: value.note })
    expect(b.server()?.credentialId).toBeUndefined()
  })

  it.each(['waiting_credential', 'source_conflict'])(
    'skips writing and notifying again for an unchanged %s bookmark',
    async (issue) => {
      const { b, local } = await withLocalCredential('ssh_agent')
      const id = issue === 'source_conflict' ? local.id : 'cred-delayed'
      const batch = { settings: {}, upserts: [bookmark(id)], deletes: [] }
      await b.adapter.applyRemoteChanges(batch)
      expect(b.server()?.syncCredentialIssue).toBe(issue)
      const file = sshVaultFile(b.dir)
      const before = await stat(file)
      b.changed.mockClear()
      const retry = await b.adapter.applyRemoteChanges(batch)
      expect(retry.upserts?.[0]?.status).toBe('deferred')
      expect(b.changed).not.toHaveBeenCalled()
      expect((await stat(file)).ino).toBe(before.ino)
    },
  )

  it.each(['key_file', 'ssh_agent'] as const)(
    'keeps a local %s separate from a managed credential with the same ID',
    async (authType) => {
      const { b, local } = await withLocalCredential(authType)
      const result = await b.adapter.applyRemoteChanges({
        settings: {},
        upserts: [managedKey(local.id), bookmark(local.id)],
        deletes: [],
      })
      for (const itemId of [`ssh-credential:${local.id}`, 'ssh-bookmark:srv-shared']) {
        expect(result.upserts).toContainEqual({
          domain: 'hosts-network',
          itemId,
          status: 'deferred',
          reason: 'ssh_credential_source_conflict',
          ...(itemId.startsWith('ssh-bookmark:')
            ? { pendingLocalChecksum: expect.any(String) }
            : {}),
        })
      }
      expect(b.ssh.snapshot().credentials).toContainEqual(local)
      expect(b.server()?.credentialId).toBeUndefined()
      expect(b.server()?.syncCredentialIssue).toBe('source_conflict')
      expect(b.server()?.syncCredentialHint).toEqual({
        id: local.id,
        name: 'Managed key',
        authType: 'managed_key',
        keyFingerprint: KEY_ONE,
      })
      await expectLocalIssue('source_conflict', local.id)
    },
  )

  // yuyu: SSH secrets also arrive independently of credential metadata.
  const secretChanges = [
    ['upserts', true],
    ['deletes', true],
    ['upserts', false],
    ['deletes', false],
  ] as const
  it.each(secretChanges)(
    'preserves local key file data on separate secret %s (bound %s)',
    async (operation, bound) => {
      const { b, local } = await withLocalCredential('key_file', bound)
      await b.secrets.set(local.id, { passphrase: 'synthetic-local' })
      const item = { domain: 'secrets' as const, itemId: `ssh-secret:${local.id}` }
      const value = {
        kind: 'ssh_secret',
        credentialId: local.id,
        secret: { password: 'synthetic-remote' },
      }
      const result = await b.adapter.applyRemoteChanges({
        settings: {},
        upserts: operation === 'upserts' ? [{ ...item, value }] : [],
        deletes: operation === 'deletes' ? [item] : [],
      })
      expect(result[operation]).toContainEqual({
        ...item,
        status: 'deferred',
        reason: 'ssh_credential_source_conflict',
      })
      expect(b.secrets.get(local.id)?.passphrase).toBe('synthetic-local')
    },
  )

  const localKeyCases = [
    ['hosts-network', true],
    ['hosts-network', false],
    ['optional', true],
    ['optional', false],
  ] as const
  it.each(localKeyCases)(
    'keeps the last bookmark for a local key file in %s (saved passphrase: %s)',
    async (domain, saved) => {
      const b = await createDevice(
        'b',
        {
          available: async () => true,
          plainText: () => false,
          encrypt: async (plain) => Buffer.from(plain),
          decrypt: async (bytes) => ({ result: bytes.toString(), shouldReEncrypt: false }),
        },
        domain === 'hosts-network',
      )
      await b.manager.initializeNewKey()
      const backups = new SyncBackupStore<ExportedSyncItems>(
        path.join(b.dir, 'sync/backups'),
        sealWith(b.keyStore, 'account'),
      )
      const target = await backups.createBackup({
        reason: 'pre-sync-apply',
        domains: [domain],
        itemCount: 0,
        state: exportPortableWorkspace(await b.adapter.readLocalInput()),
      })
      const passphrase = saved ? 'synthetic-file-passphrase' : undefined
      const { keyFilePath } = await localKeyFile(b, passphrase)
      const login = await b.ssh.upsertCredential({
        name: 'Local key',
        authType: 'key_file',
        keyFilePath,
        passphrase,
      })
      const { id } = await b.ssh.upsertServer({
        ...BOOKMARK,
        signIn: 'credential',
        credentialId: login.id,
      })
      const plain = await b.ssh.upsertServer({ ...BOOKMARK, alias: 'plain', host: '192.0.2.11' })
      const checkLogin = () => {
        const { servers, credentials } = b.ssh.snapshot()
        expect(servers).toContainEqual(expect.objectContaining({ id, credentialId: login.id }))
        expect(credentials).toContainEqual({ ...login, keyFilePath })
        expect(b.secrets.get(login.id)?.passphrase).toBe(passphrase)
      }
      await b.sync()
      checkLogin()
      const ref = { operation: 'delete' as const, domain, itemId: 'ssh-bookmark:' + id }
      const failed = expect.arrayContaining([expect.objectContaining(ref)])
      await expect(b.manager.rollback(target.id)).rejects.toMatchObject({ failed })
      checkLogin()
      expect(b.ssh.snapshot().servers.some((s) => s.id === plain.id)).toBe(false)
      await expect(b.manager.rollback(target.id, { retryItems: [ref] })).rejects.toMatchObject({
        failed,
      })
      checkLogin()
      const [copy] = await backups.listBackups()
      const snapshot = JSON.stringify(await backups.readBackup(copy!.id))
      expect(snapshot).not.toContain(keyFilePath)
      if (passphrase) expect(snapshot).not.toContain(passphrase)
      await b.manager.rollback(copy!.id)
      checkLogin()
      expect(b.ssh.snapshot().servers).toContainEqual(expect.objectContaining({ id: plain.id }))
    },
  )

  it('keeps a synced SSH password and its bookmark through retry and undo', async () => {
    const b = await createDevice(
      'b',
      {
        available: async () => true,
        plainText: () => false,
        encrypt: async (plain) => Buffer.from(plain),
        decrypt: async (bytes) => ({ result: bytes.toString(), shouldReEncrypt: false }),
      },
      true,
    )
    await b.manager.initializeNewKey()
    const backups = new SyncBackupStore<ExportedSyncItems>(
      path.join(b.dir, 'sync/backups'),
      sealWith(b.keyStore, 'account'),
    )
    const target = await backups.createBackup({
      reason: 'pre-sync-apply',
      domains: ['hosts-network'],
      itemCount: 0,
      state: exportPortableWorkspace(await b.adapter.readLocalInput()),
    })
    const password = 'fixture-synced-password'
    const { id } = await b.ssh.upsertCredential({
      name: 'Build',
      authType: 'managed_password',
      password,
    })
    await b.ssh.upsertServer({ ...BOOKMARK, signIn: 'credential', credentialId: id })
    await b.sync()
    expect((await vault.list()).items.some((item) => item.domain === 'secrets')).toBe(true)
    const failed = ['ssh-credential:' + id, 'ssh-bookmark:' + b.server()!.id].map((itemId) => ({
      operation: 'delete' as const,
      domain: 'hosts-network' as const,
      itemId,
    }))
    const errors = expect.arrayContaining(failed.map((item) => expect.objectContaining(item)))
    await expect(b.manager.rollback(target.id)).rejects.toMatchObject({ failed: errors })
    await expect(b.manager.rollback(target.id, { retryItems: failed })).rejects.toMatchObject({
      failed: errors,
    })
    const [copy] = await backups.listBackups()
    expect(JSON.stringify(await backups.readBackup(copy!.id))).not.toContain(password)
    await b.manager.rollback(copy!.id)
    expect(b.server()?.credentialId).toBe(id)
    expect(b.secrets.get(id)?.password).toBe(password)
  })

  it('preserves both a bookmark and its local-only password on restore', async () => {
    const b = await createDevice('b', {
      available: async () => true,
      plainText: () => false,
      encrypt: async (plain) => Buffer.from(plain),
      decrypt: async (bytes) => ({ result: bytes.toString(), shouldReEncrypt: false }),
    })
    const backups = new SyncBackupStore(
      path.join(b.dir, 'sync/backups'),
      sealWith(b.keyStore, 'account'),
    )
    const target = await backups.createBackup({
      reason: 'pre-sync-apply',
      domains: ['hosts-network'],
      itemCount: 0,
      state: { ...exportPortableWorkspace(await b.adapter.readLocalInput()) },
    })
    const { id } = await b.ssh.upsertCredential({
      name: 'Deploy',
      authType: 'managed_password',
      password: 'synthetic-only-password',
    })
    await b.ssh.upsertServer({ ...BOOKMARK, signIn: 'credential', credentialId: id })
    await expect(b.manager.rollback(target.id)).rejects.toMatchObject({
      failed: expect.arrayContaining([
        expect.objectContaining({ itemId: 'ssh-credential:' + id }),
        expect.objectContaining({ itemId: 'ssh-bookmark:' + b.server()!.id }),
      ]),
    })
    expect(b.server()?.credentialId).toBe(id)
    expect(b.secrets.get(id)?.password).toBe('synthetic-only-password')
    const [copy] = await backups.listBackups()
    expect(JSON.stringify(await backups.readBackup(copy!.id))).not.toContain(
      'synthetic-only-password',
    )
  })

  it('keeps a restored SSH secret when its deletion follows a failed login deletion in the same batch', async () => {
    const cipher: IdentityCipher = {
      available: async () => true,
      plainText: () => false,
      encrypt: async (plain) => Buffer.from(plain),
      decrypt: async (bytes) => ({ result: bytes.toString(), shouldReEncrypt: false }),
    }
    const b = await createDevice('b', cipher)
    const { id } = await b.ssh.upsertCredential({
      name: 'Deploy',
      authType: 'managed_password',
      password: 'synthetic',
    })
    await b.ssh.upsertServer({ ...BOOKMARK, signIn: 'credential', credentialId: id })
    await b.secrets.set('unrelated', { password: 'other' })
    const login = { domain: 'hosts-network' as const, itemId: `ssh-credential:${id}` }
    const secret = { domain: 'secrets' as const, itemId: `ssh-secret:${id}` }
    const other = { domain: 'secrets' as const, itemId: 'ssh-secret:unrelated' }
    vi.spyOn(cipher, 'encrypt').mockRejectedValueOnce(new Error('Secret write failed'))
    const result = await b.adapter.applyRemoteChanges({
      settings: {},
      upserts: [],
      deletes: [login, secret, other],
    })
    expect(b.secrets.has(id)).toBe(true)
    expect(b.secrets.has('unrelated')).toBe(false)
    expect(result.deletes).toContainEqual({ ...login, status: 'failed', reason: 'Error' })
    expect(result.deletes).toContainEqual({ ...secret, status: 'failed', reason: 'Error' })
    expect(result.deletes).toContainEqual({ ...other, status: 'applied' })

    const retry = await createDevice('b', cipher)
    expect(retry.server()?.credentialId).toBe(id)
    expect(retry.secrets.get(id)?.password).toBe('synthetic')
    const applied = await retry.adapter.applyRemoteChanges({
      settings: {},
      upserts: [],
      deletes: [login, secret],
    })
    expect(applied.deletes).toContainEqual({ ...login, status: 'applied' })
    expect(applied.deletes).toContainEqual({ ...secret, status: 'applied' })
    expect(retry.server()?.credentialId).toBeUndefined()
    expect(retry.ssh.snapshot().credentials).toEqual([])
    expect(retry.secrets.has(id)).toBe(false)
  })

  it('holds secret changes for retry while the credential source cannot be read', async () => {
    const b = await createDevice('b')
    const add = { domain: 'secrets' as const, itemId: 'ssh-secret:incoming' }
    const remove = { domain: 'secrets' as const, itemId: 'ssh-secret:existing' }
    const secret = { password: 'synthetic' }
    await b.secrets.set('existing', secret)
    const source = vi.spyOn(b.ssh, 'credentialAuthType').mockImplementation(() => {
      throw new Error('Cannot read the SSH vault')
    })
    const result = await b.adapter.applyRemoteChanges({
      settings: {},
      upserts: [{ ...add, value: { kind: 'ssh_secret', credentialId: 'incoming', secret } }],
      deletes: [remove],
    })
    source.mockRestore()
    const failed = { status: 'failed', reason: 'ssh_vault_unavailable' }
    expect(result.upserts).toContainEqual({ ...add, ...failed })
    expect(result.deletes).toContainEqual({ ...remove, ...failed })
    expect(b.secrets.has('incoming')).toBe(false)
    expect(b.secrets.has('existing')).toBe(true)
  })

  it('preserves a local choice when the bookmark names no managed credential', async () => {
    const { b, local } = await withLocalCredential('ssh_agent')
    await b.adapter.applyRemoteChanges({ settings: {}, upserts: [bookmark()], deletes: [] })
    expect(b.server()?.credentialId).toBe(local.id)
    expect(b.server()?.syncCredentialIssue).toBeUndefined()
  })

  it('keeps a credential bound while its replacement file is being checked', async () => {
    const a = await createDevice('a')
    const { keyFilePath } = await localKeyFile(a)
    const old = await a.ssh.upsertCredential({ name: 'Agent', authType: 'ssh_agent' })
    const converting = a.ssh.upsertCredential({
      id: old.id,
      name: 'Local file key',
      authType: 'key_file',
      keyFilePath,
    })
    const [replacement] = await Promise.all([
      converting,
      a.ssh.upsertServer({ ...BOOKMARK, signIn: 'credential', credentialId: old.id }),
    ])
    expect(replacement.id).not.toBe(old.id)
    expect(a.server()?.credentialId).toBe(old.id)
    expect(a.ssh.snapshot().credentials).toContainEqual(old)
  })

  it('allocates a new ID when switching from a managed key to a local file', async () => {
    const [a, b] = await createPair()
    const { privateKey, keyFilePath } = await localKeyFile(a)
    const managed = await a.ssh.upsertCredential({
      name: 'Shared managed key',
      authType: 'managed_key',
      privateKey,
    })
    const server = await a.ssh.upsertServer({
      ...BOOKMARK,
      signIn: 'credential',
      credentialId: managed.id,
    })
    await settle(a, b, 2)
    expect(b.server()?.credentialId).toBe(managed.id)
    expect(b.ssh.snapshot().credentials.find((c) => c.id === managed.id)?.authType).toBe(
      'managed_key',
    )

    const local = await a.ssh.upsertCredential({
      id: managed.id,
      name: 'Local file key',
      authType: 'key_file',
      keyFilePath,
    })
    expect(local.id).not.toBe(managed.id)
    await a.ssh.upsertServer({
      id: server.id,
      ...BOOKMARK,
      signIn: 'credential',
      credentialId: local.id,
    })
    await settle(a, b, 2)
    expect(b.server()?.credentialId).toBeUndefined()
    expect(b.server()?.syncCredentialIssue).toBeUndefined()
    expect(b.ssh.snapshot().credentials.find((c) => c.id === local.id)).toBeUndefined()
  })
})

describe('an item two computers keep changing back', () => {
  function createDeviceWithCommand(name: string, warnings: string[]) {
    const adapter = new SettingsAdapter({})
    const manager = new ConfigSyncManager({
      accountId: 'account',
      deviceId: `device-${name}`,
      dataDir: path.join(root, name),
      keyStore: new InMemorySyncKeyStore(),
      backend: vault,
      adapter,
      enabledDomains: ['commands-roles'],
      requireExecutableGate: false,
      now: () => now,
      log: { warn: (message) => warnings.push(message) },
    })
    /** Takes what the cloud has, and then changes the command back as something here insists on. */
    const insist = async () => {
      now += 1000
      expect(await manager.sync({ automatic: true })).toMatchObject({ status: 'ok' })
      adapter.commands.set('loop', `as ${name} wants it`)
      expect(await manager.sync({ automatic: true })).toMatchObject({ status: 'ok' })
    }
    return { adapter, manager, insist }
  }

  it('is left out of automatic syncs, says so, and goes on when the user syncs', async () => {
    const warnings: string[] = []
    const a = createDeviceWithCommand('a', warnings)
    const b = createDeviceWithCommand('b', warnings)
    const { recoveryCode } = await a.manager.initializeNewKey()
    await b.manager.importRecoveryCode(recoveryCode)
    for (let i = 0; i < 20; i += 1) {
      await a.insist()
      await b.insist()
    }

    expect(vault.puts).toBeLessThan(15)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('commands-roles')
    expect(warnings[0]).not.toContain('command:loop')
    const all = [a, b]
    const paused = await Promise.all(
      all.map(async (each) => (await each.manager.getStatus()).pausedItems),
    )
    const index = paused.findIndex((items) => items.length > 0)
    expect(paused[index]).toMatchObject([{ domain: 'commands-roles', itemId: 'command:loop' }])
    const { manager, adapter } = all[index]!
    expect(await manager.pendingLocalChanges()).toBeNull()

    // Everything else is still synced.
    adapter.commands.set('other', 'new')
    expect(await manager.sync({ automatic: true })).toMatchObject({ status: 'ok', pushed: 1 })
    expect(await manager.sync()).toMatchObject({ status: 'ok', pushed: 1 })
    expect((await manager.getStatus()).pausedItems).toEqual([])
  })

  it('may be changed in turn over a longer time', async () => {
    const warnings: string[] = []
    const a = createDeviceWithCommand('a', warnings)
    const b = createDeviceWithCommand('b', warnings)
    const { recoveryCode } = await a.manager.initializeNewKey()
    await b.manager.importRecoveryCode(recoveryCode)
    for (let i = 0; i < 10; i += 1) {
      await a.insist()
      await b.insist()
      now += 20 * 60_000
    }
    expect(vault.puts).toBe(20)
    expect(warnings).toEqual([])
  })
})
