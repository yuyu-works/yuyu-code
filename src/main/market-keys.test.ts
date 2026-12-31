import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketServer, McpValue } from '@shared/marketplace'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { mcpProjectsEdit } from '@shared/mcp-server-edit'
import { heldKeys, mcpTargetOf } from '@shared/yuyu/mcp-key-targets'
import { parseMarketKeys } from '../agent-host/marketplace/servers'
import { ProviderLibrary } from '../agent-host/providers/library'
import type { Logger } from './log'
import {
  MarketKeys,
  MarketKeysError,
  marketKeysFile,
  MOVE_NOTICE_MS,
  UNINSTALL_HOLD_MS,
  type MarketKeysPush,
} from './market-keys'
import { t } from './i18n'
import { settingsWithKeyVersions } from './market-key-version'
import { SettingsStore } from './settings'
import { applyRemoteSettingsChange, applySettingsChange } from './settings-call'
import { mergeSettings, validateSettingsPatch } from './settings-schema'
import { applyIsolatedSettingsPatch } from './sync/settings-apply'
import { rememberFiles } from './sync/synced-files'
import type { IdentityCipher } from './remote-identity'
import { desktopCipher } from './secret-storage'
import { blockFileWrites, clearBlockedFileWrites } from './testing/block-write'

const TOKEN = 'ghp_0123456789abcdefSECRET'
const GITHUB = 'https://api.githubcopilot.com\nX-Client: kettu'

const github: MarketServer = {
  id: 'io.github.github/github-mcp-server',
  name: 'github',
  title: 'GitHub',
  source: 'registry',
  version: '1.2.0',
  spec: {
    type: 'http',
    transport: 'streamable-http',
    url: 'https://api.githubcopilot.com/mcp/',
    headers: [
      { name: 'X-Client', value: 'kettu' },
      { name: 'Authorization', input: true, secret: true, required: true },
    ],
  },
  agents: 'all',
  on: true,
}

const linear: MarketServer = {
  id: 'app.linear/linear',
  name: 'linear',
  title: 'Linear',
  source: 'registry',
  version: '1.0.0',
  spec: {
    type: 'http',
    transport: 'streamable-http',
    url: 'https://mcp.linear.app/mcp',
    headers: [],
    oauth: { flow: 'browser' },
  },
  agents: 'all',
  on: true,
}

const SIGN_IN = JSON.stringify({
  tokens: { access_token: 'at-SECRET-linear', refresh_token: 'rt-SECRET-linear' },
  client: { client_id: 'kettu-client' },
})

const notes: MarketServer = {
  id: 'manual:0f8fad5b-d9cb-469f-a165-70867728950e',
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@example/notes-mcp'],
    env: [
      { name: 'NOTES_TOKEN', input: true, secret: true, required: true },
      { name: 'NOTES_DIR', input: true, secret: false, required: false },
    ],
  },
  agents: ['codex'],
  on: true,
}

// Flips every byte, so the file never shows a value as it was given.
const flip = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))

function cipher(available = true): IdentityCipher {
  return {
    available: async () => available,
    encrypt: async (text) => flip(Buffer.from(text, 'utf8')),
    decrypt: async (encrypted) => ({
      result: flip(encrypted).toString('utf8'),
      shouldReEncrypt: false,
    }),
    plainText: () => false,
  }
}

const NO_ENCRYPTION: IdentityCipher = {
  available: async () => false,
  encrypt: () => Promise.reject(new Error('no encryption')),
  decrypt: () => Promise.reject(new Error('no encryption')),
  plainText: () => true,
}

const silent: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

let dir: string
let servers: MarketServer[]
let pushed: MarketKeysPush[]
let loaded: MarketKeys[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kettu-market-keys-'))
  servers = [github, notes, linear]
  pushed = []
  loaded = []
})

afterEach(async () => {
  // Loading drops the keys of servers that are gone, which writes the file in the background.
  await Promise.all(loaded.map((keys) => keys.flush()))
  await rm(dir, { recursive: true, force: true })
})

async function load(
  options: {
    cipher?: IdentityCipher
    plainTextAllowed?: boolean
    now?: () => number
    maxSealedChars?: number
  } = {},
): Promise<MarketKeys> {
  const keys = await MarketKeys.load({
    file: marketKeysFile(dir),
    cipher: options.cipher ?? cipher(),
    plainTextAllowed: options.plainTextAllowed ?? false,
    servers: () => servers,
    changed: (contents) => pushed.push(contents),
    log: silent,
    maxSealedChars: options.maxSealedChars,
    ...(options.now ? { now: options.now } : {}),
  })
  loaded.push(keys)
  return keys
}

const fileText = (): Promise<string> => readFile(marketKeysFile(dir), 'utf8')

describe('the sealed key store size limit', () => {
  const seal = (value: unknown) => flip(Buffer.from(JSON.stringify(value))).toString('base64')

  async function seed() {
    const keys = await load()
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'local' } })
    await keys.setOAuth(linear.id, SIGN_IN)
    const local = keys.contentsForHost()
    await keys.applySyncSecrets({
      mcpValues: { [notes.id]: { NOTES_TOKEN: 'local', EXTRA: 'waiting' } },
      mcpTargets: { [notes.id]: { EXTRA: [mcpTargetOf(notes)] } },
      mcpOauth: { absent: SIGN_IN },
    })
    return { local, all: keys.contentsForHost() }
  }

  it('drops only waiting inputs and sign-ins when upgrading a full legacy file', async () => {
    const { local, all } = await seed()
    const contents = seal(all)
    const limit = contents.length
    const file = marketKeysFile(dir)
    await writeFile(file, JSON.stringify({ version: 3, encrypted: true, contents }))
    const upgraded = await load({ maxSealedChars: limit })
    await upgraded.flush()
    expect(upgraded.contentsForHost()).toEqual(local)
    const saved = await fileText()
    expect(JSON.parse(saved).contents).toBe(seal({ ...local, early: {} }))
    for (let i = 0; i < 2; i++) {
      const again = await load({ maxSealedChars: limit })
      await again.flush()
      expect(again.contentsForHost()).toEqual(local)
      expect(await fileText()).toBe(saved)
    }
  })

  it('keeps a full legacy file intact while the server list is unreadable', async () => {
    const { local } = await seed()
    const contents = seal(local)
    const original = JSON.stringify({ version: 3, encrypted: true, contents })
    const file = marketKeysFile(dir)
    await writeFile(file, original)
    const error = vi.fn()
    const keys = await MarketKeys.load({
      file,
      cipher: cipher(),
      plainTextAllowed: false,
      servers: () => null,
      changed: () => {},
      log: { ...silent, error },
      maxSealedChars: contents.length,
    })
    await keys.flush()
    expect(error).toHaveBeenCalledWith(expect.any(String), expect.any(MarketKeysError))
    expect(await fileText()).toBe(original)
    expect(keys.contentsForHost()).toEqual(local)
  })

  it('leaves the original readable file and memory intact if local values alone exceed the limit', async () => {
    const { all } = await seed()
    const original = await fileText()
    const maxSealedChars = JSON.parse(original).contents.length
    const keys = await load({ maxSealedChars })
    await expect(
      keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'x'.repeat(1024) } }),
    ).rejects.toBeInstanceOf(MarketKeysError)
    expect(await fileText()).toBe(original)
    expect(keys.contentsForHost()).toEqual(all)
    const again = await load({ maxSealedChars })
    await again.flush()
    expect(again.contentsForHost()).toEqual(all)
  })

  it('keeps the same encoded contents at the exact limit', async () => {
    const { all } = await seed()
    const expected = seal({ ...all, early: { [notes.id]: ['EXTRA'], absent: [''] } })
    expect(JSON.parse(await fileText()).contents).toBe(expected)
    const keys = await load({ maxSealedChars: expected.length })
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'local' } })
    expect(JSON.parse(await fileText()).contents).toBe(expected)
    expect(keys.contentsForHost()).toEqual(all)
  })
})

