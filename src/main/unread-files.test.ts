import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountFile, loadAccountDeviceId, readAccount } from './account/store'
import { AppStateStore } from './app-state'
import { BrowserOriginStore } from './browser/origins'
import { readJsonFile, UnreadFileError } from './json-file'
import { createLogger } from './log'
import { MarketKeys, marketKeysFile } from './market-keys'
import {
  DeviceKeyDecryptionError,
  loadAccessKeys,
  loadDeviceKey,
  resetDeviceKey,
  loadIdentity,
  loadRelayKey,
  OwnRelayAccessKeysStore,
  type IdentityCipher,
} from './remote-identity'
import { SettingsStore } from './settings'
import { SharingStore } from './sharing/store'
import { SshSecretsStore } from './ssh-secrets'
import { SshVault } from './ssh-vault'
import { OFFICIAL_INSTANCE_ID, type SavedInstanceRecord } from '@shared/instances'
import { InstanceManager } from './instances/manager'
import { SessionStore } from './instances/session-store'
import {
  instanceStorageKey,
  readInstanceRegistry,
  registryFilePath,
  writeInstanceAccountMeta,
  writeInstanceRegistry,
} from './instances/storage'
import { FileSyncKeyStore } from './sync/crypto'
import { TeamManager } from './teams/manager'
import {
  readTeamRepoBindings,
  teamDirPath,
  TeamFileUnreadableError,
  writeTeamRepoBindings,
} from './teams/storage'
import { forgetUnread, retryUnread, unreadFiles } from './unread-files'

/** The files whose reads fail, and how many times each still does. */
const failing = vi.hoisted(() => new Map<string, number>())
/** The files that cannot be moved. */
const stuck = vi.hoisted(() => new Set<string>())

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: ((path: string, ...rest: never[]) => {
      const left = failing.get(path) ?? 0
      if (left === 0) return real.readFile(path, ...rest)
      failing.set(path, left - 1)
      return Promise.reject(Object.assign(new Error('EPERM: not permitted'), { code: 'EPERM' }))
    }) as typeof real.readFile,
    rename: async (from: string, to: string) => {
      if (!stuck.has(from) && !stuck.has(to)) return real.rename(from, to)
      throw Object.assign(new Error('EPERM: not permitted'), { code: 'EPERM' })
    },
  }
})

const log = createLogger('test')
const cipher: IdentityCipher = {
  available: async () => false,
  encrypt: async (text) => Buffer.from(text),
  decrypt: async (data) => ({ result: data.toString(), shouldReEncrypt: false }),
  plainText: () => true,
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kettu-unread-'))
})

afterEach(async () => {
  failing.clear()
  stuck.clear()
  for (const name of await readdir(dir, { recursive: true })) forgetUnread(join(dir, name))
  await rm(dir, { recursive: true, force: true })
})

/** Writes a file that then fails to read, for good unless told how often. */
async function unreadable(path: string, value: unknown, times = Infinity): Promise<string> {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
  failing.set(path, times)
  return text
}

/** What the folder holds, read past the failures. */
async function contents(path: string): Promise<{ text: string; beside: string[] }> {
  const times = failing.get(path) ?? 0
  failing.delete(path)
  const text = await readFile(path, 'utf8')
  failing.set(path, times)
  return { text, beside: await readdir(dirname(path)) }
}

/** A settings file as Kettu saved it, with `change` of the user's. */
async function savedSettings(): Promise<string> {
  const store = await SettingsStore.load(dir)
  store.update({ appearance: { theme: 'dark' }, usage: { fromComputer: false } })
  await store.flush()
  return readFile(join(dir, 'settings.json'), 'utf8')
}

describe('readJsonFile', () => {
  it('reads a file that is held for a moment', async () => {
    const path = join(dir, 'a.json')
    await unreadable(path, { a: 1 }, 3)
    expect(await readJsonFile(path)).toEqual({ kind: 'ok', value: { a: 1 } })
  })

  it('tells a failed read from broken JSON and a missing file', async () => {
    const path = join(dir, 'a.json')
    await unreadable(path, { a: 1 })
    await writeFile(join(dir, 'b.json'), '{')
    expect((await readJsonFile(path)).kind).toBe('failed')
    expect((await readJsonFile(join(dir, 'b.json'))).kind).toBe('unreadable')
    expect((await readJsonFile(join(dir, 'c.json'))).kind).toBe('missing')
  })
})

it('keeps parse errors out of the warning for an invalid account file', async () => {
  const path = accountFile(dir)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, '{"token":refresh-1}')
  const warn = vi.fn()
  expect(await readAccount(path, warn)).toBeNull()
  expect(warn).toHaveBeenNthCalledWith(1, `${path} is invalid; signed out`)
})