describe('the Marketplace key store', () => {
  it('keeps early sign-ins until declared and then lets them go on uninstall', async () => {
    servers = [notes]
    const keys = await load()
    await keys.applySyncSecrets({ mcpOauth: { [linear.id]: SIGN_IN } })
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'one' } })
    const again = await load()
    await again.flush()
    expect(again.contentsForHost().oauth[linear.id]).toBe(SIGN_IN)
    servers.push(linear)
    again.prune()
    await again.flush()
    servers = [notes]
    again.prune([linear])
    await again.flush()
    expect(again.contentsForHost().oauth).toEqual({})
  })

  it('makes room for a local value before discarding an entire early entry', async () => {
    const keys = await load()
    await keys.applySyncSecrets({
      mcpValues: {
        [notes.id]: Object.fromEntries(
          Array.from({ length: 64 }, (_, i) => ['OTHER_' + i, 'external']),
        ),
      },
    })
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'local' } })
    const again = await load()
    await again.flush()
    expect(again.values()[notes.id]?.NOTES_TOKEN).toBe('local')
    expect(Object.keys(again.values()[notes.id]!)).toHaveLength(64)
    expect(again.state()[notes.id]).toEqual(['NOTES_TOKEN'])
  })

  it('recognizes early values on upgrade and forgets them on a remote deletion', async () => {
    const keys = await load()
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'old' } })
    const raw = JSON.parse(await fileText())
    const contents = JSON.parse(flip(Buffer.from(raw.contents, 'base64')).toString())
    delete contents.early
    raw.contents = flip(Buffer.from(JSON.stringify(contents))).toString('base64')
    await writeFile(marketKeysFile(dir), JSON.stringify(raw))
    servers = []
    const again = await load()
    await again.flush()
    expect(again.values()[notes.id]?.NOTES_TOKEN).toBe('old')
    await again.applySyncSecrets({ mcpValues: { [notes.id]: null } })
    expect(again.values()).toEqual({})
  })

  it('keeps the backup key sealed, for good, once one is asked for', async () => {
    const keys = await load()
    expect(keys.contentsForHost().backupKey).toBeUndefined()
    await keys.ensureBackupKey()
    const made = keys.contentsForHost().backupKey!
    expect(Buffer.from(made, 'base64')).toHaveLength(32)
    expect(pushed.at(-1)?.backupKey).toBe(made)
    expect(await fileText()).not.toContain(made)
    await keys.ensureBackupKey()
    const again = await load()
    expect(again.contentsForHost().backupKey).toBe(made)
  })

  it('keeps values encrypted and reads them back', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: `Bearer ${TOKEN}` } })
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'n0tes', NOTES_DIR: '/tmp/n' } })
    expect(await fileText()).not.toContain(TOKEN)
    const again = await load()
    expect(again.values()).toEqual({
      [github.id]: { Authorization: `Bearer ${TOKEN}` },
      [notes.id]: { NOTES_TOKEN: 'n0tes', NOTES_DIR: '/tmp/n' },
    })
  })

  it('tells clients which inputs are set, never their values', async () => {
    const keys = await load()
    const state = await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    expect(state).toEqual({ [github.id]: ['Authorization'] })
    expect(JSON.stringify(keys.state())).not.toContain(TOKEN)
  })

  it('hands every change to the agent host', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    await keys.set({ serverId: github.id, values: { Authorization: null } })
    expect(pushed).toEqual([
      {
        values: { [github.id]: { Authorization: TOKEN } },
        keyTargets: { [github.id]: { Authorization: ['key', GITHUB] } },
        oauth: {},
        agentEnv: {},
        pluginSecrets: {},
      },
      { values: {}, oauth: {}, agentEnv: {}, pluginSecrets: {} },
    ])
    expect(keys.state()).toEqual({})
  })

  it.each([
    ['a patch that is no object', 'github'],
    ['an unknown field', { serverId: github.id, values: {}, extra: 1 }],
    ['values that are no object', { serverId: github.id, values: [TOKEN] }],
    ['a value that is no string', { serverId: github.id, values: { Authorization: 1 } }],
    ['a server not installed', { serverId: 'io.github.other/server', values: { A: 'x' } }],
    ['an input the spec does not declare', { serverId: github.id, values: { Cookie: 'x' } }],
    ['a fixed header', { serverId: github.id, values: { 'X-Client': 'other' } }],
    ['an empty value', { serverId: github.id, values: { Authorization: '' } }],
    ['a value over 8 KB', { serverId: github.id, values: { Authorization: 'a'.repeat(8193) } }],
    [
      'a header value with a line break',
      { serverId: github.id, values: { Authorization: 'a\nb' } },
    ],
    ['a value with a NUL', { serverId: notes.id, values: { NOTES_TOKEN: 'a\0b' } }],
  ])('rejects %s and keeps nothing', async (_, patch) => {
    const keys = await load()
    await expect(keys.set(patch)).rejects.toBeInstanceOf(MarketKeysError)
    expect(keys.state()).toEqual({})
    expect(pushed).toEqual([])
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it('takes a value of 8 KB, counted in bytes', async () => {
    const keys = await load()
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'a'.repeat(8192) } })
    await expect(
      keys.set({
        serverId: notes.id,
        values: { NOTES_TOKEN: String.fromCharCode(0xe9).repeat(4097) },
      }),
    ).rejects.toBeInstanceOf(MarketKeysError)
  })

  it('drops the keys of a server that is uninstalled', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'n0tes' } })
    servers = [notes]
    keys.prune()
    await keys.flush()
    expect(keys.values()).toEqual({ [notes.id]: { NOTES_TOKEN: 'n0tes' } })
    expect(pushed.at(-1)).toEqual({
      values: { [notes.id]: { NOTES_TOKEN: 'n0tes' } },
      keyTargets: { [notes.id]: { NOTES_TOKEN: ['key', mcpTargetOf(notes)] } },
      oauth: {},
      agentEnv: {},
      pluginSecrets: {},
    })
    expect((await load()).values()).toEqual({ [notes.id]: { NOTES_TOKEN: 'n0tes' } })
  })

  it('drops the value of an input the spec no longer declares', async () => {
    const keys = await load()
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'n0tes', NOTES_DIR: '/tmp/n' } })
    const spec = notes.spec as Extract<MarketServer['spec'], { type: 'stdio' }>
    servers = [github, { ...notes, spec: { ...spec, env: [spec.env[0]!] } }]
    keys.prune()
    await keys.flush()
    expect(keys.values()).toEqual({ [notes.id]: { NOTES_TOKEN: 'n0tes' } })
    // It could have told the command where to connect.
    expect(keys.state()).toEqual({ [notes.id]: [] })
  })

  it('removes the file once no key is left, and prunes on load', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    servers = []
    const again = await load()
    await again.flush()
    expect(again.values()).toEqual({})
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it.skipIf(process.platform === 'win32')('writes a file only the user can read', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    expect((await stat(marketKeysFile(dir))).mode & 0o777).toBe(0o600)
  })

  it('refuses to keep keys where the system cannot encrypt them', async () => {
    const keys = await load({ cipher: cipher(false) })
    await expect(
      keys.set({ serverId: github.id, values: { Authorization: TOKEN } }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(keys.state()).toEqual({})
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it.skipIf(process.platform === 'win32')(
    "keeps them in the user's file alone where that is allowed, as under the daemon",
    async () => {
      const keys = await load({ cipher: NO_ENCRYPTION, plainTextAllowed: true })
      await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
      expect((await stat(marketKeysFile(dir))).mode & 0o777).toBe(0o600)
      const again = await load({ cipher: NO_ENCRYPTION, plainTextAllowed: true })
      expect(again.values()).toEqual({ [github.id]: { Authorization: TOKEN } })
    },
  )

  it('moves an invalid file aside and starts with no keys', async () => {
    await writeFile(marketKeysFile(dir), '{"version":1,"encrypted":false,"values":[1]}')
    const keys = await load()
    expect(keys.values()).toEqual({})
    const names = await readdir(dir)
    expect(names.some((name) => name.startsWith('market-keys.corrupt-'))).toBe(true)
  })

  it('leaves a file from a newer version as it is and refuses to change it', async () => {
    const text = '{"version":4,"encrypted":true,"contents":"x"}'
    await writeFile(marketKeysFile(dir), text)
    const keys = await load()
    await expect(
      keys.set({ serverId: github.id, values: { Authorization: TOKEN } }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(await fileText()).toBe(text)
  })
})

describe('OAuth sign-ins in the key store', () => {
  const empty: MarketKeysPush = { values: {}, oauth: {}, agentEnv: {}, pluginSecrets: {} }

  it('keeps a sign-in encrypted beside the keys and reads it back', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    expect(await keys.setOAuth(linear.id, SIGN_IN)).toBe(true)
    const pushedLast: MarketKeysPush = {
      values: { [github.id]: { Authorization: TOKEN } },
      keyTargets: { [github.id]: { Authorization: ['key', GITHUB] } },
      oauth: { [linear.id]: SIGN_IN },
      agentEnv: {},
      pluginSecrets: {},
    }
    expect(pushed.at(-1)).toEqual(pushedLast)
    expect(await fileText()).not.toContain('SECRET')
    expect((await load()).contentsForHost()).toEqual(pushedLast)
  })

  it('never tells a client anything of a sign-in', async () => {
    const keys = await load()
    await keys.setOAuth(linear.id, SIGN_IN)
    expect(keys.state()).toEqual({})
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    expect(keys.state()).toEqual({ [github.id]: ['Authorization'] })
    expect(JSON.stringify(keys.state())).not.toContain('SECRET')
  })

  it.each([
    ['a server not installed', 'app.example/other', SIGN_IN],
    ['a remote server without OAuth', github.id, SIGN_IN],
    ['a local server', notes.id, SIGN_IN],
    ['a server id that is no string', 7, SIGN_IN],
    ['a sign-in that is not JSON', linear.id, 'access_token=x'],
    ['an empty sign-in', linear.id, ''],
    ['a sign-in that is no string', linear.id, { access_token: 'x' }],
    ['a sign-in over 64 KB', linear.id, JSON.stringify('a'.repeat(64 * 1024))],
  ])('refuses %s, keeps nothing and sends the host what it holds', async (_, id, state) => {
    const keys = await load()
    expect(await keys.setOAuth(id, state)).toBe(false)
    expect(keys.contentsForHost()).toEqual(empty)
    expect(pushed).toEqual([empty])
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it('clears a sign-in with null', async () => {
    const keys = await load()
    await keys.setOAuth(linear.id, SIGN_IN)
    expect(await keys.setOAuth(linear.id, null)).toBe(true)
    expect(pushed.at(-1)).toEqual(empty)
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it('refuses to keep a sign-in where the system cannot encrypt it', async () => {
    const keys = await load({ cipher: cipher(false) })
    expect(await keys.setOAuth(linear.id, SIGN_IN)).toBe(false)
    expect(pushed).toEqual([empty])
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it('drops the sign-in of a server that is uninstalled', async () => {
    const keys = await load()
    await keys.setOAuth(linear.id, SIGN_IN)
    servers = [github, notes]
    keys.prune()
    await keys.flush()
    expect(keys.contentsForHost()).toEqual(empty)
    expect(pushed.at(-1)).toEqual(empty)
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it('holds the keys and sign-in of an uninstalled server in memory, for Undo to bring back', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    await keys.setOAuth(linear.id, SIGN_IN)
    servers = [notes]
    keys.prune()
    await keys.flush()
    expect(keys.contentsForHost()).toEqual(empty)
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
    servers = [github, notes, linear]
    keys.prune()
    await keys.flush()
    expect(keys.contentsForHost()).toEqual({
      values: { [github.id]: { Authorization: TOKEN } },
      keyTargets: { [github.id]: { Authorization: ['key', GITHUB] } },
      oauth: { [linear.id]: SIGN_IN },
      agentEnv: {},
      pluginSecrets: {},
    })
  })

  async function duringRecovery(now: () => number = Date.now) {
    const old = await load()
    await old.set({ serverId: notes.id, values: { NOTES_TOKEN: 'n0tes' } })
    const waiting = old.contentsForHost()
    const path = join(dir, 'settings.json')
    await writeFile(path, '{}')
    await rememberFiles(dir)
    await rm(path)

    const store = await SettingsStore.load(dir)
    servers = store.get().marketplace.mcp
    const keys = await load({ now })
    store.onChange((current, changed, uninstalled) => {
      servers = current.marketplace.mcp
      if (changed.has('marketplace')) keys.prune(uninstalled)
    })
    return { store, keys, waiting }
  }

  it('saves keys for the local bundle id registered by an older client', async () => {
    const { store, keys } = await duringRecovery()
    const id = 'local-mcpb:notes-1234abcd'
    const put: MarketServer[] = [{ ...notes, id, source: 'registry' }]
    store.update({ marketplace: { mcpEdit: { put } } })
    expect(store.get().marketplace.mcp).toMatchObject([{ id, source: 'manual' }])
    await keys.set({ serverId: id, values: { NOTES_TOKEN: TOKEN } })
    await Promise.all([keys.flush(), store.flush()])
    const own = keys.contentsForHost()
    await keys.applySyncSecrets({ mcpValues: { [id]: null }, mcpOauth: { [id]: SIGN_IN } })
    expect(keys.contentsForHost()).toEqual(own)
    expect((await load()).values()[id]).toEqual({ NOTES_TOKEN: TOKEN })
  })

  it.each([true, false])(
    'removes only the uninstalled server while settings are missing (Undo in time: %s)',
    async (inTime) => {
      let now = 1_000
      const { store, keys, waiting } = await duringRecovery(() => now)
      const install = { marketplace: { mcpEdit: { put: [github] } } }
      store.update(install)
      await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
      const both = keys.contentsForHost()
      store.update({ marketplace: { mcpEdit: { remove: [github.id, notes.id] } } })
      await Promise.all([store.flush(), keys.flush()])
      expect((await load()).contentsForHost()).toEqual(waiting)

      now += inTime ? UNINSTALL_HOLD_MS - 1 : UNINSTALL_HOLD_MS
      store.update(install)
      await Promise.all([store.flush(), keys.flush()])
      expect((await load()).contentsForHost()).toEqual(inTime ? both : waiting)
    },
  )

  const removeGithub = { marketplace: { mcpEdit: { remove: [github.id] } } }
  const put = (server: MarketServer) => ({ marketplace: { mcpEdit: { put: [server] } } })
  const movedServer: MarketServer = {
    ...github,
    spec: { ...github.spec, url: 'https://other.example/mcp' } as MarketServer['spec'],
  }

  async function unknownServers(
    now: () => number = Date.now,
    initial: 'unknown' | 'empty' | 'unapproved' = 'unknown',
  ) {
    const path = join(dir, 'settings.json')
    await writeFile(path, '{}')
    await rememberFiles(dir)
    await rm(path)
    const store = await SettingsStore.load(dir)
    const values = { [github.id]: { Authorization: TOKEN }, [notes.id]: { NOTES_TOKEN: 'later' } }
    const keyTargets = { [github.id]: { Authorization: [] } }
    const data =
      initial === 'unapproved'
        ? { version: 2, encrypted: false, contents: { values, keyTargets, oauth: {} } }
        : { version: 1, encrypted: false, values }
    await writeFile(marketKeysFile(dir), JSON.stringify(data))
    const protection = cipher()
    let unknown = initial === 'unknown'
    const keys = await MarketKeys.load({
      file: marketKeysFile(dir),
      cipher: protection,
      plainTextAllowed: false,
      servers: () => (unknown ? null : store.marketServers()),
      changed: (contents) => pushed.push(contents),
      log: silent,
      now,
    })
    loaded.push(keys)
    await keys.flush()
    unknown = false
    store.bindMarketKeys(keys)
    await applySettingsChange(store, put(github))
    await keys.flush()
    const reopen = async () => {
      await store.flush()
      servers = (await SettingsStore.load(dir)).get().marketplace.mcp
      const read = await load()
      await read.flush()
      return read
    }
    return { keys, store, values, protection, reopen }
  }

  it.each(['unknown', 'empty', 'unapproved'] as const)(
    'restores legacy inputs after Undo with a partial server list (%s)',
    async (initial) => {
      const { store, keys, values, reopen } = await unknownServers(Date.now, initial)
      await applySettingsChange(store, removeGithub)
      expect(keys.values()).toEqual({ [notes.id]: values[notes.id] })
      await applySettingsChange(store, put(github))
      const again = await reopen()
      expect(again.values()).toEqual(values)
      if (initial === 'unapproved') {
        expect(again.state()[github.id]).toEqual([])
        return
      }
      expect(again.state()[github.id]).toEqual(['Authorization'])
      expect(again.contentsForHost().keyTargets?.[github.id]?.Authorization).toEqual([
        'key',
        GITHUB,
      ])
    },
  )

  it.each(['different spec', 'timeout', 'newer sync'])(
    'checks the original destination and lifetime on Undo (%s)',
    async (change) => {
      let time = 1_000
      const { keys, store, reopen } = await unknownServers(() => time)
      await applySettingsChange(store, removeGithub)
      if (change === 'timeout') time += UNINSTALL_HOLD_MS
      if (change === 'newer sync') {
        await keys.applySyncSecrets({
          mcpValues: { [github.id]: { Authorization: 'new' } },
          mcpTargets: { [github.id]: { Authorization: [mcpTargetOf(movedServer)] } },
        })
      }
      await applySettingsChange(store, put(change === 'different spec' ? movedServer : github))
      await keys.flush()
      const again = await reopen()
      expect(again.values()[github.id]).toEqual(
        change === 'newer sync' ? { Authorization: 'new' } : undefined,
      )
      expect(again.state()[github.id] ?? []).toEqual([])
    },
  )

  it('keeps a legacy input on its earlier target after an edit and Undo', async () => {
    const { keys, store, reopen } = await unknownServers()
    await applySettingsChange(store, put(movedServer))
    const moved = store.get().marketplace.mcp.find((s) => s.id === github.id)!
    await applySettingsChange(store, removeGithub)
    await applySettingsChange(store, put(moved))
    expect(keys.state()[github.id]).toEqual([])
    const again = await reopen()
    expect(again.values()[github.id]).toEqual({ Authorization: TOKEN })
    expect(again.state()[github.id]).toEqual([])
  })

  it('disables a removal even when the same edit cannot save an Undo', async () => {
    const { store, keys, protection } = await unknownServers()
    await applySettingsChange(store, put(notes))
    await applySettingsChange(store, removeGithub)
    const edit = { marketplace: { mcpEdit: { put: [github], remove: [notes.id] } } }
    const encrypt = protection.encrypt
    protection.encrypt = async () => {
      throw new Error('private failure')
    }
    await expect(applySettingsChange(store, edit)).rejects.toThrow(
      'MCP input changes could not be saved.',
    )
    expect(keys.contentsForHost().values).toEqual({})
    protection.encrypt = encrypt
    await applySettingsChange(store, edit)
    expect(keys.state()).toEqual({ [github.id]: ['Authorization'] })
    await store.flush()
  })

  it('warns other devices about a new destination after an explicit removal', async () => {
    const { keys, store } = await unknownServers()
    await applySettingsChange(store, removeGithub)
    await applyRemoteSettingsChange(store, put(movedServer), keys, 'editor', 'darwin')
    expect(keys.state()[github.id]).toBeUndefined()
    const patch = { serverId: github.id, values: { Authorization: 'typed' } }
    await expect(keys.set(patch, 'another')).rejects.toThrow(t('marketKeys.serverChanged'))
    await expect(keys.set(patch, 'editor')).resolves.toMatchObject({
      [github.id]: ['Authorization'],
    })
    await store.flush()
  })

  it('tracks a destination change and its editing device during recovery', async () => {
    const { keys, store } = await unknownServers()
    const patch = { serverId: github.id, values: { Authorization: 'typed' } }
    await keys.set(patch)
    await applyRemoteSettingsChange(store, put(movedServer), keys, 'editor', 'darwin')
    await expect(keys.set(patch, 'another')).rejects.toThrow(t('marketKeys.serverChanged'))
    expect(keys.state()[github.id]).toEqual([])
    await expect(keys.set(patch, 'editor')).resolves.toMatchObject({
      [github.id]: ['Authorization'],
    })
    await store.flush()
  })

  it.each(['desktop', 'device'])(
    'waits for Undo to save and retries the identical edit (%s)',
    async (source) => {
      const { store, keys, protection, reopen } = await unknownServers()
      await keys.set({ serverId: github.id, values: { Authorization: 'typed' } })
      await applySettingsChange(store, removeGithub)
      await keys.flush()
      const undo = () =>
        source === 'desktop'
          ? applySettingsChange(store, put(github))
          : applyRemoteSettingsChange(store, put(github), keys, 'phone', 'darwin')
      pushed = []
      const encrypt = protection.encrypt
      protection.encrypt = async () => {
        throw new Error('private failure')
      }
      await expect(undo()).rejects.toThrow('MCP input changes could not be saved.')
      expect(store.get().marketplace.mcp.map((s) => s.id)).toContain(github.id)
      expect(keys.values()[github.id]).toBeUndefined()
      expect(pushed.some((entry) => entry.values[github.id])).toBe(false)
      protection.encrypt = encrypt
      await undo()
      expect(keys.values()[github.id]).toEqual({ Authorization: 'typed' })
      expect((await reopen()).values()[github.id]).toEqual({ Authorization: 'typed' })
    },
  )

  it.each(['desktop', 'device'])(
    'confirms the server list on Undo and retries the same list on %s',
    async (source) => {
      const store = await SettingsStore.load(dir)
      const keys = await MarketKeys.load({
        file: marketKeysFile(dir),
        cipher: cipher(),
        plainTextAllowed: false,
        servers: () => store.marketServers(),
        changed: () => {},
        log: silent,
      })
      loaded.push(keys)
      store.bindMarketKeys(keys)
      const saved = vi.spyOn(store, 'flushWritten')
      await applySettingsChange(store, put(github))
      expect(saved).not.toHaveBeenCalled()
      await keys.set({ serverId: github.id, values: { Authorization: 'typed' } })
      await applySettingsChange(store, removeGithub)
      await store.flush()
      const patch = { marketplace: { ...put(github).marketplace, mcpUndo: true } }
      const undo = async () =>
        source === 'desktop'
          ? applySettingsChange(store, patch)
          : applyRemoteSettingsChange(store, patch, keys, 'phone', 'darwin')
      blockFileWrites(join(dir, 'settings.json'))
      try {
        await expect(undo()).rejects.toThrow('MCP server list could not be saved.')
        expect(saved).toHaveBeenCalledTimes(1)
      } finally {
        clearBlockedFileWrites()
      }
      await undo()
      expect(saved).toHaveBeenCalledTimes(2)
      servers = (await SettingsStore.load(dir)).get().marketplace.mcp
      expect(servers.map((s) => s.id)).toContain(github.id)
      expect((await load()).state()[github.id]).toEqual(['Authorization'])
    },
  )

  it('reports a failed uninstall save but stops serving the inputs immediately', async () => {
    const { store, protection, keys, reopen } = await unknownServers()
    const encrypt = protection.encrypt
    protection.encrypt = async () => {
      throw new Error('private failure')
    }
    await expect(applySettingsChange(store, removeGithub)).rejects.toThrow(
      'MCP input changes could not be saved.',
    )
    expect(keys.contentsForHost().values[github.id]).toBeUndefined()
    expect(pushed.at(-1)?.values[github.id]).toBeUndefined()
    protection.encrypt = encrypt
    await applySettingsChange(store, removeGithub)
    expect((await reopen()).values()[github.id]).toBeUndefined()
  })

  const waitingInputs = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`waiting-${i}`, { NOTES_TOKEN: String(i) }]),
    )

  it('reads all 201 keys after Undo and prunes them when settings return', async () => {
    const { store, keys } = await duringRecovery(() => 1_000)
    await keys.applySyncSecrets({ mcpValues: waitingInputs(198) })
    const install = { marketplace: { mcpEdit: { put: [github] } } }
    store.update(install)
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    store.update({ marketplace: { mcpEdit: { remove: [github.id] } } })
    await keys.flush()
    expect(Object.keys(keys.values())).toHaveLength(199)
    await keys.applySyncSecrets({ mcpValues: { incoming: { TOKEN: 'peer' } } })
    const full = keys.values()
    expect(Object.keys(full)).toHaveLength(200)

    store.update(install)
    await Promise.all([store.flush(), keys.flush()])
    const restored = { [github.id]: { Authorization: TOKEN } }
    expect(keys.values()).toEqual({ ...full, ...restored })
    const reloaded = await load()
    expect(reloaded.values()).toEqual({ ...full, ...restored })
    reloaded.serversReturned()
    await reloaded.flush()
    expect((await load()).values()).toEqual(restored)
  })

  it('restores a key when the same edit removes another server at the limit', async () => {
    const inputs = waitingInputs(199)
    const kept = Object.keys(inputs).map((id) => ({ ...notes, id }))
    servers = [...kept, github]
    const keys = await load({ now: () => 1_000 })
    await keys.applySyncSecrets({ mcpValues: inputs })
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    servers = [...kept, notes]
    keys.prune()
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'other' } })
    expect(Object.keys(keys.values())).toHaveLength(200)

    servers = [...kept, github]
    keys.prune()
    await keys.flush()
    expect((await load()).values()).toEqual({ ...inputs, [github.id]: { Authorization: TOKEN } })
  })

  it.each(['values', 'oauth'] as const)(
    'restores both inputs and sign-in when sync has filled the %s table',
    async (table) => {
      const { store, keys } = await duringRecovery(() => 1_000)
      const spec = linear.spec as Extract<MarketServer['spec'], { type: 'http' }>
      const headers: McpValue[] = [{ name: 'X-Tenant', input: true, secret: false, required: true }]
      const server = { ...linear, spec: { ...spec, headers } }
      const install = { marketplace: { mcpEdit: { put: [server] } } }
      const values = { 'X-Tenant': 'original' }
      store.update(install)
      await keys.set({ serverId: server.id, values })
      expect(await keys.setOAuth(server.id, SIGN_IN)).toBe(true)
      store.update({ marketplace: { mcpEdit: { remove: [server.id] } } })
      if (table === 'values') {
        await keys.applySyncSecrets({ mcpValues: waitingInputs(199) })
      } else {
        const entries = Array.from({ length: 200 }, (_, i) => [`waiting-${i}`, SIGN_IN])
        await keys.applySyncSecrets({ mcpOauth: Object.fromEntries(entries) })
      }
      expect(Object.keys(keys.contentsForHost()[table])).toHaveLength(200)

      store.update(install)
      await Promise.all([store.flush(), keys.flush()])
      const saved = (await load()).contentsForHost()
      expect(Object.keys(saved[table])).toHaveLength(201)
      expect(saved.values[server.id]).toEqual(values)
      expect(saved.oauth[server.id]).toBe(SIGN_IN)
    },
  )

  it('keeps a sign-in across sync but not an uninstall and immediate replacement', async () => {
    const { store, keys, waiting } = await duringRecovery()
    const install = { marketplace: { mcpEdit: { put: [linear] } } }
    const remove = { marketplace: { mcpEdit: { remove: [linear.id] } } }
    store.update(install)
    expect(await keys.setOAuth(linear.id, SIGN_IN)).toBe(true)
    store.update(remove, { synced: true })
    await Promise.all([store.flush(), keys.flush()])
    expect((await load()).contentsForHost().oauth).toEqual({ [linear.id]: SIGN_IN })

    const spec = linear.spec as Extract<MarketServer['spec'], { type: 'http' }>
    const other = { ...linear, spec: { ...spec, url: 'https://elsewhere.example/mcp' } }
    store.update(install)
    store.update(remove)
    store.update({ marketplace: { mcpEdit: { put: [other] } } })
    await Promise.all([store.flush(), keys.flush()])
    expect((await load()).contentsForHost()).toEqual(waiting)
  })

  it('gives held keys to no other server under the same id, nor once the hold ends', async () => {
    let now = 1_000
    const keys = await load({ now: () => now })
    await keys.setOAuth(linear.id, SIGN_IN)
    servers = [github, notes]
    keys.prune()
    await keys.flush()
    const spec = linear.spec as Extract<MarketServer['spec'], { type: 'http' }>
    servers = [
      github,
      notes,
      { ...linear, spec: { ...spec, url: 'https://elsewhere.example/mcp' } },
    ]
    keys.prune()
    await keys.flush()
    expect(keys.contentsForHost().oauth).toEqual({})

    await keys.setOAuth(linear.id, null)
    servers = [github, notes, linear]
    keys.prune()
    await keys.flush()
    await keys.setOAuth(linear.id, SIGN_IN)
    servers = [github, notes]
    keys.prune()
    await keys.flush()
    now += UNINSTALL_HOLD_MS
    servers = [github, notes, linear]
    keys.prune()
    await keys.flush()
    expect(keys.contentsForHost().oauth).toEqual({})
  })

  it('drops the sign-in of a server that no longer signs in with OAuth', async () => {
    const keys = await load()
    await keys.setOAuth(linear.id, SIGN_IN)
    const spec = { ...(linear.spec as Extract<MarketServer['spec'], { type: 'http' }>) }
    delete spec.oauth
    servers = [{ ...linear, spec }]
    keys.prune()
    await keys.flush()
    expect(keys.contentsForHost().oauth).toEqual({})
  })

  it.skipIf(process.platform === 'win32')(
    "keeps a sign-in in the user's file alone under the daemon",
    async () => {
      const keys = await load({ cipher: NO_ENCRYPTION, plainTextAllowed: true })
      expect(await keys.setOAuth(linear.id, SIGN_IN)).toBe(true)
      expect((await stat(marketKeysFile(dir))).mode & 0o777).toBe(0o600)
      const again = await load({ cipher: NO_ENCRYPTION, plainTextAllowed: true })
      expect(again.contentsForHost().oauth).toEqual({ [linear.id]: SIGN_IN })
    },
  )

  it('reads the keys of a file from before sign-ins and writes it anew', async () => {
    const values = { [github.id]: { Authorization: TOKEN } }
    const sealed = flip(Buffer.from(JSON.stringify(values), 'utf8')).toString('base64')
    await writeFile(
      marketKeysFile(dir),
      JSON.stringify({ version: 1, encrypted: true, values: sealed }),
    )
    const keys = await load()
    await keys.flush()
    const keyTargets = { [github.id]: { Authorization: ['key', GITHUB] } }
    expect(keys.contentsForHost()).toEqual({
      values,
      keyTargets,
      oauth: {},
      agentEnv: {},
      pluginSecrets: {},
    })
    const stored = JSON.parse(await fileText()) as Record<string, unknown>
    expect(stored.version).toBe(3)
    expect((await load()).values()).toEqual(values)
  })
})

describe('what the values of a server were given for', () => {
  const ONE = 'https://one.example'
  const TWO = 'https://two.example'
  const at = (origin: string, over: Partial<MarketServer> = {}): MarketServer => ({
    ...github,
    spec: {
      ...(github.spec as Extract<MarketServer['spec'], { type: 'http' }>),
      url: `${origin}/mcp`,
      headers: [{ name: 'Authorization', input: true, secret: true, required: true }],
    },
    ...over,
  })
  const command = (args: string[]): MarketServer => ({
    ...notes,
    spec: { ...(notes.spec as Extract<MarketServer['spec'], { type: 'stdio' }>), args },
  })
  const listsOf = (keys: MarketKeys, server: MarketServer) =>
    keys.contentsForHost().keyTargets?.[server.id]
  /** The same without the note that a value was given as a key. */
  const given = (keys: MarketKeys, server: MarketServer) => {
    const lists = Object.entries(listsOf(keys, server) ?? {})
    if (lists.length === 0) return undefined
    return Object.fromEntries(
      lists.map(([name, list]) => [name, list.filter((each) => each !== 'key')]),
    )
  }
  const set = (keys: MarketKeys, value: string, device?: string) =>
    keys.set({ serverId: github.id, values: { Authorization: value } }, device)
  /** The keys that wait, as the agent host finds them. */
  const held = (keys: MarketKeys, server: MarketServer) => {
    const { values, keyTargets } = keys.contentsForHost()
    return heldKeys(server, parseMarketKeys(values, keyTargets)!.get(server.id))
  }
  const input = (name: string, secret = false): McpValue => ({
    name,
    input: true,
    secret,
    required: false,
  })
  const change = async (keys: MarketKeys, server?: MarketServer, device = '') => {
    keys.editedBy(device, () => {
      servers = server ? [server] : []
      keys.prune()
    })
    await keys.flush()
  }
  /** What the settings were told to confirm, when `now` is what the server is. */
  const confirm = async (keys: MarketKeys, id: string, now: string): Promise<string[]> => {
    const own: string[] = []
    await keys.confirm(id, [now], (target) => own.push(target))
    return own
  }

  it('stays with them when the address changes, through a restart', async () => {
    servers = [at(ONE)]
    const keys = await load()
    await set(keys, TOKEN)
    servers = [at(TWO)]
    keys.prune()
    await keys.flush()
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    expect(keys.state()).toEqual({ [github.id]: [] })
    const again = await load()
    expect(given(again, github)).toEqual({ Authorization: [ONE] })
    expect(await set(again, 'another-token')).toEqual({ [github.id]: ['Authorization'] })
    expect(given(again, github)).toEqual({ Authorization: [TWO] })
  })

  it('takes in the present address only once its user confirms the one they were shown', async () => {
    servers = [at(ONE)]
    const keys = await load()
    await set(keys, TOKEN)
    servers = [at('https://three.example')]
    await expect(confirm(keys, github.id, TWO)).rejects.toBeInstanceOf(MarketKeysError)
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    servers = [at(TWO)]
    expect(await confirm(keys, github.id, TWO)).toEqual([TWO])
    expect(given(keys, github)).toEqual({ Authorization: [ONE, TWO] })
    expect(given(await load(), github)).toEqual({ Authorization: [ONE, TWO] })
  })

  it('takes in an approved address only where it was for the one before', async () => {
    servers = [at(ONE)]
    const keys = await load()
    await set(keys, TOKEN)
    servers = [at('https://three.example')]
    await keys.approve(github.id, TWO, 'https://three.example')
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    await keys.approve(github.id, ONE, 'https://three.example')
    expect(given(keys, github)).toEqual({ Authorization: [ONE, 'https://three.example'] })
  })

  it('is the address the user was typing for, when that changes meanwhile', async () => {
    servers = [at(TWO)]
    const keys = await load()
    await keys.set({ serverId: github.id, target: ONE, values: { Authorization: TOKEN } })
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
  })

  it('is the address a server has when they are first recorded, written down at once', async () => {
    const contents = {
      values: { [github.id]: { Authorization: TOKEN }, 'io.gone/server': { KEY: 'x' } },
      oauth: {},
      agentEnv: {},
    }
    const sealed = flip(Buffer.from(JSON.stringify(contents), 'utf8')).toString('base64')
    const before = JSON.stringify({ version: 3, encrypted: true, contents: sealed })
    await writeFile(marketKeysFile(dir), before)
    servers = [at(ONE)]
    const keys = await load()
    await keys.flush()
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    servers = [at(TWO)]
    expect(given(await load(), github)).toEqual({ Authorization: [ONE] })

    // The store could not be opened while the address changed, which the settings wrote down.
    await writeFile(marketKeysFile(dir), before)
    servers = [at(TWO, { keyTargets: { Authorization: [ONE] } })]
    expect(given(await load(), github)).toEqual({ Authorization: [ONE] })
  })

  it('is what the server is for all that come together, also for a key in its command', async () => {
    const server = command(['--api-key', 'fixture-own-key'])
    const secrets = { NOTES_TOKEN: TOKEN, NOTES_DIR: '/one' }
    const here = [mcpTargetOf(server)]
    const file = { version: 3, encrypted: false }
    const contents = { values: { [server.id]: secrets }, oauth: {}, agentEnv: {} }
    await writeFile(marketKeysFile(dir), JSON.stringify({ ...file, contents }))
    servers = [server]
    const first = await load()
    expect(given(first, server)).toEqual({ NOTES_TOKEN: here, NOTES_DIR: here })
    servers = []
    first.prune()
    await first.flush()
    const added = await load()
    await added.install([{ server, secrets }], () => {
      servers = [server]
    })
    expect(given(added, server)).toEqual({ NOTES_TOKEN: here, NOTES_DIR: here })
  })

  it('is nothing for one that its server has no input for, which goes without a question', async () => {
    const server = command(['--api-key', 'fixture-own-key'])
    const values = { [server.id]: { NOTES_TOKEN: TOKEN, NOTES_OLD: 'one' } }
    const contents = { values, oauth: {}, agentEnv: {} }
    await writeFile(marketKeysFile(dir), JSON.stringify({ version: 3, encrypted: false, contents }))
    servers = [server]
    const keys = await load()
    expect(held(keys, server)).toEqual([])
    await keys.flush()
    expect(given(keys, server)).toEqual({ NOTES_TOKEN: [mcpTargetOf(server)] })
    expect(held(keys, server)).toEqual([])
  })

  it('is what the other computer says for a new value, and unknown without it', async () => {
    servers = [at(ONE)]
    const keys = await load()
    await set(keys, TOKEN)
    const sync = (value: string, targets?: string[]) =>
      keys.applySyncSecrets({
        mcpValues: { [github.id]: { Authorization: value } },
        ...(targets ? { mcpTargets: { [github.id]: { Authorization: targets } } } : {}),
      })
    // The same value again says nothing new about where this computer may send it.
    await sync(TOKEN, [ONE, TWO])
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    await sync(TOKEN)
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    await sync('from-two', [TWO])
    expect(given(keys, github)).toEqual({ Authorization: [TWO] })
    await sync('from-an-older-version')
    expect(given(keys, github)).toEqual({ Authorization: [] })
    await keys.applySyncSecrets({ mcpValues: { [github.id]: null } })
    expect(given(keys, github)).toBeUndefined()
  })

  it('is asked for again when another input of a command changes, which can hold its address', async () => {
    const OWN = 'fixture-own-key'
    const own = (key: string) => command(['-y', '@example/notes-mcp', '--api-key', key])
    servers = [own(OWN)]
    const keys = await load()
    const type = (values: Record<string, string>) => keys.set({ serverId: notes.id, values })
    const at = (dir: string) =>
      `NOTES_DIR=${dir} NOTES_TOKEN=<REDACTED> npx -y @example/notes-mcp --api-key <REDACTED>`
    await type({ NOTES_TOKEN: TOKEN, NOTES_DIR: '/one' })
    const here = [mcpTargetOf(servers[0]!)]
    /** What the stored key and the one written in the command are for. */
    const lists = () => {
      const all = given(keys, notes)!
      return [all.NOTES_TOKEN, all[OWN]]
    }
    // The key written in the command was there before.
    expect(lists()).toEqual([here, []])
    expect(await confirm(keys, notes.id, at('/one'))).toEqual(here)
    expect(lists()).toEqual([here, here])
    await type({ NOTES_DIR: '/two' })
    expect(lists()).toEqual([[], []])
    expect(keys.state()).toEqual({ [notes.id]: ['NOTES_DIR'] })
    await expect(confirm(keys, notes.id, at('/one'))).rejects.toBeInstanceOf(MarketKeysError)
    expect(lists()).toEqual([[], []])
    await confirm(keys, notes.id, at('/two'))
    expect(lists()).toEqual([here, here])
    const sync = (values: Record<string, string> | null) =>
      keys.applySyncSecrets({
        mcpValues: { [notes.id]: values },
        mcpTargets: { [notes.id]: { NOTES_TOKEN: here } },
      })
    await sync({ NOTES_TOKEN: TOKEN, NOTES_DIR: '/three' })
    expect(lists()).toEqual([[], []])
    await type({ NOTES_TOKEN: TOKEN })
    expect(lists()).toEqual([here, []])
    // Typing the same again confirms nothing, as anybody can who knows no key.
    await type({ NOTES_DIR: '/three' })
    expect(lists()).toEqual([here, []])
    await confirm(keys, notes.id, at('/three'))
    await sync(null)
    expect(given(keys, notes)).toEqual({ [OWN]: [] })
    expect(given(await load(), notes)).toEqual({ [OWN]: [] })
    await sync({ NOTES_TOKEN: TOKEN, NOTES_DIR: '/three' })
    expect(lists()).toEqual([here, []])
    // One written there anew is for what the command has beside it by then.
    servers = [own('another-own-key')]
    keys.prune()
    await keys.flush()
    expect(lists()).toEqual([here, undefined])
  })

  it('goes with the note that it is a key, whatever its server calls it later', async () => {
    const at = (arg: string, secret: boolean): MarketServer => {
      const input = { name: 'NOTES_ID', input: true as const, secret, required: true }
      const dir = { name: 'NOTES_DIR', input: true as const, secret: false, required: false }
      return { ...notes, spec: { type: 'stdio', command: 'notes', args: [arg], env: [input, dir] } }
    }
    const [one, two] = [at('one', true), at('two', false)]
    servers = [one]
    const keys = await load()
    const type = (values: Record<string, string>) => keys.set({ serverId: notes.id, values })
    const first = mcpTargetOf(one)
    await type({ NOTES_ID: 'fixture', NOTES_DIR: '/one' })
    expect(listsOf(keys, notes)).toEqual({ NOTES_ID: ['key', first], NOTES_DIR: [first] })
    servers = [two]
    keys.prune()
    await keys.flush()
    const again = await load()
    // Any other value goes along with the command.
    const second = mcpTargetOf(two)
    expect(listsOf(again, notes)).toEqual({ NOTES_ID: ['key', first], NOTES_DIR: [second] })
    expect(again.state()).toEqual({ [notes.id]: ['NOTES_DIR'] })
    await again.set({ serverId: notes.id, values: { NOTES_DIR: '/two' } })
    expect(again.state()).toEqual({ [notes.id]: ['NOTES_DIR'] })

    // What another computer says a value is for, it says of a key alone.
    const sync = (targets?: Record<string, string[]>) =>
      again.applySyncSecrets({
        mcpValues: { [notes.id]: { NOTES_ID: `synced-${String(!!targets)}` } },
        ...(targets ? { mcpTargets: { [notes.id]: targets } } : {}),
      })
    await sync({ NOTES_ID: [first] })
    expect(again.state()).toEqual({ [notes.id]: [] })
    await sync()
    expect(again.state()).toEqual({ [notes.id]: ['NOTES_ID'] })
  })

  it('is asked for again once its server calls another input a key that was none', async () => {
    const at = (secret: boolean): MarketServer => {
      const { env, ...spec } = notes.spec as Extract<MarketServer['spec'], { type: 'stdio' }>
      return { ...notes, spec: { ...spec, env: [env[0]!, { ...env[1]!, secret } as McpValue] } }
    }
    servers = [at(false)]
    const keys = await load()
    const type = (values: Record<string, string>) => keys.set({ serverId: notes.id, values })
    await type({ NOTES_TOKEN: TOKEN, NOTES_DIR: '/one' })
    const here = mcpTargetOf(notes)
    servers = [at(true)]
    keys.prune()
    await keys.flush()
    // From now on nobody can tell what the other one says of the command.
    expect(listsOf(keys, notes)).toEqual({ NOTES_TOKEN: ['key'], NOTES_DIR: ['key', here] })
    expect(keys.state()).toEqual({ [notes.id]: [] })
    const now = 'NOTES_DIR=<REDACTED> NOTES_TOKEN=<REDACTED> npx -y @example/notes-mcp'
    await confirm(keys, notes.id, now)
    await type({ NOTES_DIR: '/two' })
    expect(keys.state()).toEqual({ [notes.id]: ['NOTES_TOKEN', 'NOTES_DIR'] })
  })

  it('is asked for again once an input for no key gets what looks like one', async () => {
    servers = [notes]
    const keys = await load()
    const type = (values: Record<string, string>) => keys.set({ serverId: notes.id, values })
    await type({ NOTES_TOKEN: TOKEN })
    expect(given(keys, notes)).toEqual({ NOTES_TOKEN: [mcpTargetOf(notes)] })
    await type({ NOTES_DIR: `sk-${'a'.repeat(20)}` })
    expect(given(keys, notes)!.NOTES_TOKEN).toEqual([])
    expect(keys.state()).toEqual({ [notes.id]: ['NOTES_DIR'] })
  })

  it.each([
    ['NOTES_AUTH_URL', 'https://one.example', 'https://one.example/v2', 'https://two.example'],
    ['DATABASE_URI', 'pg://me:a@one.example', 'pg://me:b@one.example', 'pg://me:b@two.example'],
    ['PG_DSN', 'host=one password=a', 'host=one password=b', 'host=two password=b'],
    ...['HOST', 'PGHOST', 'BASEURL', 'PROXY'].map((name) => [name, 'one', 'one', 'two'] as const),
  ])('is asked for again when %s changes, which is kept like a key', async (...at) => {
    const [name, one, same, two] = at
    const server = command([])
    const env = ['NOTES_TOKEN', name, 'NOTES_KEY'].map((each) => input(each, true))
    servers = [{ ...server, spec: { ...server.spec, env } as MarketServer['spec'] }]
    const keys = await load()
    const type = (values: Record<string, string>) => keys.set({ serverId: notes.id, values })
    await type({ NOTES_TOKEN: TOKEN, [name]: one })
    const here = given(keys, notes)!.NOTES_TOKEN!
    expect(here).toHaveLength(1)
    await type({ NOTES_KEY: 'fixture-key' })
    await type({ [name]: same })
    expect(given(keys, notes)!.NOTES_TOKEN).toEqual(here)
    await type({ [name]: two })
    expect(given(keys, notes)).toEqual({ NOTES_TOKEN: [], [name]: here, NOTES_KEY: [] })
  })

  it.each(['Host', 'X-Notes-URL', 'X-Team'])(
    'is asked for again when the header %s changes beside it, which is no key',
    async (name) => {
      const site = (...more: McpValue[]): MarketServer => {
        const spec = at(ONE).spec as Extract<MarketServer['spec'], { type: 'http' }>
        return at(ONE, { spec: { ...spec, headers: [...spec.headers, ...more] } })
      }
      servers = [site(input(name), input('Accept'))]
      const keys = await load()
      const type = (values: Record<string, string>) => keys.set({ serverId: github.id, values })
      await type({ Authorization: TOKEN, [name]: 'one.example' })
      expect(held(keys, servers[0]!)).toEqual([])
      await type({ Accept: 'application/json' })
      expect(held(keys, servers[0]!)).toEqual([])
      await type({ [name]: 'two.example' })
      expect(held(keys, servers[0]!)).toEqual(['Authorization', 'Accept'])
      await confirm(keys, github.id, `${ONE}\n${name}: two.example`)
      expect(held(keys, servers[0]!)).toEqual([])
      await change(keys, site())
      expect(held(keys, servers[0]!)).toEqual(['Authorization'])
    },
  )

  it('waits when it comes and a shell can make more of it in its command', async () => {
    const taking: MarketServer = {
      ...notes,
      spec: {
        type: 'stdio',
        command: 'sh',
        args: ['-c', 'notes --key $NOTES_TOKEN'],
        env: [input('NOTES_TOKEN', true)],
      },
    }
    servers = [taking]
    const keys = await load()
    const sync = (token: string) =>
      keys.applySyncSecrets({
        mcpValues: { [notes.id]: { NOTES_TOKEN: token } },
        mcpTargets: { [notes.id]: { NOTES_TOKEN: [mcpTargetOf(taking)] } },
      })
    await sync('first-token')
    expect(held(keys, taking)).toEqual([])
    await sync('second token')
    expect(held(keys, taking)).toEqual(['NOTES_TOKEN'])
    await confirm(keys, notes.id, 'NOTES_TOKEN=<REDACTED> sh -c notes --key $NOTES_TOKEN')
    expect(held(keys, taking)).toEqual([])
    await sync('second token')
    expect(held(keys, taking)).toEqual([])
    // Typed here it is for the command, and one that came before its server waits as well.
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'third token' } })
    expect(held(keys, taking)).toEqual([])
    await change(keys)
    await sync('fourth token')
    await change(keys, taking)
    expect(held(keys, taking)).toEqual(['NOTES_TOKEN'])
  })

  it('waits when it comes with a value that its server here has no input for', async () => {
    const taking = (...names: string[]): MarketServer => ({
      ...notes,
      spec: { type: 'stdio', command: 'notes', args: [], env: names.map((name) => input(name)) },
    })
    const [now, next] = [taking('NOTES_TOKEN'), taking('NOTES_TOKEN', 'NOTES_HOST')]
    const here = mcpTargetOf(now)
    expect(mcpTargetOf(next)).toBe(here)
    servers = [now]
    const keys = await load()
    const sync = (token: string, other = 'NOTES_HOST') =>
      keys.applySyncSecrets({
        mcpValues: { [notes.id]: { NOTES_TOKEN: token, [other]: 'two.example' } },
        mcpTargets: { [notes.id]: { NOTES_TOKEN: [here], NOTES_KEY: [here] } },
      })
    const shown = (host = '') => confirm(keys, notes.id, `${host}NOTES_TOKEN=<REDACTED> notes`)
    await sync(TOKEN)
    expect(held(keys, now)).toEqual(['NOTES_TOKEN'])
    // Its user reads nothing of the other value yet, so this is for the server as it is here.
    await shown()
    expect(held(keys, now)).toEqual([])
    await change(keys, next)
    expect(held(keys, next)).toEqual(['NOTES_TOKEN'])
    await shown('NOTES_HOST=two.example ')
    expect(held(keys, next)).toEqual([])
    // The same key goes on where it went, until the server takes the other value.
    await change(keys, now)
    await shown()
    await sync(TOKEN)
    expect(held(keys, now)).toEqual([])
    keys.prune()
    await keys.flush()
    expect(held(keys, now)).toEqual([])
    await sync(TOKEN)
    await change(keys, next)
    expect(held(keys, next)).toEqual(['NOTES_TOKEN'])
    // Nor does it change that the server was away when they came, or that the other is a key.
    for (const [token, other] of [
      ['another-token', 'NOTES_HOST'],
      ['third-token', 'NOTES_KEY'],
    ] as const) {
      await change(keys, now)
      await shown()
      expect(held(keys, now)).toEqual([])
      servers = []
      keys.prune()
      await sync(token, other)
      await change(keys, now)
      expect(held(keys, now)).toEqual(['NOTES_TOKEN'])
    }
  })

  it.each([
    ['is not confirmed there', []],
    ['came without a list', undefined],
  ])('is what came last while its server was not here: %s', async (_, last) => {
    servers = []
    const keys = await load()
    const here = mcpTargetOf(notes)
    const sync = (dir: string, list?: string[]) =>
      keys.applySyncSecrets({
        mcpValues: { [notes.id]: { NOTES_TOKEN: TOKEN, NOTES_DIR: dir } },
        ...(list ? { mcpTargets: { [notes.id]: { NOTES_TOKEN: list } } } : {}),
      })
    await sync('/one', [here])
    await sync('/two', last)
    await change(keys, notes)
    expect(held(keys, notes)).toEqual(['NOTES_TOKEN'])
    await change(keys)
    await sync('/two', last)
    await sync('/two', [here])
    await change(keys, notes)
    expect(held(keys, notes)).toEqual([])
  })

  it('is unknown for a key in the command beside values that came before it', async () => {
    servers = []
    const keys = await load()
    const arrive = async (key: string, values: Record<string, string>) => {
      const own = command(['--api-key', key])
      await change(keys)
      await keys.applySyncSecrets({
        mcpValues: { [notes.id]: { NOTES_TOKEN: key, ...values } },
        mcpTargets: { [notes.id]: { NOTES_TOKEN: [mcpTargetOf(own)] } },
      })
      await change(keys, own)
      return held(keys, own)
    }
    expect(await arrive('fixture-key-0001', {})).toEqual([])
    expect(await arrive('fixture-key-0002', { NOTES_DIR: '/one' })).toEqual(['--api-key'])
  })

  it('is unknown at a start with a server that takes one more value by then', async () => {
    const taking = (...names: string[]): MarketServer => ({
      ...notes,
      spec: { type: 'stdio', command: 'notes', args: [], env: names.map((name) => input(name)) },
    })
    const [now, next] = [taking('NOTES_TOKEN'), taking('NOTES_TOKEN', 'NOTES_HOST')]
    servers = [now]
    const keys = await load()
    await keys.set({ serverId: notes.id, values: { NOTES_TOKEN: TOKEN } })
    const sync = (on: MarketKeys) =>
      on.applySyncSecrets({
        mcpValues: { [notes.id]: { NOTES_TOKEN: TOKEN, NOTES_HOST: 'two.example' } },
      })
    await sync(keys)
    // As long as the server is the one before, the value beside the key says nothing.
    const again = await load()
    await again.flush()
    expect(held(again, now)).toEqual([])
    await sync(again)
    servers = [next]
    const later = await load()
    await later.flush()
    expect(held(later, next)).toEqual(['NOTES_TOKEN'])
  })

  it('rejects a stale phone form even after the move notice expires', async () => {
    let time = 1_000_000
    servers = [at(ONE)]
    const keys = await load({ now: () => time })
    await set(keys, TOKEN, 'phone')
    const version = keys.versions.target(at(ONE))
    await change(keys, at(TWO), 'desktop')
    time += MOVE_NOTICE_MS + 1
    const patch = { serverId: github.id, values: { Authorization: 'replacement' } }
    await expect(keys.set(patch, 'phone', version)).rejects.toMatchObject({
      code: 'invalid_params',
      message: t('marketKeys.serverChanged'),
    })
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    expect(held(keys, at(TWO))).toEqual(['Authorization'])
  })

  it('accepts a phone form for the same target after the move notice expires', async () => {
    let time = 1_000_000
    servers = [at(ONE)]
    const keys = await load({ now: () => time })
    const version = keys.versions.target(at(ONE))
    await change(keys, at(ONE, { title: 'Renamed' }), 'desktop')
    time += MOVE_NOTICE_MS + 1
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } }, 'phone', version)
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
  })

  it('checks every stale form but accepts a freshly reviewed address', async () => {
    servers = [at(ONE)]
    const keys = await load()
    await change(keys, at(TWO), 'desktop')
    const patch = { serverId: github.id, values: { Authorization: TOKEN } }
    const stale = keys.versions.target(at(ONE))
    const current = keys.versions.target(at(TWO))
    await expect(keys.set(patch, 'phone', stale)).rejects.toBeInstanceOf(MarketKeysError)
    await keys.set(patch, 'phone', current)
    await expect(keys.set(patch, 'phone', stale)).rejects.toBeInstanceOf(MarketKeysError)
    expect(given(keys, github)).toEqual({ Authorization: [TWO] })
  })

  it('is refused once from a device that may not know yet where the server went', async () => {
    let time = 1_000_000
    servers = [at(ONE)]
    const keys = await load({ now: () => time })
    const refused = { code: 'invalid_params', message: t('marketKeys.serverChanged') }
    await set(keys, TOKEN, 'phone')
    await change(keys, at(TWO), 'desktop')
    for (const device of ['phone', 'web']) {
      await expect(set(keys, 'typed-for-one', device)).rejects.toMatchObject(refused)
    }
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    await set(keys, 'typed-on-phone', 'phone')
    expect(given(keys, github)).toEqual({ Authorization: [TWO] })
    await set(keys, 'typed-on-web', 'web')
    // The one that changed the server knows, and to clear a key says nothing of where it goes.
    await set(keys, 'typed-on-desktop', 'desktop')
    await change(keys, at(ONE), 'desktop')
    const none = { serverId: github.id, values: { Authorization: null } }
    expect(await keys.set(none, 'phone')).toEqual({})
    await expect(set(keys, TOKEN, 'phone')).rejects.toMatchObject(refused)
    time += MOVE_NOTICE_MS
    await set(keys, 'typed-on-web', 'web')
    // Another path is no other place.
    const spec = { ...at(ONE).spec, url: `${ONE}/v2` } as MarketServer['spec']
    await change(keys, at(ONE, { spec }), 'desktop')
    await set(keys, TOKEN, 'tablet')
    // The server can have changed just before a start.
    servers = [at(TWO)]
    const again = await load({ now: () => time })
    await expect(set(again, TOKEN, 'phone')).rejects.toMatchObject(refused)
    await set(again, TOKEN, 'phone')
    expect(given(again, github)).toEqual({ Authorization: [ONE, TWO] })
  })

  it('refuses the old phone version on every save after an address input changes', async () => {
    let time = 1_000_000
    servers = [notes]
    const keys = await load({ now: () => time })
    const file = mergeSettings(DEFAULT_SETTINGS, { marketplace: { mcp: servers } })
    const version = () =>
      settingsWithKeyVersions(file, 'darwin', keys).mcpKeyTargetVersions![notes.id]!
    const serverId = notes.id
    const patch = { serverId, values: { NOTES_TOKEN: TOKEN } }
    await keys.set({ serverId, values: { NOTES_TOKEN: TOKEN, NOTES_DIR: '/one' } })
    const opened = version()
    await keys.set({ serverId, values: { NOTES_DIR: '/two' } })
    time += MOVE_NOTICE_MS + 1
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(keys.set(patch, 'phone', opened)).rejects.toMatchObject({
        message: t('marketKeys.serverChanged'),
      })
    }
    expect(held(keys, notes)).toEqual(['NOTES_TOKEN'])
    expect(version()).not.toBe(opened)
    await keys.set(patch, 'phone', version())
    expect(held(keys, notes)).toEqual([])
  })

  it('waits when another input changed below it while its user typed', async () => {
    let time = 1_000_000
    servers = [notes]
    const keys = await load({ now: () => time })
    const target = mcpTargetOf(notes)
    const type = (values: Record<string, string>, typedAt: number) =>
      keys.set({ serverId: notes.id, target, typedAt, values })
    await type({ NOTES_TOKEN: TOKEN, NOTES_DIR: '/one' }, time)
    const start = ++time
    const version = keys.versions.target(notes)
    time += 1
    await keys.applySyncSecrets({
      mcpValues: { [notes.id]: { NOTES_TOKEN: TOKEN, NOTES_DIR: '/two' } },
    })
    // A device has no way to tell when, so it is refused.
    await expect(
      keys.set({ serverId: notes.id, values: { NOTES_TOKEN: 'typed-for-one' } }, 'phone'),
    ).rejects.toBeInstanceOf(MarketKeysError)
    await expect(
      keys.set({ serverId: notes.id, values: { NOTES_TOKEN: TOKEN } }, 'tablet', version),
    ).rejects.toBeInstanceOf(MarketKeysError)
    await type({ NOTES_TOKEN: 'typed-for-one' }, start)
    expect(held(keys, notes)).toEqual(['NOTES_TOKEN'])
    await type({ NOTES_TOKEN: 'typed-for-two' }, time)
    expect(held(keys, notes)).toEqual([])
  })

  const installed = async (original: MarketServer) => {
    let file = mergeSettings(DEFAULT_SETTINGS, { marketplace: { mcp: [original] } })
    servers = file.marketplace.mcp
    const keys = await load()
    const settings = {
      get: () => file,
      update: (patch: unknown, options = {}) => {
        file = mergeSettings(file, validateSettingsPatch(patch), options)
        servers = file.marketplace.mcp
        keys.prune()
        return file
      },
    }
    const put = async (server: MarketServer, mcpExpectedRevision?: string) => {
      const marketplace = { mcpEdit: { put: [server] }, mcpExpectedRevision }
      await applyRemoteSettingsChange(settings, { marketplace }, keys, 'phone', 'darwin')
      await keys.flush()
    }
    const revision = () =>
      settingsWithKeyVersions(file, 'darwin', keys).mcpServerRevisions![original.id]!
    return { keys, put, revision, settings }
  }

  it('accepts a local bundle toggle only at the current server revision', async () => {
    const id = 'local-mcpb:notes-1234abcd'
    const first: MarketServer = { ...notes, id, version: '1.0.0' }
    const { put, revision, settings } = await installed(first)
    const old = revision()
    const latest: MarketServer = {
      ...first,
      version: '2.0.0',
      spec: { type: 'stdio', command: 'node', args: ['/v2/index.js'], env: [] },
      projects: { mode: 'only', paths: [dir] },
      agents: ['codex'],
      terminal: false,
      toolsOff: ['erase'],
      run: { mode: 'folder', idleMinutes: 8 },
    }
    await put(latest)
    await expect(put({ ...first, on: false }, old)).rejects.toThrow(t('settings.mcpRestoreChanged'))
    for (const on of [false, true]) {
      await put({ ...latest, on }, revision())
      expect(servers).toEqual([{ ...latest, on }])
    }
    const last = revision()
    settings.update({ marketplace: { mcpEdit: { remove: [id] } } })
    await expect(put(latest, last)).rejects.toThrow(t('settings.mcpRestoreChanged'))
    expect(servers).toEqual([])
  })

  it('preserves a replacement-only input saved before the phone cancels', async () => {
    const original = at(ONE)
    const { keys, put, revision } = await installed(original)
    if (linear.spec.type !== 'http') throw new Error()
    const replacement = { ...original, spec: { ...linear.spec, headers: [input('X-New', true)] } }
    await put(replacement)
    const installedRevision = revision()
    await keys.set({ serverId: original.id, values: { 'X-New': TOKEN } })
    expect(revision()).not.toBe(installedRevision)
    await expect(put(original, installedRevision)).rejects.toThrow(t('settings.mcpRestoreChanged'))
    await expect(put(original, revision())).rejects.toThrow(t('settings.mcpRestoreChanged'))
    expect(servers[0]?.spec.type === 'http' && !!servers[0].spec.oauth).toBe(true)
    expect((await load()).values()[original.id]?.['X-New'] === TOKEN).toBe(true)
  })

  it.each(['sync', 'login'])('queues rollback behind a pending %s', async (change) => {
    const original = at(ONE)
    const { keys, put, revision } = await installed(original)
    await put({ ...original, spec: linear.spec })
    const previous = revision()
    const writing =
      change === 'sync'
        ? keys.applySyncSecrets({ mcpValues: { [original.id]: null } })
        : keys.setOAuth(original.id, SIGN_IN)
    const refused = expect(put(original, previous)).rejects.toThrow(t('settings.mcpRestoreChanged'))
    await Promise.all([writing, refused])
    expect(revision()).not.toBe(previous)
  })

  it('keeps a fixed header pending when restoring a required input', async () => {
    const original = at(ONE)
    if (original.spec.type !== 'http') throw new Error()
    original.spec.headers = [
      { name: 'Authorization', value: 'Bearer fixture-example' },
      { name: 'X-Required', input: true, secret: true, required: true },
    ]
    const { keys, put, revision } = await installed(original)
    const moved = { ...original, spec: { ...original.spec, url: TWO + '/mcp' } }
    await put(moved)
    await keys.set({ serverId: github.id, values: { 'X-Required': TOKEN } })
    expect(held(keys, servers[0]!)).toEqual(['Authorization'])
    await put({ ...original, spec: linear.spec })
    await put({ ...moved, keyTargets: { Authorization: [TWO] } }, revision())
    expect(keys.state()[github.id]).toEqual(['X-Required'])
    expect(held(keys, servers[0]!)).toEqual(['Authorization'])
  })

  it('restores the original inputs and approvals when a phone cancels an OAuth replacement', async () => {
    servers = [at(ONE)]
    const keys = await load()
    await set(keys, TOKEN)
    const replacement = { ...at(ONE), spec: linear.spec }
    await change(keys, replacement, 'phone')
    expect(keys.state()).toEqual({})
    expect(given(keys, github)).toBeUndefined()
    keys.prune()
    await keys.flush()
    await change(keys, at(ONE), 'phone')
    expect(keys.state()[github.id]).toEqual(['Authorization'])
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
    expect((await load()).state()[github.id]).toEqual(['Authorization'])

    await change(keys, at(TWO), 'desktop')
    await change(keys, replacement, 'phone')
    await change(keys, at(TWO), 'phone')
    expect(held(keys, at(TWO))).toEqual(['Authorization'])
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
  })

  it.each(['address', 'device', 'sync', 'edit', 'login', 'uninstall'])(
    'does not revive replaced inputs after a different %s',
    async (other) => {
      servers = [at(ONE)]
      const keys = await load()
      await set(keys, TOKEN)
      const replacement = { ...at(ONE), spec: linear.spec }
      await change(keys, replacement, 'phone')
      if (other === 'address') await change(keys, at(TWO), 'phone')
      if (other === 'device') await change(keys, at(ONE), 'tablet')
      if (other === 'sync') await keys.applySyncSecrets({ mcpValues: { [github.id]: null } })
      if (other === 'edit') await change(keys, { ...replacement, on: false }, 'desktop')
      if (other === 'login') await keys.setOAuth(github.id, SIGN_IN)
      if (other === 'uninstall') await change(keys)
      await change(keys, at(ONE), 'phone')
      expect(given(keys, github)).toBeUndefined()
      expect(keys.state()).toEqual({})
    },
  )

  it('keeps a newer input saved during replacement instead of restoring the previous keys', async () => {
    const original = at(ONE)
    if (original.spec.type !== 'http' || linear.spec.type !== 'http') throw new Error()
    const common = input('X-Other', true)
    original.spec.headers.push(common)
    const replacement = { ...original, spec: { ...linear.spec, headers: [common] } }
    servers = [original]
    const keys = await load()
    await set(keys, TOKEN)
    await change(keys, replacement, 'phone')
    await keys.set({ serverId: github.id, values: { 'X-Other': 'updated' } }, 'phone')
    await change(keys, original, 'phone')
    expect(Object.keys(keys.values()[github.id] ?? {})).toEqual(['X-Other'])
    expect(held(keys, original)).toEqual(['X-Other'])
  })

  it('comes back with the values of an uninstalled server', async () => {
    servers = [at(ONE)]
    const keys = await load()
    await set(keys, TOKEN)
    servers = [at(TWO)]
    keys.prune()
    servers = []
    keys.prune()
    servers = [at(TWO)]
    keys.prune()
    await keys.flush()
    expect(given(keys, github)).toEqual({ Authorization: [ONE] })
  })

  it('comes back for a key in the command too, beside values that arrived meanwhile', async () => {
    const OWN = 'fixture-own-key'
    const own = command(['--api-key', OWN])
    servers = [own]
    const keys = await load()
    const sync = (values: Record<string, string> | null) =>
      keys.applySyncSecrets({ mcpValues: { [notes.id]: values } })
    const takeAway = async (meanwhile?: () => Promise<void>) => {
      servers = []
      keys.prune()
      await meanwhile?.()
      servers = [own]
      keys.prune()
      await keys.flush()
    }
    await sync({ NOTES_DIR: '/one' })
    await sync(null)
    await takeAway()
    expect(given(keys, notes)).toEqual({ [OWN]: [] })
    await confirm(keys, notes.id, 'NOTES_TOKEN=<REDACTED> npx --api-key <REDACTED>')
    await takeAway()
    expect(given(keys, notes)).toEqual({ [OWN]: [mcpTargetOf(own)] })
    await takeAway(() => sync({ NOTES_DIR: '/two' }))
    expect(given(keys, notes)).toMatchObject({ [OWN]: [] })
  })
})

describe('agent environment keys in the key store', () => {
  it('stores, pushes, and clears values without exposing them in key state', async () => {
    const keys = await load()
    await keys.setAgentEnv('glm-agent', 'ZHIPU_API_KEY', 'SECRET')
    expect(keys.agentEnvState()).toEqual({ 'glm-agent': ['ZHIPU_API_KEY'] })
    expect(pushed.at(-1)?.agentEnv).toEqual({ 'glm-agent': { ZHIPU_API_KEY: 'SECRET' } })
    expect(await fileText()).not.toContain('SECRET')
    expect((await load()).contentsForHost().agentEnv).toEqual({
      'glm-agent': { ZHIPU_API_KEY: 'SECRET' },
    })
    await keys.setAgentEnv('glm-agent', 'ZHIPU_API_KEY', null)
    expect(keys.agentEnvState()).toEqual({})
  })

  it(
    'enforces MAX_INPUTS per agent without corrupting the vault on reload',
    { timeout: 15_000 },
    async () => {
      const keys = await load()
      // Seed 63 variables in a single atomic commit to avoid 64 sequential fsyncs under CI load,
      // then exercise setAgentEnv across the exact 64-entry boundary.
      const initialVars: Record<string, string> = {}
      for (let i = 0; i < 63; i++) {
        initialVars[`VAR_${i}`] = `val-${i}`
      }
      await keys.applySyncSecrets({ agentEnv: { 'glm-agent': initialVars } })
      await keys.setAgentEnv('glm-agent', 'VAR_63', 'val-63')
      // Updating an existing variable at the 64-entry limit stays allowed.
      await keys.setAgentEnv('glm-agent', 'VAR_0', 'updated-0')
      // Adding a 65th variable is rejected before committing to disk.
      await expect(keys.setAgentEnv('glm-agent', 'VAR_64', 'overflow')).rejects.toMatchObject({
        code: 'invalid_params',
      })
      expect(keys.agentEnvState()['glm-agent']).toHaveLength(64)

      // Clearing one variable frees a slot for a new one.
      await keys.setAgentEnv('glm-agent', 'VAR_63', null)
      await keys.setAgentEnv('glm-agent', 'VAR_64', 'fits-now')

      const reloaded = await load()
      expect(reloaded.contentsForHost().agentEnv['glm-agent']?.VAR_0).toBe('updated-0')
      expect(reloaded.contentsForHost().agentEnv['glm-agent']?.VAR_64).toBe('fits-now')
      expect(Object.keys(reloaded.contentsForHost().agentEnv['glm-agent'] ?? {})).toHaveLength(64)
      const names = await readdir(dir)
      expect(names.some((name) => name.startsWith('market-keys.corrupt-'))).toBe(false)
    },
  )

  it(
    'enforces MAX_MARKET_SERVERS agents without corrupting the vault on reload',
    { timeout: 15_000 },
    async () => {
      const keys = await load()
      // Seed 199 agents in a single atomic commit to avoid 200 sequential fsyncs under CI load,
      // then exercise setAgentEnv across the exact 200-agent boundary.
      const initialAgents: Record<string, Record<string, string>> = {}
      for (let i = 0; i < 199; i++) {
        initialAgents[`agent-${i}`] = { API_KEY: `secret-${i}` }
      }
      await keys.applySyncSecrets({ agentEnv: initialAgents })
      await keys.setAgentEnv('agent-199', 'API_KEY', 'secret-199')
      // Updating an already-stored agent at the 200-agent limit stays allowed.
      await keys.setAgentEnv('agent-0', 'EXTRA_KEY', 'extra-0')
      // Adding a 201st distinct agent is rejected before committing.
      await expect(keys.setAgentEnv('agent-200', 'API_KEY', 'overflow')).rejects.toMatchObject({
        code: 'invalid_params',
      })

      const reloaded = await load()
      expect(Object.keys(reloaded.contentsForHost().agentEnv)).toHaveLength(200)
      expect(reloaded.contentsForHost().agentEnv['agent-0']?.EXTRA_KEY).toBe('extra-0')
      expect(reloaded.contentsForHost().agentEnv['agent-199']?.API_KEY).toBe('secret-199')
      expect(reloaded.contentsForHost().agentEnv['agent-200']).toBeUndefined()
      const names = await readdir(dir)
      expect(names.some((name) => name.startsWith('market-keys.corrupt-'))).toBe(false)
    },
  )
})