describe('settings.json that could not be read', () => {
  it('stays as it is, whatever changes', async () => {
    const path = join(dir, 'settings.json')
    const text = await savedSettings()
    const backupPath = join(dir, 'settings.preferences.json')
    const backup = await readFile(backupPath, 'utf8')
    failing.set(path, Infinity)
    const store = await SettingsStore.load(dir)
    expect(store.unread).toBe(true)
    expect(store.marketServers()).toBeNull()
    expect(unreadFiles()).toEqual(['settings.json'])
    store.update({
      appearance: { theme: 'light' },
      remote: { direct: { listen: [{ address: '192.0.2.5' }] } },
    })
    expect(store.get().appearance.theme).toBe('light')
    expect(store.hasPendingWrite).toBe(false)
    await store.flush()
    const after = await contents(path)
    expect(after.text).toBe(text)
    expect(after.beside.sort()).toEqual(['settings.json', 'settings.preferences.json'])
    expect(await readFile(backupPath, 'utf8')).toBe(backup)
  })

  it('gives its settings back, and saves again, once it reads', async () => {
    const path = join(dir, 'settings.json')
    await savedSettings()
    failing.set(path, Infinity)
    const store = await SettingsStore.load(dir)
    const heard = vi.fn()
    store.onChange(heard)
    expect(await retryUnread()).toEqual(['settings.json'])
    expect(heard).not.toHaveBeenCalled()

    failing.delete(path)
    expect(await retryUnread()).toEqual([])
    expect(store.unread).toBe(false)
    expect(store.get().appearance.theme).toBe('dark')
    expect(store.get().usage.fromComputer).toBe(false)
    expect(heard).toHaveBeenCalledOnce()
    expect(heard.mock.calls[0]![1]).toContain('appearance')

    store.update({ appearance: { theme: 'light' } })
    await store.flush()
    const saved = JSON.parse(await readFile(path, 'utf8'))
    expect(saved.appearance.theme).toBe('light')
    expect(saved.usage.fromComputer).toBe(false)
    expect(saved).not.toHaveProperty('unread')
  })

  it('still moves broken JSON aside and starts a missing file anew', async () => {
    await writeFile(join(dir, 'settings.json'), '{ broken')
    const store = await SettingsStore.load(dir)
    await store.flush()
    expect(store.unread).toBe(false)
    const names = await readdir(dir)
    expect(names.some((name) => name.startsWith('settings.corrupt-'))).toBe(true)
    expect(names).toContain('settings.json')
    expect(unreadFiles()).toEqual([])
  })
})