describe('applySyncSecrets store limit parity', () => {
  it('caps synced mcpValues, agentEnv, providerKeys, and botChannelSecrets to loadable limits', async () => {
    const keys = await load()
    await keys.setProviderKey('existing-provider', 'sk-existing-secret')

    const oversizedInputs: Record<string, string> = {}
    for (let i = 0; i < 70; i++) oversizedInputs[`K_${i}`] = `v-${i}`

    const oversizedMcp: Record<string, Record<string, string>> = {}
    const oversizedAgentEnv: Record<string, Record<string, string>> = {}
    for (let i = 0; i < 205; i++) {
      oversizedMcp[`srv-${i}`] = i === 0 ? oversizedInputs : { TOKEN: `tok-${i}` }
      oversizedAgentEnv[`agent-${i}`] = i === 0 ? oversizedInputs : { API_KEY: `key-${i}` }
    }

    const oversizedChannels: Record<string, string> = {}
    for (let i = 0; i < 20; i++) oversizedChannels[`field_${i}`] = `val-${i}`

    await keys.applySyncSecrets({
      mcpValues: oversizedMcp,
      agentEnv: oversizedAgentEnv,
      providerKeys: {
        'bad-line-break': 'sk-bad\nsecret',
        'good-provider': 'sk-good-secret',
      },
      botChannelSecrets: {
        bcc_0123456789abcdefABCD: oversizedChannels,
      },
    })

    // Deleting an entry and adding a replacement in the same patch works even at the limit.
    await keys.applySyncSecrets({
      agentEnv: {
        'agent-205': { API_KEY: 'replacement-key' },
        'agent-1': null,
      },
    })

    // Reloading from disk must succeed with zero quarantine and preserve existing secrets.
    const reloaded = await load()
    expect(Object.keys(reloaded.contentsForHost().agentEnv)).toHaveLength(200)
    expect(Object.keys(reloaded.contentsForHost().agentEnv['agent-0'] ?? {})).toHaveLength(64)
    expect(reloaded.contentsForHost().agentEnv['agent-1']).toBeUndefined()
    expect(reloaded.contentsForHost().agentEnv['agent-205']).toEqual({
      API_KEY: 'replacement-key',
    })
    expect(reloaded.contentsForHost().providerKeys).toEqual({
      'existing-provider': 'sk-existing-secret',
      'good-provider': 'sk-good-secret',
    })
    expect(
      Object.keys(reloaded.contentsForHost().botChannelSecrets?.bcc_0123456789abcdefABCD ?? {}),
    ).toHaveLength(16)
    // Loading the store prunes unknown servers in the background.
    await reloaded.flush()
    const names = await readdir(dir)
    expect(names.some((name) => name.startsWith('market-keys.corrupt-'))).toBe(false)
  })

  it('rejects applySyncSecrets with unavailable when loaded read-only and preserves disk file', async () => {
    const seeded = await load()
    await seeded.setProviderKey('deepseek', 'sk-keep-encrypted-on-disk')
    const originalFile = await fileText()

    const readOnlyKeys = await load({ cipher: cipher(false) })
    expect(readOnlyKeys.isReadOnly()).toBe(true)

    await expect(
      readOnlyKeys.applySyncSecrets({
        providerKeys: { openai: 'sk-remote-secret' },
      }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(readOnlyKeys.contentsForHost().providerKeys).toBeUndefined()
    expect(await fileText()).toBe(originalFile)

    const newerText = '{"version":4,"encrypted":true,"contents":"x"}'
    await writeFile(marketKeysFile(dir), newerText)
    const newerKeys = await load()
    expect(newerKeys.isReadOnly()).toBe(true)
    await expect(
      newerKeys.applySyncSecrets({
        providerKeys: { openai: 'sk-remote-secret' },
      }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(await fileText()).toBe(newerText)
  })
})

describe('the secrets of plugins in the key store', () => {
  const PLUGIN = 'p0123456789ab'
  const OTHER = 'pba9876543210'
  const SECRET = 'sk-plugin-SECRET-value'

  it('accepts only newer versions per field before persisting a synced plugin snapshot', async () => {
    const keys = await load()
    const field = (key: string, version: number) =>
      ':v2:' + key.repeat(64) + ':' + String(version).padStart(16, '0') + '-' + 'a'.repeat(36)
    const initial = {
      [field('a', 2)]: 'current',
      [field('b', 2)]: 'before',
      [field('c', 2)]: 'retain',
    }
    const apply = async (values: Record<string, string>) =>
      keys.applySyncSecrets({ pluginSecrets: { [PLUGIN]: values } })
    await apply(initial)
    await apply({ [field('a', 1)]: 'old', [field('b', 3)]: 'after', token: 'classic' })
    const expected = {
      [field('a', 2)]: 'current',
      [field('b', 3)]: 'after',
      [field('c', 2)]: 'retain',
      token: 'classic',
    }
    expect((await load()).pluginSecretsForSync()[PLUGIN]).toEqual(expected)
    for (const bad of [
      { [field('a', 2)]: 'collision' },
      { [field('a', 4)]: 'bad\nvalue' },
      { [field('a', 1) + 'bad']: 'bad' },
    ]) {
      await apply({ ...expected, ...bad })
      expect((await load()).pluginSecretsForSync()[PLUGIN]).toEqual(expected)
    }
  })

  it('checks the expected field state inside the vault write queue', async () => {
    const keys = await load()
    const prefix = ':v2:' + 'c'.repeat(64) + ':'
    const first = prefix + '0000000000000001-' + 'a'.repeat(36)
    const next = prefix + '0000000000000002-' + 'b'.repeat(36)
    const current = () => !keys.pluginSecretsForSync()[PLUGIN]
    const incoming = keys.applySyncSecrets({ pluginSecrets: { [PLUGIN]: { [first]: 'peer' } } })
    const save = keys.setPluginSecret(PLUGIN, next, 'stale', current)
    await incoming
    await expect(save).rejects.toThrow()
    expect((await load()).pluginSecretsForSync()[PLUGIN]).toEqual({ [first]: 'peer' })
  })

  it('keeps versioned readable settings out of bulk host pushes and replaces only the same field', async () => {
    const keys = await load()
    const prefix = ':v2:' + 'a'.repeat(64) + ':'
    const first = prefix + '0000000000000001-' + 'b'.repeat(36)
    const second = prefix + '0000000000000002-' + 'c'.repeat(36)
    await keys.setPluginSecret(PLUGIN, 'token', 'legacy')
    await keys.setPluginSecret(PLUGIN, first, 'retired')
    await keys.setPluginSecret(PLUGIN, second, SECRET)
    expect(pushed.at(-1)?.pluginSecrets).toEqual({ [PLUGIN]: { token: 'legacy' } })
    expect((await load()).pluginSecretsForSync()).toEqual({
      [PLUGIN]: { token: 'legacy', [second]: SECRET },
    })
    expect(await fileText()).not.toContain(SECRET)
  })

  it('keeps a secret encrypted by plugin and key, and gives it to the agent host alone', async () => {
    const keys = await load()
    await keys.setPluginSecret(PLUGIN, 'token', SECRET)
    await keys.setPluginSecret(OTHER, 'token', 'other-SECRET')
    const held = { [PLUGIN]: { token: SECRET }, [OTHER]: { token: 'other-SECRET' } }
    expect(pushed.at(-1)).toMatchObject({ pluginSecrets: held })
    expect(await fileText()).not.toContain('SECRET')
    expect((await load()).contentsForHost().pluginSecrets).toEqual(held)
    // A client is told nothing of it: neither the inputs of servers nor anything else.
    expect(keys.state()).toEqual({})
    expect(JSON.stringify(keys.agentEnvState())).not.toContain('SECRET')
  })

  it('clears one secret, or with no key every secret of the plugin, and writes no file when none is left', async () => {
    const keys = await load()
    await keys.setPluginSecret(PLUGIN, 'one', 'a')
    await keys.setPluginSecret(PLUGIN, 'two', 'b')
    await keys.setPluginSecret(PLUGIN, 'one', null)
    expect(pushed.at(-1)?.pluginSecrets).toEqual({ [PLUGIN]: { two: 'b' } })
    await keys.setPluginSecret(PLUGIN, null, null)
    expect(pushed.at(-1)?.pluginSecrets).toEqual({})
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it('keeps them through the pruning of servers, which only drops what a server no longer has', async () => {
    const keys = await load()
    await keys.setPluginSecret(PLUGIN, 'token', SECRET)
    servers = []
    keys.prune()
    await keys.flush()
    expect((await load()).contentsForHost().pluginSecrets).toEqual({ [PLUGIN]: { token: SECRET } })
  })

  it.each([
    ['an id that is no plugin', 'not-a-plugin', 'token', SECRET],
    ['a plugin that is no string', 7, 'token', SECRET],
    ['an empty key', PLUGIN, '', SECRET],
    ['a key that is no string', PLUGIN, 3, SECRET],
    ['a value that is no string', PLUGIN, 'token', 5],
    ['an empty value', PLUGIN, 'token', ''],
    ['a value past 8 KB', PLUGIN, 'token', 'x'.repeat(8193)],
    ['a value with a NUL', PLUGIN, 'token', 'a\0b'],
  ])('refuses %s and keeps nothing', async (_, id, key, value) => {
    const keys = await load()
    await expect(keys.setPluginSecret(id, key, value)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    expect(keys.contentsForHost().pluginSecrets).toEqual({})
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it('refuses to keep one where the system cannot encrypt it', async () => {
    const keys = await load({ cipher: cipher(false) })
    await expect(keys.setPluginSecret(PLUGIN, 'token', SECRET)).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(keys.contentsForHost().pluginSecrets).toEqual({})
  })

  it('reads a file from before plugins had secrets as holding none', async () => {
    const keys = await load()
    await keys.set({ serverId: github.id, values: { Authorization: TOKEN } })
    expect((await load()).contentsForHost().pluginSecrets).toEqual({})
  })
})

describe('the secrets of webhook entries in the key store', () => {
  const ENTRY = 'Wh0123456789abcdefABCD'
  const SECRET = 'whsec_SECRET-value'

  it('keeps a secret encrypted by entry, gives it to the agent host alone, and clears it', async () => {
    const keys = await load()
    await keys.setBotWebhookSecret(ENTRY, SECRET)
    expect(pushed.at(-1)?.botWebhookSecrets).toEqual({ [ENTRY]: SECRET })
    expect(await fileText()).not.toContain('SECRET')
    expect((await load()).contentsForHost().botWebhookSecrets).toEqual({ [ENTRY]: SECRET })
    expect(keys.state()).toEqual({})
    await keys.setBotWebhookSecret(ENTRY, null)
    expect(pushed.at(-1)?.botWebhookSecrets).toBeUndefined()
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it.each([
    ['an id that is no entry', 'short', SECRET],
    ['an id that is no string', 7, SECRET],
    ['a value that is no string', ENTRY, 5],
    ['an empty value', ENTRY, ''],
    ['a value past 8 KB', ENTRY, 'x'.repeat(8193)],
  ])('refuses %s and keeps nothing', async (_, id, value) => {
    const keys = await load()
    await expect(keys.setBotWebhookSecret(id, value)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    expect(keys.contentsForHost().botWebhookSecrets).toBeUndefined()
  })

  it('refuses to keep one where the system cannot encrypt it', async () => {
    const keys = await load({ cipher: cipher(false) })
    await expect(keys.setBotWebhookSecret(ENTRY, SECRET)).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(keys.contentsForHost().botWebhookSecrets).toBeUndefined()
  })
})

describe('the credentials of Bot channel connections in the key store', () => {
  const CONNECTION = 'bcc_0123456789abcdefABCD'
  const TOKEN = '123456:SECRET-token'

  it('keeps credentials encrypted by connection, gives them to the agent host alone, and clears them', async () => {
    const keys = await load()
    await keys.setBotChannelSecrets(CONNECTION, { botToken: TOKEN, empty: '' })
    expect(pushed.at(-1)?.botChannelSecrets).toEqual({ [CONNECTION]: { botToken: TOKEN } })
    expect(await fileText()).not.toContain('SECRET')
    expect((await load()).contentsForHost().botChannelSecrets).toEqual({
      [CONNECTION]: { botToken: TOKEN },
    })
    await keys.setBotChannelSecrets(CONNECTION, { appId: 'cli_1' })
    expect(pushed.at(-1)?.botChannelSecrets).toEqual({ [CONNECTION]: { appId: 'cli_1' } })
    await keys.setBotChannelSecrets(CONNECTION, null)
    expect(pushed.at(-1)?.botChannelSecrets).toBeUndefined()
    await expect(stat(marketKeysFile(dir))).rejects.toThrow()
  })

  it.each([
    ['an id that is no connection', 'Wh0123456789abcdefABCD', { botToken: TOKEN }],
    ['values that are no record', CONNECTION, 'token'],
    ['a value that is no string', CONNECTION, { botToken: 5 }],
    ['a value past 8 KB', CONNECTION, { botToken: 'x'.repeat(8193) }],
  ])('refuses %s and keeps nothing', async (_, id, values) => {
    const keys = await load()
    await expect(keys.setBotChannelSecrets(id, values)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    expect(keys.contentsForHost().botChannelSecrets).toBeUndefined()
  })

  it('refuses to keep them where the system cannot encrypt them', async () => {
    const keys = await load({ cipher: cipher(false) })
    await expect(keys.setBotChannelSecrets(CONNECTION, { botToken: TOKEN })).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(keys.contentsForHost().botChannelSecrets).toBeUndefined()
  })
})

describe('importing a discovered MCP server', () => {
  it('stores only the selected source in the key store and keeps values out of the library', async () => {
    const { McpDiscoveryService } = await import('../agent-host/marketplace/mcp-discovery')
    const { SettingsStore } = await import('./settings')
    const { installDiscoveredMcp } = await import('./mcp-install')
    const files = ['work', 'personal'].map((app) => ({
      app,
      path: join(dir, app),
      layout: 'standard' as const,
    }))
    const settings = await SettingsStore.load(dir)
    servers = settings.get().marketplace.mcp
    settings.onChange((current) => {
      servers = current.marketplace.mcp
    })
    const service = new McpDiscoveryService({
      files: () => files,
      library: () => servers,
      changed: () => {},
    })
    try {
      for (const { path, app } of files) {
        await writeFile(
          path,
          JSON.stringify({
            mcpServers: {
              notes: {
                command: 'node',
                args: ['-v'],
                env: { API_KEY: 'fixture-' + app, HOME_DIR: '${HOME}' },
              },
            },
          }),
        )
      }
      const summary = await service.scan()
      expect(JSON.stringify(summary)).not.toContain('fixture-')
      const row = summary.servers[0]!
      const entries = service.prepare([
        { id: row.id, sourceId: row.sources[0]!.id, name: 'notes', agents: ['codex'] },
      ])
      const keys = await load()
      expect(await installDiscoveredMcp(settings, keys, entries)).toBeNull()
      await settings.flush()
      const id = entries[0]!.server.id
      expect((await load()).values()).toEqual({ [id]: { API_KEY: 'fixture-work' } })
      expect(await fileText()).not.toContain('fixture-work')
      expect(await readFile(join(dir, 'settings.json'), 'utf8')).not.toContain('fixture-')
      expect(settings.get().marketplace.mcp).toMatchObject([
        {
          id,
          on: true,
          name: 'notes',
          agents: ['codex'],
          importedFrom: [{ app: 'work' }, { app: 'personal' }],
          importedWith: { app: 'work' },
          spec: {
            env: [
              { name: 'API_KEY', input: true },
              { name: 'HOME_DIR', value: '${HOME}' },
            ],
          },
        },
      ])
    } finally {
      service.stop()
    }
  })

  it('moves Codex http_headers secrets into the key store and serves them on outbound requests', async () => {
    const { McpDiscoveryService } = await import('../agent-host/marketplace/mcp-discovery')
    const { parseMarketKeys, serverHeaders } = await import('../agent-host/marketplace/servers')
    const { SettingsStore } = await import('./settings')
    const { installDiscoveredMcp } = await import('./mcp-install')
    const codexFile = {
      agentId: 'codex' as const,
      path: join(dir, 'config.toml'),
      layout: 'codex' as const,
    }
    const settings = await SettingsStore.load(dir)
    servers = settings.get().marketplace.mcp
    settings.onChange((current) => {
      servers = current.marketplace.mcp
    })
    const service = new McpDiscoveryService({
      files: () => [codexFile],
      library: () => servers,
      changed: () => {},
    })
    try {
      await writeFile(
        codexFile.path,
        [
          '[mcp_servers.cloud]',
          'url = "https://mcp.example.com/mcp"',
          'bearer_token_env_var = "CLOUD_TOKEN"',
          '',
          '[mcp_servers.cloud.http_headers]',
          'authorization = "Bearer overridden-secret"',
          '"X-Api-Key" = "codex-keychain-secret"',
          '',
          '[mcp_servers.cloud.env_http_headers]',
          '"X-Tenant" = "CLOUD_TENANT"',
        ].join('\n'),
      )
      const summary = await service.scan()
      expect(JSON.stringify(summary)).not.toContain('codex-keychain-secret')
      expect(JSON.stringify(summary)).not.toContain('overridden-secret')
      const row = summary.servers[0]!
      expect(row.sources[0]?.keys).toEqual(['X-Api-Key'])

      const entries = service.prepare([{ id: row.id, name: 'cloud', agents: ['codex'] }])
      const keys = await load()
      expect(await installDiscoveredMcp(settings, keys, entries)).toBeNull()
      await settings.flush()

      const id = entries[0]!.server.id
      const reloadedKeys = await load()
      expect(reloadedKeys.values()).toEqual({ [id]: { 'X-Api-Key': 'codex-keychain-secret' } })
      expect(await fileText()).not.toContain('codex-keychain-secret')
      expect(await readFile(join(dir, 'settings.json'), 'utf8')).not.toContain(
        'codex-keychain-secret',
      )
      const saved = settings.get().marketplace.mcp.find((entry) => entry.id === id)!
      expect(saved.spec).toMatchObject({
        type: 'http',
        url: 'https://mcp.example.com/mcp',
        headers: [
          { name: 'Authorization', value: 'Bearer ${CLOUD_TOKEN}' },
          { name: 'X-Api-Key', input: true, secret: true, required: true },
          { name: 'X-Tenant', value: '${CLOUD_TENANT}' },
        ],
      })
      const pushed = reloadedKeys.contentsForHost()
      const runtimeKeys = parseMarketKeys(pushed.values, pushed.keyTargets)!
      expect(
        serverHeaders(saved, runtimeKeys, {
          env: { CLOUD_TOKEN: 'live-bearer', CLOUD_TENANT: 'acme' },
          platform: 'darwin',
        }),
      ).toEqual({
        'X-Api-Key': 'codex-keychain-secret',
        'X-Tenant': 'acme',
        Authorization: 'Bearer live-bearer',
      })
    } finally {
      service.stop()
    }
  })

  it('imports a Codex stdio server whose env table contains empty strings alongside non-empty values', async () => {
    const { McpDiscoveryService } = await import('../agent-host/marketplace/mcp-discovery')
    const { SettingsStore } = await import('./settings')
    const { installDiscoveredMcp } = await import('./mcp-install')
    const codexFile = {
      agentId: 'codex' as const,
      path: join(dir, 'config.toml'),
      layout: 'codex' as const,
    }
    const settings = await SettingsStore.load(dir)
    servers = settings.get().marketplace.mcp
    settings.onChange((current) => {
      servers = current.marketplace.mcp
    })
    const service = new McpDiscoveryService({
      files: () => [codexFile],
      library: () => servers,
      changed: () => {},
    })
    try {
      await writeFile(
        codexFile.path,
        [
          '[mcp_servers.node_repl]',
          'command = "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl"',
          'env_vars = ["BROWSER_USE_ACCESS_EXECUTOR_ID"]',
          'startup_timeout_sec = 120.0',
          '',
          '[mcp_servers.node_repl.env]',
          'CODEX_HOME = "/Users/demo/.codex"',
          'NODE_REPL_INSTRUCTIONS_USE_CASE_BROWSER = ""',
          'NODE_REPL_INSTRUCTIONS_USE_CASE_CHROME = ""',
          'NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS = "1000"',
        ].join('\n'),
      )
      const summary = await service.scan()
      expect(summary.errors).toEqual([])
      expect(summary.servers).toHaveLength(1)
      const row = summary.servers[0]!
      expect(row.name).toBe('node_repl')
      expect(row.nameConflict).toBe(false)
      expect(row.sources[0]?.keys).toEqual([
        'CODEX_HOME',
        'NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS',
      ])

      const entries = service.prepare([{ id: row.id, name: row.name, agents: 'all' }])
      const keys = await load()
      const warnings: string[] = []
      expect(
        await installDiscoveredMcp(settings, keys, entries, {
          warn: (message) => warnings.push(message),
        }),
      ).toBeNull()
      expect(warnings).toEqual([])
      await settings.flush()

      const id = entries[0]!.server.id
      expect((await load()).values()).toEqual({
        [id]: {
          CODEX_HOME: '/Users/demo/.codex',
          NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS: '1000',
        },
      })
      const saved = settings.get().marketplace.mcp.find((entry) => entry.id === id)!
      expect(saved.spec).toEqual({
        type: 'stdio',
        command: '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl',
        args: [],
        env: [
          { name: 'CODEX_HOME', input: true, secret: true, required: true },
          { name: 'NODE_REPL_INSTRUCTIONS_USE_CASE_BROWSER', value: '' },
          { name: 'NODE_REPL_INSTRUCTIONS_USE_CASE_CHROME', value: '' },
          {
            name: 'NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS',
            input: true,
            secret: true,
            required: true,
          },
        ],
      })
    } finally {
      service.stop()
    }
  })

  it('keeps empty headers as literals while still detecting differences against non-empty secrets', async () => {
    const { McpDiscoveryService } = await import('../agent-host/marketplace/mcp-discovery')
    const files = ['first', 'second'].map((app) => ({
      app,
      path: join(dir, `empty-diff-${app}.json`),
      layout: 'standard' as const,
    }))
    const service = new McpDiscoveryService({
      files: () => files,
      library: () => [],
      changed: () => {},
    })
    try {
      await writeFile(
        files[0]!.path,
        JSON.stringify({
          mcpServers: {
            remote: {
              url: 'https://mcp.example.com/mcp',
              headers: { 'X-Empty': '', 'X-Token': '' },
            },
          },
        }),
      )
      await writeFile(
        files[1]!.path,
        JSON.stringify({
          mcpServers: {
            remote: {
              url: 'https://mcp.example.com/mcp',
              headers: { 'X-Empty': '', 'X-Token': 'live-secret' },
            },
          },
        }),
      )
      const summary = await service.scan()
      expect(summary.servers).toHaveLength(1)
      expect(summary.servers[0]!.differentKeys).toEqual(['X-Token'])
      expect(summary.servers[0]!.spec).toMatchObject({
        type: 'http',
        headers: [
          { name: 'X-Empty', value: '' },
          { name: 'X-Token', value: '' },
        ],
      })
    } finally {
      service.stop()
    }
  })
})

describe('model provider API keys', () => {
  it('keeps legacy keys marked plain when Linux offers only v10 for migration', async () => {
    const original = await load({ cipher: NO_ENCRYPTION, plainTextAllowed: true })
    await original.setProviderKey('deepseek', 'fake-original')
    const before = await fileText()
    const fallback = desktopCipher(
      {
        isAsyncEncryptionAvailable: async () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptStringAsync: async () => Buffer.from('v10-fixture'),
        decryptStringAsync: async () => {
          throw new Error('unexpected read')
        },
      },
      'linux',
    )
    const keys = await load({ cipher: fallback })
    await keys.flush()
    expect(await fileText()).toBe(before)
    expect(keys.contentsForHost().providerKeysPlainText).toBe(true)
    const unlocked = await load()
    await unlocked.flush()
    expect(unlocked.contentsForHost().providerKeysPlainText).toBeUndefined()
    expect((await load()).contentsForHost().providerKeys).toEqual({ deepseek: 'fake-original' })
  })

  it.each(['locked', 'unavailable', 'basic_text'] as const)(
    'keeps the original file read-only while the keyring is %s',
    async (state) => {
      const original = await load()
      await original.setProviderKey('deepseek', 'fake-original')
      const before = await fileText()
      const blocked: IdentityCipher = {
        ...cipher(state !== 'unavailable'),
        plainText: () => state === 'basic_text',
        decrypt: async () => {
          throw new Error('Keyring unavailable')
        },
      }
      const keys = await load({ cipher: blocked })
      expect(keys.isReadOnly()).toBe(true)
      await expect(keys.setProviderKey('deepseek', 'fake-replacement')).rejects.toMatchObject({
        code: 'unavailable',
      })
      await expect(
        keys.applySyncSecrets({ providerKeys: { deepseek: null } }),
      ).rejects.toMatchObject({ code: 'unavailable' })
      await keys.flush()
      expect(await fileText()).toBe(before)
      expect((await readdir(dir)).some((name) => name.includes('.corrupt-'))).toBe(false)
      expect((await load()).contentsForHost().providerKeys).toEqual({ deepseek: 'fake-original' })
    },
  )

  it('never writes new provider keys using basic_text, even after loading', async () => {
    let basic = false
    const keys = await load({ cipher: { ...cipher(), plainText: () => basic } })
    basic = true
    await expect(keys.setProviderKey('deepseek', 'fake-new')).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(await readdir(dir)).not.toContain('market-keys.json')
  })

  it('still quarantines invalid contents after successful decryption', async () => {
    const original = await load()
    await original.setProviderKey('deepseek', 'fake-original')
    await load({
      cipher: {
        ...cipher(),
        decrypt: async () => ({ result: 'not JSON', shouldReEncrypt: false }),
      },
    })
    expect((await readdir(dir)).some((name) => name.startsWith('market-keys.corrupt-'))).toBe(true)
  })

  async function startProviders(options?: Parameters<typeof load>[0]) {
    const keys = await load(options)
    const library = new ProviderLibrary({
      userDataPath: dir,
      saveSecretKey: (id, key, addresses, removeProvider) =>
        keys.setProviderKey(id, removeProvider ? { removeProvider } : key, addresses),
      saveHeldQueries: (id, heldQueries) => keys.setProviderKey(id, { heldQueries }),
    })
    await library.load()
    const saved = keys.contentsForHost()
    library.setSecretKeys(
      saved.providerKeys ?? {},
      saved.providerKeysPlainText,
      saved.providerQueries,
    )
    return library
  }

  it('restores held provider queries from the encrypted store after restart', async () => {
    const first = await startProviders()
    const home = 'https://relay.example/api'
    const other = 'https://other.example/v1'
    const query = '?key=fixture-opaque-query'
    const { id } = await first.create({ name: 'Relay', endpoints: { chat: home + query } })
    await first.update(id, { endpoints: { chat: other } })
    const again = await startProviders()
    await again.update(id, { endpoints: { chat: home } })
    expect(again.getForHost(id)?.endpoints.chat === home + query).toBe(true)
    expect(again.get(id)?.endpoints.chat === home).toBe(true)
    await again.update(id, { endpoints: { chat: other } })
    expect(JSON.parse(await fileText()).encrypted).toBe(true)
    const metadata = await readFile(join(dir, 'state', 'providers.json'), 'utf8')
    for (const text of [metadata, await fileText(), JSON.stringify(await again.listForSync())]) {
      expect(text.includes('fixture-opaque-query')).toBe(false)
    }
    expect((await load()).contentsForHost().providerKeys === undefined).toBe(true)
    await again.setKey(id, 'fixture-separate')
    await again.clearKey(id)
    const restored = await startProviders()
    await restored.update(id, { endpoints: { chat: home } })
    expect(restored.getForHost(id)?.endpoints.chat === home + query).toBe(true)
    await restored.update(id, { endpoints: { chat: other } })
    await restored.setKey(id, 'fixture-new')
    pushed.length = 0
    await restored.remove(id)
    expect(pushed.length).toBe(1)
    const saved = (await load()).contentsForHost()
    expect(saved.providerQueries === undefined && saved.providerKeys === undefined).toBe(true)
  })

  it('restores held queries from the owner-only daemon store', async () => {
    const options = { cipher: NO_ENCRYPTION, plainTextAllowed: true }
    const library = await startProviders(options)
    const home = 'https://relay.example/api'
    const chat = home + '?key=fixture-local'
    const { id } = await library.create({ name: 'Relay', endpoints: { chat } })
    await library.update(id, { endpoints: { chat: 'https://other.example' } })
    if (process.platform !== 'win32') expect((await stat(marketKeysFile(dir))).mode & 0o077).toBe(0)
    const restored = await startProviders(options)
    await restored.update(id, { endpoints: { chat: home } })
    expect(restored.getForHost(id)?.endpoints.chat === chat).toBe(true)
  })

  it('rolls back held queries if the provider file cannot be saved', async () => {
    const library = await startProviders()
    const home = 'https://relay.example/api'
    const chat = home + '?key=fixture-local'
    const { id } = await library.create({ name: 'Relay', endpoints: { chat } })
    await library.update(id, { endpoints: { chat: 'https://other.example' } })
    const file = join(dir, 'state', 'providers.json')
    await rename(file, file + '.original')
    await mkdir(file)
    await expect(library.update(id, { endpoints: { chat: home } })).rejects.toThrow()
    await rm(file, { recursive: true })
    await rename(file + '.original', file)
    const restored = await startProviders()
    await restored.update(id, { endpoints: { chat: home } })
    expect(restored.getForHost(id)?.endpoints.chat === chat).toBe(true)
  })

  it('keeps the address intact when the key store cannot hold its query', async () => {
    const library = await startProviders({ cipher: NO_ENCRYPTION })
    const chat = 'https://relay.example/api?key=fixture-local'
    const { id } = await library.create({ name: 'Relay', endpoints: { chat } })
    await expect(
      library.update(id, { endpoints: { chat: 'https://other.example' } }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(library.getForHost(id)?.endpoints.chat === chat).toBe(true)
    expect(await readdir(dir)).not.toContain('market-keys.json')
  })

  it('does not attach orphaned queries to a new provider reusing the id', async () => {
    const library = await startProviders()
    const home = 'https://relay.example'
    const { id } = await library.create({
      name: 'Relay',
      endpoints: { chat: 'https://other.example' },
    })
    // A deletion can be interrupted after removing the metadata but before clearing the store.
    library.setSecretKeys({}, false, { [id]: { ['chat:' + home]: home + '/?key=fixture-orphan' } })
    await library.update(id, { endpoints: { chat: home + '/v1' } })
    expect(library.getForHost(id)?.endpoints.chat === home + '/v1').toBe(true)
  })

  it('retries an unsaved provider credential removal after the key store recovers', async () => {
    let available = true
    const library = await startProviders({
      cipher: { ...cipher(), available: async () => available },
    })
    const { id } = await library.create({
      name: 'Relay',
      endpoints: { chat: 'https://relay.example/api?key=fixture-held-query' },
      apiKey: 'fixture-api-key',
    })
    await library.update(id, { endpoints: { chat: 'https://other.example/api' } })

    available = false
    await expect(library.remove(id)).rejects.toMatchObject({ code: 'unavailable' })
    const host = pushed.at(-1)!
    expect(host.providerKeys?.[id] === undefined && host.providerQueries?.[id] === undefined).toBe(
      true,
    )
    const previous = (await load()).contentsForHost()
    expect(Boolean(previous.providerKeys?.[id] && previous.providerQueries?.[id])).toBe(true)

    available = true
    await library.remove(id)
    const saved = (await load()).contentsForHost()
    expect.soft(saved.providerKeys?.[id] === undefined).toBe(true)
    expect.soft(saved.providerQueries?.[id] === undefined).toBe(true)
    available = false
    await library.remove(id)
  })

  it('encrypts provider keys on desktop, persists across reloads, and clears cleanly', async () => {
    const keys = await load()
    await keys.setProviderKey('deepseek', 'sk-provider-secret-7f3a')
    expect(keys.contentsForHost().providerKeys).toEqual({ deepseek: 'sk-provider-secret-7f3a' })
    expect(keys.contentsForHost().providerKeysPlainText).toBeUndefined()
    expect(await fileText()).not.toContain('sk-provider-secret-7f3a')

    const reloaded = await load()
    expect(reloaded.contentsForHost().providerKeys).toEqual({
      deepseek: 'sk-provider-secret-7f3a',
    })

    await reloaded.setProviderKey('deepseek', null)
    expect(reloaded.contentsForHost().providerKeys).toBeUndefined()
    expect((await load()).contentsForHost().providerKeys).toBeUndefined()
  })

  it('keeps the addresses a key was entered for, and those a sync brings with one (#9003)', async () => {
    const keys = await load()
    const addresses = (): unknown => keys.contentsForHost().providerKeyAddresses
    await keys.setProviderKey('own', 'sk-own-7f3a', [
      'https://b.example.com',
      'https://a.example.com',
    ])
    await keys.setProviderKey('unknown', 'sk-unknown-7f3a')
    const own = ['https://a.example.com', 'https://b.example.com']
    expect((await load()).contentsForHost().providerKeyAddresses).toEqual({ own, unknown: [] })

    await keys.applySyncSecrets({
      providerKeys: { own: 'sk-own-7f3a', unknown: 'sk-unknown-7f3a', earlier: 'sk-earlier-7f3a' },
    })
    expect(addresses()).toEqual({ own, unknown: [], earlier: [] })

    // The same key confirmed elsewhere adds to its addresses; another key starts over.
    await keys.applySyncSecrets({
      providerKeys: { own: 'sk-own-7f3a', unknown: 'sk-other-7f3a' },
      providerKeyAddresses: {
        own: ['https://c.example.com'],
        unknown: ['https://d.example.com'],
      },
    })
    expect(addresses()).toEqual({
      own: [...own, 'https://c.example.com'],
      unknown: ['https://d.example.com'],
      earlier: [],
    })
    await keys.applySyncSecrets({ providerKeys: { own: 'sk-new-7f3a', unknown: null } })
    expect(addresses()).toEqual({ own: [], earlier: [] })
  })

  it('stores provider keys in an owner-only file when plainTextAllowed (daemon) and refuses when encryption is required', async () => {
    const strict = await load({ cipher: cipher(false), plainTextAllowed: false })
    await expect(strict.setProviderKey('deepseek', 'sk-strict-12345678')).rejects.toMatchObject({
      code: 'unavailable',
    })

    const daemon = await load({ cipher: cipher(false), plainTextAllowed: true })
    await daemon.setProviderKey('deepseek', 'sk-daemon-12345678')
    expect(daemon.contentsForHost().providerKeys).toEqual({ deepseek: 'sk-daemon-12345678' })
    expect(daemon.contentsForHost().providerKeysPlainText).toBe(true)
    const reloaded = await load({ cipher: cipher(false), plainTextAllowed: true })
    expect(reloaded.contentsForHost().providerKeys).toEqual({ deepseek: 'sk-daemon-12345678' })
    expect(reloaded.contentsForHost().providerKeysPlainText).toBe(true)
  })
})

describe('removing a Bot manual MCP server and clicking Undo', () => {
  it('restores secrets and key targets when a Bot-only manual server is uninstalled and undone', async () => {
    const { botToolOf } = await import('@shared/bot-tools')
    const { BotLibrary } = await import('../agent-host/host/bot-library')
    const { installDiscoveredMcp } = await import('./mcp-install')
    const { SettingsStore } = await import('./settings')

    const settings = await SettingsStore.load(dir)
    servers = settings.get().marketplace.mcp
    const keys = await load()
    await keys.flush()
    settings.onChange((current, changed) => {
      servers = current.marketplace.mcp
      if (changed.has('marketplace')) keys.prune()
    })

    const manual: MarketServer = {
      id: 'manual:11111111-2222-4333-8444-555555555555',
      name: 'bot-secret',
      title: 'bot-secret',
      source: 'manual',
      version: null,
      agents: [],
      on: true,
      spec: {
        type: 'stdio',
        command: 'node',
        args: ['bot-server.js'],
        env: [{ name: 'API_KEY', input: true, secret: true, required: true }],
      },
    }
    expect(
      await installDiscoveredMcp(settings, keys, [
        { server: manual, secrets: { API_KEY: 'sk-bot-only-secret' } },
      ]),
    ).toBeNull()
    await keys.flush()
    expect(keys.values()).toEqual({ [manual.id]: { API_KEY: 'sk-bot-only-secret' } })

    // Bot removes the tool with uninstall: true -> BotLibrary.released removes it from settings.
    const library = new BotLibrary({
      library: () => settings.get().marketplace,
      change: async (marketplace) => {
        settings.update({ marketplace })
      },
    })
    await library.released([botToolOf('mcp', manual)], [])
    await keys.flush()
    expect(settings.get().marketplace.mcp).toEqual([])
    expect(keys.values()).toEqual({})

    // Undo puts the same manual server back into settings; keys and targets return unheld.
    settings.update({ marketplace: { mcpEdit: { put: [manual] } } })
    await keys.flush()
    expect(keys.values()).toEqual({ [manual.id]: { API_KEY: 'sk-bot-only-secret' } })
    const pushedNow = keys.contentsForHost()
    expect(
      heldKeys(manual, parseMarketKeys(pushedNow.values, pushedNow.keyTargets)?.get(manual.id)),
    ).toEqual([])
  })

  it('still holds secrets for reconfirmation when install() updates an existing server without secrets', async () => {
    const keys = await load()
    await keys.flush()
    const before: MarketServer = {
      id: 'manual:22222222-3333-4444-8555-666666666666',
      name: 'endpoint-server',
      title: 'endpoint-server',
      source: 'manual',
      version: null,
      agents: [],
      on: true,
      spec: {
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: [
          { name: 'API_KEY', input: true, secret: true, required: true },
          { name: 'ENDPOINT', input: true, secret: false, required: true },
        ],
      },
    }
    await keys.install(
      [{ server: before, secrets: { API_KEY: 'sk-existing', ENDPOINT: 'https://a.example' } }],
      () => {
        servers = [...servers, before]
      },
    )
    keys.prune()
    await keys.flush()

    // Removing the non-secret ENDPOINT input must still hold API_KEY for reconfirmation on prune().
    const changed: MarketServer = {
      ...before,
      spec: {
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: [{ name: 'API_KEY', input: true, secret: true, required: true }],
      },
    }
    await keys.install([{ server: changed, secrets: {} }], () => {
      servers = servers.map((s) => (s.id === changed.id ? changed : s))
    })
    keys.prune()
    await keys.flush()
    const pushedNow = keys.contentsForHost()
    expect(
      heldKeys(changed, parseMarketKeys(pushedNow.values, pushedNow.keyTargets)?.get(changed.id)),
    ).toEqual(['API_KEY'])
  })
})

describe('app names for MCP servers in settings', () => {
  const existing = { ...github, name: 'yuyu' }
  const put = (server: MarketServer) => ({ marketplace: { mcpEdit: { put: [server] } } })

  async function syncedServer(server: MarketServer) {
    const store = await SettingsStore.load(dir)
    const patch = { marketplace: { mcp: [server] } }
    applyIsolatedSettingsPatch(store, patch, new Map(), { onSettingFailed: () => {} })
    expect(store.get().marketplace.mcp).toMatchObject([server])
    return store
  }

  async function saveLinearScope(store: SettingsStore) {
    const remaining = store.get().marketplace.mcp
    expect(remaining).toMatchObject([linear])
    const projects = { mode: 'only' as const, paths: [dir] }
    const mcpProjects = mcpProjectsEdit(remaining[0]!, projects)
    await store.saveMcpProjects({ marketplace: { mcpProjects } }, (apply) => apply())
    const scoped = { ...linear, projects }
    expect(store.get().marketplace.mcp).toMatchObject([scoped])
    return scoped
  }

  it('restores a server and its keys alongside a saved project scope', async () => {
    const item = { ...github, name: 'kettu_notes' }
    const store = await syncedServer(item)
    store.update(put(linear))
    servers = store.get().marketplace.mcp
    const keys = await load()
    store.onChange((current, changed) => {
      servers = current.marketplace.mcp
      if (changed.has('marketplace')) keys.prune()
    })
    await keys.set({ serverId: item.id, values: { Authorization: TOKEN } })
    store.update({ marketplace: { mcpEdit: { remove: [item.id] } } })
    await keys.flush()
    expect(keys.values()).toEqual({})
    const scoped = await saveLinearScope(store)
    const patch = put(item)
    const preview = mergeSettings(store.get(), patch).marketplace.mcp
    expect(preview.find(({ id }) => id === item.id)).toMatchObject(item)
    expect(preview.find(({ id }) => id === scoped.id)).toMatchObject(scoped)
    store.update(patch)
    await keys.flush()
    expect(servers.find(({ id }) => id === item.id)).toMatchObject(item)
    expect(servers.find(({ id }) => id === scoped.id)).toMatchObject(scoped)
    expect(keys.values()).toEqual({ [item.id]: { Authorization: TOKEN } })
    await store.flush()
  })

  it('keeps the original Undo deadline across a project scope edit', async () => {
    const item = { ...github, name: 'yuyu_x' }
    const store = await syncedServer(item)
    store.update(put(linear))
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      store.update({ marketplace: { mcpEdit: { remove: [item.id] } } })
      clock.mockReturnValue(now + UNINSTALL_HOLD_MS / 2)
      const scoped = await saveLinearScope(store)
      clock.mockReturnValue(now + UNINSTALL_HOLD_MS - 1)
      const patch = put(item)
      const preview = mergeSettings(store.get(), patch).marketplace.mcp
      expect(preview.find(({ id }) => id === item.id)).toMatchObject(item)
      clock.mockReturnValue(now + UNINSTALL_HOLD_MS)
      expect(() => mergeSettings(store.get(), patch)).toThrow(/reserved/)
      expect(() => store.update(patch)).toThrow(/reserved/)
      expect(store.get().marketplace.mcp).toMatchObject([scoped])
    } finally {
      clock.mockRestore()
      await store.flush()
    }
  })

  it.each(['kettu_notes', 'yuyu_x', 'yuyu', 'yuyu-code', 'yuyu_code'])(
    'restores a synced server named %s and its keys through Undo',
    async (name) => {
      const item = { ...github, name }
      const store = await syncedServer(item)
      servers = store.get().marketplace.mcp
      const keys = await load()
      store.onChange((current, changed) => {
        servers = current.marketplace.mcp
        if (changed.has('marketplace')) keys.prune()
      })
      await keys.set({ serverId: item.id, values: { Authorization: TOKEN } })
      store.update({ marketplace: { mcpEdit: { remove: [item.id] } } })
      await keys.flush()
      expect(servers).toEqual([])
      expect(keys.values()).toEqual({})
      store.update({ cloud: { enabled: !store.get().cloud.enabled } })
      const patch = put(item)
      expect(mergeSettings(store.get(), patch).marketplace.mcp).toMatchObject([item])
      expect(store.get().marketplace.mcp).toEqual([])
      store.update(patch)
      await keys.flush()
      expect(servers).toMatchObject([item])
      expect(keys.values()).toEqual({ [item.id]: { Authorization: TOKEN } })
      store.update({ marketplace: { mcp: [] } })
      await keys.flush()
      store.update(patch)
      await keys.flush()
      expect(servers).toMatchObject([item])
      expect(keys.values()).toEqual({ [item.id]: { Authorization: TOKEN } })
      await store.flush()
    },
  )

  it('keeps the built-in server id out of synced marketplace names', async () => {
    const store = await SettingsStore.load(dir)
    const patch = put({ ...github, name: 'kettu' })
    expect(() => store.update(patch, { synced: true })).toThrow(/not "kettu"/)
    expect(store.get().marketplace.mcp).toEqual([])
  })

  it('limits Undo to the removed server id and name in the same settings store', async () => {
    const item = { ...github, name: 'kettu_notes' }
    const store = await syncedServer(item)
    store.update({ marketplace: { mcp: [] } })
    await store.flush()
    const other = await SettingsStore.load(dir)
    expect(() => other.update(put(item))).toThrow(/reserved/)
    expect(() => store.update(put({ ...linear, name: item.name }))).toThrow(/reserved/)
    expect(() => store.update(put({ ...item, name: 'yuyu_x' }))).toThrow(/reserved/)
    store.update(put(item))
    store.update(put(github))
    expect(() => store.update(put(item))).toThrow(/reserved/)
    store.update({ marketplace: { mcp: [] } })
    expect(() => store.update(put(item))).toThrow(/reserved/)
    await store.flush()
  })

  it('expires the reserved name at the end of the uninstall hold', async () => {
    const item = { ...github, name: 'yuyu_x' }
    const store = await syncedServer(item)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      store.update({ marketplace: { mcpEdit: { remove: [item.id] } } })
      clock.mockReturnValue(now + UNINSTALL_HOLD_MS - 1)
      expect(mergeSettings(store.get(), put(item)).marketplace.mcp).toMatchObject([item])
      clock.mockReturnValue(now + UNINSTALL_HOLD_MS)
      expect(() => store.update(put(item))).toThrow(/reserved/)
    } finally {
      clock.mockRestore()
      await store.flush()
    }
  })

  it('keeps a saved server through edits, key changes and reload until removed', async () => {
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ version: 1, marketplace: { mcp: [existing] } }),
    )
    const store = await SettingsStore.load(dir)
    const saved = () => store.get().marketplace.mcp
    expect(saved()).toMatchObject([existing])
    servers = saved()
    const keys = await load()
    const set = (value: string) =>
      keys.set({ serverId: existing.id, values: { Authorization: value } })
    await set('first')
    store.update({ cloud: { enabled: false } })
    store.update({ marketplace: { mcpEdit: { put: [{ ...existing, on: false }] } } })
    expect(saved()[0]?.on).toBe(false)
    const upgraded = { ...existing, version: '2.0.0' }
    store.update({ marketplace: { mcp: [upgraded] } })
    servers = saved()
    await set('second')
    await store.flush()
    const again = await SettingsStore.load(dir)
    servers = again.get().marketplace.mcp
    expect(servers).toMatchObject([upgraded])
    expect((await load()).values()[existing.id]).toEqual({ Authorization: 'second' })
    again.update({ marketplace: { mcpEdit: { remove: [existing.id] } } })
    await again.flush()
    expect((await SettingsStore.load(dir)).get().marketplace.mcp).toEqual([])
  })

  it.each([
    'yuyu',
    'yuyu-code',
    'yuyu_code',
    'kettu_notes',
    'yuyu_x',
    'kettu_',
    'kettu_kettu_a',
    'kettu_yuyu',
  ])('reserves %s on additions and renames only', async (name) => {
    const store = await SettingsStore.load(dir)
    const item = { ...github, name }
    const whole = { marketplace: { mcp: [item] } }
    const edit = { marketplace: { mcpEdit: { put: [item] } } }
    for (const before of [[], [github]]) {
      store.update({ marketplace: { mcp: before } })
      expect(() => store.update(edit)).toThrow(/reserved/)
      expect(() => store.update(whole)).toThrow(/reserved/)
    }
    applyIsolatedSettingsPatch(store, whole, new Map(), { onSettingFailed: () => {} })
    expect(store.get().marketplace.mcp).toMatchObject([item])
    store.update(edit)
    const changed = { ...item, on: !item.on, title: 'Updated' }
    store.update({ marketplace: { mcpEdit: { put: [changed] } } })
    expect(store.get().marketplace.mcp).toMatchObject([changed])
    await store.flush()
  })
})