describe('the other files that could not be read', () => {
  it('are not saved to until they read, and then give back what they hold', async () => {
    const statePath = join(dir, 'app-state.json')
    const originsPath = join(dir, 'state', 'browser-origins.json')
    const sharingPath = join(dir, 'published-artifacts.json')
    const vaultPath = join(dir, 'ssh-servers.json')
    const before = await AppStateStore.load(dir)
    before.update({ lastRunVersion: '0.1.100', skippedUpdate: '0.1.99' })
    await before.flush()
    const stateText = await readFile(statePath, 'utf8')
    failing.set(statePath, Infinity)
    const originsText = await unreadable(originsPath, {
      version: 1,
      projects: { '/p': ['https://a.example'] },
    })
    const sharingText = await unreadable(sharingPath, {
      version: 3,
      account: null,
      published: [],
      auto: null,
    })
    const vaultText = await unreadable(vaultPath, {
      version: 1,
      enabled: true,
      configSignInMigrated: true,
      servers: [],
      credentials: [],
    })
    const secrets = await SshSecretsStore.load({
      file: join(dir, 'ssh-secrets.json'),
      cipher: null,
      changed: () => {},
      log,
    })
    const [state, origins, sharing, vault] = await Promise.all([
      AppStateStore.load(dir),
      BrowserOriginStore.load(dir),
      SharingStore.load(dir, { encrypt: async (text) => text, decrypt: async (text) => text }),
      SshVault.load({ file: vaultPath, secrets, changed: () => {}, log }),
    ])
    state.update({ lastRunVersion: '0.1.104' })
    origins.add('/p', 'https://b.example')
    await sharing.connect('0'.repeat(32), 'fixture', 'fixture-token', true)
    await Promise.all([state.flush(), origins.flush(), sharing.flush()])
    expect((await contents(statePath)).text).toBe(stateText)
    expect((await contents(originsPath)).text).toBe(originsText)
    expect((await contents(sharingPath)).text).toBe(sharingText)
    expect((await contents(vaultPath)).text).toBe(vaultText)
    expect((await readdir(dir)).filter((name) => name.includes('corrupt'))).toEqual([])
    expect(vault.snapshot().enabled).toBe(false)

    failing.clear()
    expect(await retryUnread()).toEqual([])
    expect(state.get().lastRunVersion).toBe('0.1.104')
    expect(state.get().skippedUpdate).toBe('0.1.99')
    expect(origins.origins('/p')).toEqual(['https://a.example'])
    expect(sharing.account()).toBeNull()
    expect(vault.snapshot().enabled).toBe(true)
    origins.add('/p', 'https://b.example')
    await Promise.all([state.flush(), origins.flush()])
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({
      lastRunVersion: '0.1.104',
      skippedUpdate: '0.1.99',
    })
    expect(JSON.parse(await readFile(originsPath, 'utf8')).projects['/p']).toHaveLength(2)
  })

  it('merges held AppStateStore updates and rolloutSeed over reloaded disk state and persists them after release (#12474)', async () => {
    const statePath = join(dir, 'app-state.json')
    await writeFile(
      statePath,
      JSON.stringify({
        version: 1,
        lastRunVersion: '0.1.100',
        dismissedUpdate: null,
        skippedUpdate: '0.1.98',
        windowsPinnedAppId: 'kettu.pinned.id',
        askedClients: ['client-disk'],
        lastSignedOut: { reason: 'expired', at: 1_700_000_000_000 },
        rolloutSeed: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
      'utf8',
    )
    const beforeText = await readFile(statePath, 'utf8')
    failing.set(statePath, Infinity)

    const store = await AppStateStore.load(dir)
    const heldSeed = store.get().rolloutSeed
    expect(heldSeed).toMatch(/^[0-9a-f]{32}$/)
    expect(heldSeed).not.toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')

    store.update({
      dismissedUpdate: '0.1.110',
      notifiedUpdate: '0.1.110',
      askedClients: ['client-held'],
      lastSignedOut: null,
    })
    await store.flush()
    expect((await contents(statePath)).text).toBe(beforeText)

    // Still unreadable: retry keeps held updates intact and writes nothing to disk.
    expect(await retryUnread()).toEqual(['app-state.json'])
    expect(store.get().dismissedUpdate).toBe('0.1.110')
    expect(store.get().rolloutSeed).toBe(heldSeed)
    expect((await contents(statePath)).text).toBe(beforeText)

    // Readable again: held fields and rolloutSeed win over disk, unmutated disk fields return,
    // and persistence is scheduled after writer.release().
    failing.clear()
    expect(await retryUnread()).toEqual([])
    expect(store.get()).toMatchObject({
      lastRunVersion: '0.1.100',
      skippedUpdate: '0.1.98',
      windowsPinnedAppId: 'kettu.pinned.id',
      dismissedUpdate: '0.1.110',
      notifiedUpdate: '0.1.110',
      askedClients: ['client-disk', 'client-held'],
      lastSignedOut: null,
      rolloutSeed: heldSeed,
    })

    await store.flush()
    const persisted = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>
    expect(persisted).toMatchObject({
      lastRunVersion: '0.1.100',
      skippedUpdate: '0.1.98',
      windowsPinnedAppId: 'kettu.pinned.id',
      dismissedUpdate: '0.1.110',
      notifiedUpdate: '0.1.110',
      askedClients: ['client-disk', 'client-held'],
      lastSignedOut: null,
      rolloutSeed: heldSeed,
    })
  })

  it('persists held AppStateStore updates when app-state.json had null rolloutSeed or disappears before retry (#12474)', async () => {
    const statePath = join(dir, 'app-state.json')
    await writeFile(
      statePath,
      JSON.stringify({
        version: 1,
        lastRunVersion: '0.1.95',
        dismissedUpdate: null,
        rolloutSeed: null,
      }),
      'utf8',
    )
    failing.set(statePath, Infinity)

    const store = await AppStateStore.load(dir)
    const heldSeed = store.get().rolloutSeed
    expect(heldSeed).toMatch(/^[0-9a-f]{32}$/)
    store.update({ dismissedUpdate: '0.1.111' })

    // Remove the file before retry so holdUnread takes the missing-file release path.
    failing.clear()
    await rm(statePath)
    expect(await retryUnread()).toEqual([])
    expect(store.get().dismissedUpdate).toBe('0.1.111')
    expect(store.get().rolloutSeed).toBe(heldSeed)

    await store.flush()
    const persisted = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>
    expect(persisted).toMatchObject({
      dismissedUpdate: '0.1.111',
      rolloutSeed: heldSeed,
    })
  })

  it('are not replaced by a new key or sign-in', async () => {
    const paths = ['identity.json', 'relay-key.json', 'relay-access-key.json'].map((name) =>
      join(dir, 'remote', name),
    )
    await loadIdentity(dir, cipher)
    await loadRelayKey(dir, cipher)
    const made = (await readdir(join(dir, 'remote'))).map((name) => join(dir, 'remote', name))
    const texts = await Promise.all(made.map((path) => readFile(path, 'utf8')))
    for (const path of [...paths, ...made]) failing.set(path, Infinity)
    const account = accountFile(dir)
    const accountText = await unreadable(account, { version: 1 })
    const keys = new FileSyncKeyStore(join(dir, 'sync'))
    await keys.saveKey('account', new Uint8Array(32).fill(1))
    const [keyName] = await readdir(join(dir, 'sync'))
    failing.set(join(dir, 'sync', keyName!), Infinity)
    await writeFile(paths[2]!, '{}')

    await Promise.all(
      [
        () => loadIdentity(dir, cipher),
        () => loadRelayKey(dir, cipher),
        () => loadAccessKeys(dir, cipher),
        () => readAccount(account, () => {}),
        () => keys.loadKey('account'),
      ].map((load) => expect(load()).rejects.toBeInstanceOf(UnreadFileError)),
    )
    failing.clear()
    expect(await Promise.all(made.map((path) => readFile(path, 'utf8')))).toEqual(texts)
    expect(await readFile(account, 'utf8')).toBe(accountText)
    expect((await keys.loadKey('account'))?.masterKey).toEqual(new Uint8Array(32).fill(1))
    const names = await readdir(dir, { recursive: true })
    expect(names.filter((name) => name.includes('corrupt'))).toEqual([])
  })

  it('keep this installation known by the same id', async () => {
    const id = await loadAccountDeviceId(dir)
    vi.resetModules()
    const fresh = await import('./account/store')
    const path = fresh.accountDeviceIdFile(dir)
    failing.set(path, Infinity)
    await expect(fresh.loadAccountDeviceId(dir)).rejects.toThrow('Could not read')
    failing.clear()
    expect(await fresh.loadAccountDeviceId(dir)).toBe(id)
  })

  it('leaves the keys of MCP servers the stand-in settings do not name', async () => {
    const file = marketKeysFile(dir)
    const text = JSON.stringify({
      version: 1,
      encrypted: false,
      values: { server: { TOKEN: 'fixture' } },
    })
    await writeFile(file, text)
    const keys = await MarketKeys.load({
      file,
      cipher,
      plainTextAllowed: true,
      servers: () => null,
      changed: () => {},
      log,
    })
    await keys.flush()
    expect(keys.state()).toEqual({ server: ['TOKEN'] })
    expect(await readFile(file, 'utf8')).toContain('fixture')
  })
})

describe('a file that has to stay as it is', () => {
  it('keeps the access keys a newer version saved', async () => {
    const path = join(dir, 'remote', 'relay-access-key.json')
    const text = JSON.stringify({ version: 3, keys: ['sealed'], encrypted: true, plainText: false })
    await mkdir(dirname(path))
    await writeFile(path, text)
    await expect(loadAccessKeys(dir, cipher)).rejects.toThrow('from a newer version')
    const store = await OwnRelayAccessKeysStore.load(dir, cipher)
    expect(store.isUnreadable()).toBe(true)
    for (const change of [
      () => store.readForSync(),
      () => store.set('default', 'krk_relay_alpha_key_0123456789ab'),
      () => store.delete('default'),
    ]) {
      await expect(change()).rejects.toThrow('from a newer version')
    }
    expect(await contents(path)).toEqual({ text, beside: ['relay-access-key.json'] })
  })

  it.each([
    ['of a newer version', '{"version":4,"account":"kept another way","published":{}}', false],
    ['that is invalid and cannot be moved', '{"version":3,', true],
  ])('keeps a published-artifacts.json %s', async (_, text, unmovable) => {
    const path = join(dir, 'published-artifacts.json')
    await writeFile(path, text)
    if (unmovable) stuck.add(path)
    const sharing = await SharingStore.load(dir, {
      encrypt: async (token) => token,
      decrypt: async (token) => token,
    })
    // Sync stops for it, as the account it does not show would look removed.
    expect(unreadFiles()).toEqual(['published-artifacts.json'])
    expect(await retryUnread()).toEqual(['published-artifacts.json'])
    await sharing.connect('0'.repeat(32), 'fixture', 'fixture-token', true)
    await sharing.flush()
    expect(await contents(path)).toEqual({ text, beside: ['published-artifacts.json'] })
  })
})

describe('instances/registry.json that could not be read', () => {
  const origin = 'https://yuyu.corp.example'
  const corpId = '11111111-1111-4111-8111-111111111111'
  const corp: SavedInstanceRecord = {
    id: corpId,
    storageKey: instanceStorageKey(origin, corpId),
    origin,
    name: 'Corp Server',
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
  }
  const realCipher: IdentityCipher = {
    available: async () => true,
    plainText: () => false,
    encrypt: async (text) => Buffer.from(text, 'utf8'),
    decrypt: async (data) => ({ result: data.toString('utf8'), shouldReEncrypt: false }),
  }

  it('keeps registry.json byte-for-byte intact, refuses writes, and restores list/account/sign-in on retry', async () => {
    await writeInstanceRegistry(dir, {
      version: 1,
      activeInstanceId: corpId,
      instances: [corp],
    })
    await writeInstanceAccountMeta(dir, corp.storageKey, {
      version: 1,
      instanceId: corpId,
      origin,
      accountId: 'acct-1',
      instanceAdmin: true,
      name: 'Ada',
      email: 'ada@corp.example',
      signedInAt: 1000,
    })
    const sessions = new SessionStore({ userDataPath: dir, cipher: realCipher, log })
    expect(
      await sessions.save(corp, {
        accountId: 'acct-1',
        seed: new Uint8Array(32).fill(7),
        refreshToken: 'rt-saved',
        endsAt: Date.now() + 3_600_000,
      }),
    ).toBe(true)

    const regPath = registryFilePath(dir)
    const original = await readFile(regPath, 'utf8')
    failing.set(regPath, Infinity)

    await expect(readInstanceRegistry(dir)).rejects.toBeInstanceOf(UnreadFileError)
    expect(await contents(regPath)).toEqual({
      text: original,
      beside: [corp.storageKey, 'registry.json'].sort(),
    })

    const snapshots: Array<ReturnType<InstanceManager['snapshot']>> = []
    const manager = await InstanceManager.load({
      userDataPath: dir,
      clientVersion: '0.3.0',
      officialAccountOrigin: 'https://code.anzhiyu.com',
      openBrowser: async () => {},
      bringToFront: () => {},
      failureText: () => 'failed',
      cipher: realCipher,
      changed: (snap) => snapshots.push(snap),
      createFetch: () => async () =>
        new Response(
          JSON.stringify({
            access_token: 'access-1',
            expires_in: 600,
            refresh_token: 'rt-next',
            session_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      log,
    })
    try {
      expect(manager.snapshot().instances).toEqual([])
      expect(manager.snapshot().activeInstanceId).toBe(OFFICIAL_INSTANCE_ID)
      expect(unreadFiles()).toContain('registry.json')

      // Fail-closed while registry.json is temporarily unreadable: all online/public surfaces off.
      expect(manager.effectivePolicy()).toMatchObject({
        blockedReason: 'registry-unreadable',
        managedLocked: false,
        allowPersonalSpace: false,
        allowPublicEgress: false,
        allowPublicUpdates: false,
        allowOfficialMarketplace: false,
        allowOfficialRelay: false,
        allowCloudSync: false,
        allowPublicSharing: false,
        allowExternalAvatars: false,
        allowSiteIcons: false,
        allowNativePluginDownloads: false,
        allowedModelEndpoints: [],
        allowedGitHosts: [],
      })
      expect(manager.isPrivateInstanceActive()).toBe(true)
      expect(manager.egressState().allowPublicEgress).toBe(false)
      expect(manager.allowsPersonalSpace()).toBe(false)
      expect(manager.allowsOfficialCloud()).toBe(false)
      expect(manager.allowsOfficialRelay()).toBe(false)
      expect(manager.allowsOwnRelayProbes()).toBe(false)
      expect(manager.allowsPublicUpdates()).toBe(false)
      expect(manager.allowsOfficialMarketplace()).toBe(false)
      expect(manager.allowsExternalAvatars()).toBe(false)
      expect(manager.allowsSiteIcons()).toBe(false)
      expect(manager.allowsNativePluginDownloads()).toBe(false)
      expect(manager.isExternalLinkAllowed('https://code.anzhiyu.com')).toBe(false)

      // Refuses switching/overwriting while unreadable, keeping registry.json byte-for-byte intact.
      expect(await manager.switchInstance(OFFICIAL_INSTANCE_ID)).toEqual({
        ok: false,
        code: 'personal-space-disabled',
        reason: 'registry-unreadable',
      })
      expect(await contents(regPath)).toEqual({
        text: original,
        beside: [corp.storageKey, 'registry.json'].sort(),
      })

      failing.clear()
      expect(await retryUnread()).toEqual([])
      expect(manager.snapshot().instances.map((item) => item.id)).toEqual([corpId])
      expect(manager.snapshot().activeInstanceId).toBe(corpId)
      expect(manager.snapshot().accounts[corpId]?.account?.id).toBe('acct-1')
      expect(manager.snapshot().accounts[corpId]?.state).toBe('signed-in')
      expect(manager.effectivePolicy().blockedReason).toBeNull()
      expect(manager.allowsPersonalSpace()).toBe(true)
      expect(manager.allowsOfficialCloud()).toBe(false) // still on internal company server
      expect(snapshots.some((snap) => snap.instances.some((item) => item.id === corpId))).toBe(true)

      // Once recovered, switching back to personal space persists and restores full personal access.
      const switched = await manager.switchInstance(OFFICIAL_INSTANCE_ID)
      expect(switched.ok).toBe(true)
      expect(manager.effectivePolicy().blockedReason).toBeNull()
      expect(manager.egressState().allowPublicEgress).toBe(true)
      expect(manager.allowsOfficialCloud()).toBe(true)
      expect(manager.allowsOwnRelayProbes()).toBe(true)
      expect(manager.allowsPublicUpdates()).toBe(true)
      expect(manager.allowsOfficialMarketplace()).toBe(true)
    } finally {
      manager.stop()
    }
  })

  it('keeps personal users without registry.json fully open', async () => {
    const manager = await InstanceManager.load({
      userDataPath: dir,
      clientVersion: '0.3.0',
      officialAccountOrigin: 'https://code.anzhiyu.com',
      openBrowser: async () => {},
      bringToFront: () => {},
      failureText: () => 'failed',
      changed: () => {},
      log,
    })
    try {
      expect(manager.effectivePolicy().blockedReason).toBeNull()
      expect(manager.isPrivateInstanceActive()).toBe(false)
      expect(manager.egressState().allowPublicEgress).toBe(true)
      expect(manager.allowsPersonalSpace()).toBe(true)
      expect(manager.allowsOfficialCloud()).toBe(true)
      expect(manager.allowsOfficialRelay()).toBe(true)
      expect(manager.allowsOwnRelayProbes()).toBe(true)
      expect(manager.allowsPublicUpdates()).toBe(true)
      expect(manager.allowsOfficialMarketplace()).toBe(true)
    } finally {
      manager.stop()
    }
  })

  it('still quarantines a genuinely corrupt registry.json', async () => {
    const regPath = registryFilePath(dir)
    await mkdir(dirname(regPath), { recursive: true })
    await writeFile(regPath, '{corrupt')
    const registry = await readInstanceRegistry(dir)
    expect(registry.instances).toEqual([])
    const beside = await readdir(dirname(regPath))
    expect(beside.some((name) => name.startsWith('registry.corrupt-'))).toBe(true)
  })
})

describe('teams repo-bindings.json that could not be read', () => {
  const storageKey = 'a'.repeat(32)
  const accountId = '11111111-1111-4111-8111-111111111111'
  const teamId = '22222222-2222-4222-8222-222222222222'
  const projectA = '55555555-5555-4555-8555-555555555555'
  const projectB = '66666666-6666-4666-8666-666666666666'

  it('leaves repo-bindings.json intact on failed read, blocks writes, and restores once readable', async () => {
    const saved = {
      [projectA]: {
        projectId: projectA,
        repoId: '77777777-7777-4777-8777-777777777777',
        localPath: '/tmp/repo-a',
        remoteName: 'origin',
        detectedRemoteUrl: 'https://git.corp.example/a.git',
        detectedBranch: 'main',
        baselineCommit: null,
        status: 'bound' as const,
        checkedAt: 1000,
      },
      [projectB]: {
        projectId: projectB,
        repoId: '88888888-8888-4888-8888-888888888888',
        localPath: '/tmp/repo-b',
        remoteName: 'origin',
        detectedRemoteUrl: 'https://git.corp.example/b.git',
        detectedBranch: 'main',
        baselineCommit: null,
        status: 'bound' as const,
        checkedAt: 1000,
      },
    }
    await writeTeamRepoBindings(dir, storageKey, accountId, teamId, saved)
    const teamFolder = teamDirPath(dir, storageKey, accountId, teamId)
    const file = join(teamFolder, 'repo-bindings.json')
    const original = await readFile(file, 'utf8')
    failing.set(file, Infinity)

    await expect(readTeamRepoBindings(dir, storageKey, accountId, teamId)).rejects.toBeInstanceOf(
      TeamFileUnreadableError,
    )
    expect(await contents(file)).toEqual({ text: original, beside: ['repo-bindings.json'] })

    // Write path (unbindLocalRepoFolder) must stop with an error instead of overwriting other bindings.
    const teamManager = new TeamManager({
      userDataPath: dir,
      cipher,
      resolveTransport: async () => ({
        instanceId: 'corp-1',
        storageKey,
        origin: 'https://yuyu.corp.example',
        name: 'Corp Server',
        mode: 'self-hosted' as const,
        accountId,
        accountName: 'Ada',
        instanceAdmin: false,
        bearer: 'tok',
        fetcher: async () =>
          new Response(JSON.stringify({ teams: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        instanceUuid: 'corp-1',
        egress: 'internal',
        recovery: 'members-only',
        receiptPk: 'a'.repeat(64),
        receiptVerifyKeys: ['a'.repeat(64)],
      }),
      readReceiptKeys: async () => ({
        receiptPk: 'a'.repeat(64),
        receiptVerifyKeys: ['a'.repeat(64)],
      }),
      listAccounts: () => [
        {
          instanceId: 'corp-1',
          storageKey,
          origin: 'https://yuyu.corp.example',
          name: 'Corp Server',
          mode: 'self-hosted' as const,
          accountId,
          access: 'open' as const,
        },
      ],
      changed: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
    })
    await teamManager.syncAllTeams()
    await expect(teamManager.unbindLocalRepoFolder(teamId, projectA)).rejects.toBeInstanceOf(
      TeamFileUnreadableError,
    )
    expect(await contents(file)).toEqual({ text: original, beside: ['repo-bindings.json'] })

    failing.clear()
    expect(await readTeamRepoBindings(dir, storageKey, accountId, teamId)).toEqual(saved)
  })

  it('still quarantines a genuinely corrupt repo-bindings.json', async () => {
    const teamFolder = teamDirPath(dir, storageKey, accountId, teamId)
    const file = join(teamFolder, 'repo-bindings.json')
    await mkdir(teamFolder, { recursive: true })
    await writeFile(file, '{broken')
    expect(await readTeamRepoBindings(dir, storageKey, accountId, teamId)).toEqual({})
    const beside = await readdir(teamFolder)
    expect(beside.some((name) => name.startsWith('repo-bindings.corrupt-'))).toBe(true)
  })
})

describe('outbound device key recovery', () => {
  async function setup() {
    let locked = false
    const secure: IdentityCipher = {
      ...cipher,
      available: async () => true,
      plainText: () => false,
      decrypt: async (data) => {
        if (locked && data.toString() === original.privateKey) throw new Error('locked')
        return cipher.decrypt(data)
      },
    }
    const original = await loadDeviceKey(dir, secure)
    const path = join(dir, 'remote', 'device-key.json')
    const saved = await readFile(path, 'utf8')
    locked = true
    const failure = await loadDeviceKey(dir, secure).catch((error: unknown) => error)
    if (!(failure instanceof DeviceKeyDecryptionError))
      throw new Error('Expected decryption failure')
    return { secure, original, path, saved, failure, unlock: () => (locked = false) }
  }

  it('reuses the unlocked key without rewriting or creating files on retry', async () => {
    const { secure, original, path, saved, unlock } = await setup()
    unlock()
    const encrypt = vi.fn(secure.encrypt)
    const retry = {
      ...secure,
      encrypt,
      decrypt: async () => ({ result: original.privateKey, shouldReEncrypt: true }),
    }
    expect(await loadDeviceKey(dir, retry, true)).toEqual(original)
    expect(encrypt).not.toHaveBeenCalled()
    expect(await contents(path)).toEqual({ text: saved, beside: ['device-key.json'] })
  })

  it.each(['', '{', '{}'])(
    'quarantines a damaged desktop device key on startup (%j)',
    async (text) => {
      const path = join(dir, 'remote', 'device-key.json')
      await mkdir(dirname(path))
      await writeFile(path, text)
      const secure = { ...cipher, available: async () => true, plainText: () => false }
      const key = await loadDeviceKey(dir, secure)
      expect(key.plainText).toBe(false)
      expect(Buffer.from(key.privateKey, 'base64')).toHaveLength(32)
      expect(await loadDeviceKey(dir, secure)).toEqual(key)
      const beside = await readdir(dirname(path))
      const copy = beside.find((name) => /^device-key\.corrupt-\d+\.json$/.test(name))
      expect(copy).toBeDefined()
      expect(await readFile(join(dirname(path), copy!), 'utf8')).toBe(text)
    },
  )

  it('preserves a directory, read failure or future desktop device key on startup', async () => {
    const path = join(dir, 'remote', 'device-key.json')
    await mkdir(path, { recursive: true })
    await expect(loadDeviceKey(dir, cipher)).rejects.toBeInstanceOf(UnreadFileError)
    expect(await readdir(path)).toEqual([])
    await rm(path, { recursive: true })
    const text = await unreadable(path, { version: 2 })
    await expect(loadDeviceKey(dir, cipher)).rejects.toBeInstanceOf(UnreadFileError)
    failing.clear()
    await expect(loadDeviceKey(dir, cipher)).rejects.toThrow('newer version')
    expect(await contents(path)).toEqual({ text, beside: ['device-key.json'] })
  })

  it('never quarantines malformed files or offers a reset on retry', async () => {
    const { secure, path, saved, failure } = await setup()
    for (const text of [
      '',
      '{',
      '{}',
      JSON.stringify({ ...JSON.parse(saved), privateKey: '!' }),
      JSON.stringify({ ...JSON.parse(saved), privateKey: Buffer.from('bad').toString('base64') }),
      JSON.stringify({ ...JSON.parse(saved), version: 2 }),
    ]) {
      await writeFile(path, text)
      const error = await loadDeviceKey(dir, secure, true).catch((reason: unknown) => reason)
      expect(error).toBeInstanceOf(Error)
      expect(error).not.toBeInstanceOf(DeviceKeyDecryptionError)
      await expect(resetDeviceKey(dir, secure, failure, () => true)).rejects.toThrow()
      expect(await contents(path)).toEqual({ text, beside: ['device-key.json'] })
    }
  })

  it('keeps the old file on unlock, stale approval, unsafe storage or failed rename', async () => {
    const { secure, path, saved, failure, unlock } = await setup()
    const reset = (overrides: Partial<IdentityCipher> = {}, active = true) =>
      resetDeviceKey(dir, { ...secure, ...overrides }, failure, () => active)
    for (const overrides of [
      { available: async () => false },
      { plainText: () => true },
      { encrypt: async () => Promise.reject(new Error('locked')) },
      { decrypt: async () => Promise.reject(new Error('locked')) },
    ]) {
      await expect(reset(overrides)).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(saved)
    }
    await expect(reset({}, false)).rejects.toThrow()
    stuck.add(path)
    await expect(reset()).rejects.toThrow()
    stuck.clear()
    expect(await readFile(path, 'utf8')).toBe(saved)
    unlock()
    await expect(reset()).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(saved)
    const changed = JSON.stringify({ ...JSON.parse(saved), privateKey: 'Y2hhbmdlZA==' })
    await writeFile(path, changed)
    await expect(reset()).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(changed)
  })

  it('keeps a file restored while the system is trying to decrypt the old key', async () => {
    const { secure, path, saved, failure, original } = await setup()
    const replacement = Buffer.alloc(32, 7).toString('base64')
    const restored = JSON.stringify({
      ...JSON.parse(saved),
      privateKey: (await secure.encrypt(replacement)).toString('base64'),
    })
    const slow: IdentityCipher = {
      ...secure,
      decrypt: async (data) => {
        if (data.toString() === original.privateKey) await writeFile(path, restored)
        return secure.decrypt(data)
      },
    }
    await expect(resetDeviceKey(dir, slow, failure, () => true).then(() => true)).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(restored)
    expect((await loadDeviceKey(dir, secure, true)).privateKey).toBe(replacement)
  })

  it('never replaces an unreadable, missing, malformed or future file on retry', async () => {
    const { secure, path, saved, failure } = await setup()
    failing.set(path, Infinity)
    await expect(loadDeviceKey(dir, secure, true)).rejects.toBeInstanceOf(UnreadFileError)
    failing.clear()
    expect(await readFile(path, 'utf8')).toBe(saved)
    for (const text of ['{', JSON.stringify({ ...JSON.parse(saved), version: 2 })]) {
      await writeFile(path, text)
      await expect(loadDeviceKey(dir, secure, true)).rejects.toThrow()
      await expect(resetDeviceKey(dir, secure, failure, () => true)).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(text)
    }
    await rm(path)
    await expect(loadDeviceKey(dir, secure, true)).rejects.toThrow()
    expect(await readdir(dirname(path))).toEqual([])
  })

  it('replaces only the approved outbound key once and reads it after restart', async () => {
    const { secure, original, path, failure } = await setup()
    await loadIdentity(dir, secure)
    await loadRelayKey(dir, secure)
    for (const name of ['devices.json', 'hosts.json', 'relay-access-key.json']) {
      await writeFile(join(dirname(path), name), 'preserved')
    }
    const others = async () => {
      const names = (await readdir(dirname(path)))
        .sort()
        .filter((name) => name !== 'device-key.json')
      return Promise.all(names.map((name) => readFile(join(dirname(path), name), 'utf8')))
    }
    const before = await others()
    const reset = () => resetDeviceKey(dir, secure, failure, () => true)
    const results = await Promise.allSettled([reset(), reset()])
    const kept = await loadDeviceKey(dir, secure)
    expect(results.filter((result) => result.status === 'fulfilled')).toEqual([
      { status: 'fulfilled', value: kept },
    ])
    expect(kept.privateKey === original.privateKey).toBe(false)
    expect(kept.plainText).toBe(false)
    expect(await others()).toEqual(before)
  })
})
