// Which credentials an agent's own configuration file holds while a model provider is written to it
// for use in a terminal, and what is left there afterwards (#1287).

import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentProvidersConfig } from '@shared/agent-providers'
import {
  configBackupsLedgerFile,
  MAX_CONFIG_BACKUPS,
  pruneSealedBackups,
  SealedConfigBackups,
  type SealedConfigBackupLedger,
} from '../config-backup'
import { terminalConfigPath } from './adapters'
import { ProviderLibrary } from './library'
import { AgentProviderManager } from './manager'
import { createHostProviderLibraryPort, type ImportProviderPayload } from './port'

const LOCAL = 'http://127.0.0.1:11434'
const REMOTE = 'https://relay.example.com'
const KEY = 'sk-test-fixture-000000'
const PLACEHOLDER = 'local-no-key'

/** What the user had in Claude Code's settings, for another address. */
const OWN = {
  theme: 'dark',
  apiKeyHelper: '/usr/local/bin/own-key',
  env: {
    FOO: 'bar',
    ANTHROPIC_BASE_URL: 'https://own.example.com',
    ANTHROPIC_API_KEY: 'sk-test-fixture-111111',
    ANTHROPIC_CUSTOM_HEADERS: 'x-own: sk-test-fixture-222222',
    ANTHROPIC_MODEL: 'own-model',
  },
}

const homes: string[] = []

afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
})

async function terminalOf(agentId: 'claude-code' | 'pi', own?: object) {
  const home = await mkdtemp(path.join(tmpdir(), 'terminal-credentials-'))
  homes.push(home)
  const place = { agentId, harnessId: agentId, env: {}, platform: 'darwin', home } as const
  const file = terminalConfigPath(place)!
  await mkdir(path.dirname(file), { recursive: true })
  if (own) await writeFile(file, JSON.stringify(own, null, 2))

  const library = new ProviderLibrary({ userDataPath: home, saveSecretKey: async () => {} })
  await library.load()
  const port = createHostProviderLibraryPort(library)
  const ledger = path.join(home, 'backups.json')
  const copies = path.join(home, 'backups')
  const sealKey = randomBytes(32)
  let config: AgentProvidersConfig = { bindings: [] }
  const start = (): AgentProviderManager =>
    new AgentProviderManager({
      home,
      platform: 'darwin',
      port,
      agents: {
        harnessOf: () => agentId,
        nameOf: () => agentId,
        envOf: () => ({}),
        configDirOf: () => null,
        listAgentIds: () => [agentId],
      },
      persistence: {
        read: () => config,
        write: async (_, next) => {
          config = next
        },
        readAll: () => ({ [agentId]: config }),
      },
      backups: new SealedConfigBackups({
        folder: copies,
        ledger: configBackupsLedgerFile(ledger, () => {}),
        log: () => {},
        key: () => sealKey,
      }),
    })
  let manager = start()

  const update = (providerId: string, change: { mainModel?: string; enabled?: boolean }) => {
    const { enabled, ...rest } = change
    const terminal = enabled === undefined ? {} : { terminal: { enabled } }
    return manager.updateBinding(agentId, { providerId, ...rest, ...terminal })
  }
  return {
    file,
    manager: () => manager,
    /** Starts over without the sealed copies of what the file held, or without their record. */
    async forget(lost: 'record' | 'copies'): Promise<void> {
      await rm(lost === 'record' ? ledger : copies, { recursive: true })
      manager = start()
    },
    /** Adds a provider and gives it to the agent. */
    async add(url: string, provider: Partial<ImportProviderPayload> = {}): Promise<string> {
      const { id } = await port.importProvider({
        name: 'Provider',
        endpoints: { anthropic: url },
        models: [{ id: 'model-a' }, { id: 'model-b' }],
        ...provider,
      })
      const bound = config.bindings.map(({ providerId }) => ({ providerId }))
      await manager.setSelectedProviders(agentId, [...bound, { providerId: id }])
      return id
    },
    /** Starts over with the record as older versions kept it, which did not say what is whose. */
    async age(): Promise<void> {
      const record = JSON.parse(await readFile(ledger, 'utf8')) as SealedConfigBackupLedger
      const bucket = record.agents[agentId]!
      bucket.backups = pruneSealedBackups(bucket.backups).kept
      for (const backup of bucket.backups) delete backup.own
      await writeFile(ledger, JSON.stringify(record))
      manager = start()
    },
    write: (id: string) => update(id, { enabled: true }),
    choose: (id: string, mainModel: string) => update(id, { mainModel }),
    /** Changes the binding more often than copies are kept. */
    async chooseOften(id: string): Promise<void> {
      for (let i = 0; i <= MAX_CONFIG_BACKUPS; i++) {
        await update(id, { mainModel: i % 2 === 0 ? 'model-b' : 'model-a' })
      }
    },
    takeBack: (id: string) => update(id, { enabled: false }),
    text: () => readFile(file, 'utf8'),
    read: async () => JSON.parse(await readFile(file, 'utf8')),
  }
}

describe('a provider in the terminal configuration of Claude Code', () => {
  // Without any credential Claude Code says it is not logged in, or sends the sign-in it has.
  it.each([
    ['takes no key', LOCAL, { authKind: 'none' }],
    ['takes no key, on another computer', REMOTE, { authKind: 'none' }],
    ['is on this computer and has no key', LOCAL, { authKind: 'bearer' }],
  ] as const)('gets a placeholder and no other key when it %s', async (_, url, provider) => {
    const terminal = await terminalOf('claude-code', OWN)
    await terminal.write(await terminal.add(url, provider))

    const { apiKeyHelper, env } = await terminal.read()
    expect(env).toMatchObject({
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_AUTH_TOKEN: PLACEHOLDER,
      // Empty rather than left out, which is what keeps those of the shell from being used.
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_CUSTOM_HEADERS: '',
    })
    expect(apiKeyHelper).toBe('')
    expect(await terminal.text()).not.toContain('sk-test-fixture')
  })

  it.each([
    ['bearer', { ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_API_KEY: '' }],
    ['x-api-key', { ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_API_KEY: KEY }],
  ] as const)('gets its own key alone when that goes out as %s', async (authKind, expected) => {
    const terminal = await terminalOf('claude-code', OWN)
    await terminal.write(await terminal.add(REMOTE, { authKind, key: KEY }))

    const { apiKeyHelper, env } = await terminal.read()
    expect(env).toMatchObject({ ...expected, ANTHROPIC_CUSTOM_HEADERS: '' })
    expect(apiKeyHelper).toBe('')
  })

  it('gets no placeholder when its own headers sign it in, which one would replace', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const headers = { Authorization: `Bearer ${KEY}` }
    await terminal.write(await terminal.add(LOCAL, { authKind: 'none', headers }))
    expect((await terminal.read()).env).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_CUSTOM_HEADERS: `Authorization: Bearer ${KEY}`,
    })
  })

  it('is refused when it needs a key and has none', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(REMOTE, { authKind: 'bearer' })
    await expect(terminal.write(id)).rejects.toThrow('No API key is stored for Provider')
    expect(await terminal.read()).toEqual(OWN)
  })

  it('leaves what the user had there when it is taken back', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const local = await terminal.add(LOCAL, { authKind: 'none' })
    const remote = await terminal.add(REMOTE, { authKind: 'x-api-key', key: KEY })
    await terminal.write(local)
    await terminal.chooseOften(local)
    expect((await terminal.read()).env.ANTHROPIC_MODEL).toBe('model-b')
    // The other one takes its place.
    await terminal.write(remote)
    expect((await terminal.read()).env.ANTHROPIC_API_KEY).toBe(KEY)
    await terminal.takeBack(remote)
    expect(await terminal.read()).toEqual(OWN)
  })

  describe('written once more, over what the user has there by now', () => {
    const NOW = { ...OWN, env: { ...OWN.env, ANTHROPIC_API_KEY: 'sk-test-fixture-333333' } }
    const REMOVED = { theme: 'dark', env: { FOO: 'bar' } }

    async function again() {
      const terminal = await terminalOf('claude-code', OWN)
      const id = await terminal.add(LOCAL, { authKind: 'none' })
      await terminal.write(id)
      await terminal.takeBack(id)
      await writeFile(terminal.file, JSON.stringify(NOW))
      await terminal.write(id)
      return { terminal, id }
    }

    it('leaves that, not what they had the first time', async () => {
      const { terminal, id } = await again()
      await terminal.takeBack(id)
      expect(await terminal.read()).toEqual(NOW)
    })

    it('leaves that after more changes than copies are kept', async () => {
      const { terminal, id } = await again()
      await terminal.chooseOften(id)
      await terminal.takeBack(id)
      expect(await terminal.read()).toEqual(NOW)
    })

    it('leaves that when an older version wrote it', async () => {
      const { terminal, id } = await again()
      await terminal.age()
      await terminal.choose(id, 'model-b')
      await terminal.takeBack(id)
      expect(await terminal.read()).toEqual(NOW)
    })

    it('is only removed when an older version no longer has a copy of that', async () => {
      const { terminal, id } = await again()
      await terminal.chooseOften(id)
      await terminal.age()
      await terminal.takeBack(id)
      expect(await terminal.read()).toEqual(REMOVED)
    })
  })

  it('leaves what the user has there after they took it out by hand', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    await writeFile(terminal.file, JSON.stringify({ theme: 'light' }))
    await terminal.takeBack(id)
    await terminal.write(id)
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({ theme: 'light' })
  })

  it('leaves nothing of its own when the user had nothing there', async () => {
    const terminal = await terminalOf('claude-code', { theme: 'dark' })
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({ theme: 'dark' })
  })

  it('keeps a key command the user added while it was there', async () => {
    const terminal = await terminalOf('claude-code', { theme: 'dark' })
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    const { apiKeyHelper } = OWN
    await writeFile(terminal.file, JSON.stringify({ ...(await terminal.read()), apiKeyHelper }))
    await terminal.choose(id, 'model-b')
    expect((await terminal.read()).apiKeyHelper).toBe('')
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({ theme: 'dark', apiKeyHelper })
  })

  it.each(['record', 'copies'] as const)(
    'is gone once taken back, though the %s of what the file held cannot be read',
    async (lost) => {
      const terminal = await terminalOf('claude-code', OWN)
      const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
      await terminal.write(id)
      await terminal.forget(lost)
      await terminal.choose(id, 'model-b')
      await terminal.takeBack(id)
      expect(await terminal.read()).toEqual({ theme: 'dark', env: { FOO: 'bar' } })
    },
  )

  it('is not found in the file as one with a key', async () => {
    const terminal = await terminalOf('claude-code')
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    await terminal.manager().setSelectedProviders('claude-code', [{ providerId: id }])
    // The provider is the agent's own, so there is nothing to import.
    expect(await terminal.manager().discoverForAgent('claude-code')).toEqual([])

    const other = await terminalOf('claude-code', await terminal.read())
    expect(await other.manager().discoverForAgent('claude-code')).toMatchObject([
      { baseUrl: LOCAL, authKind: 'none', keyField: null, keyFound: false, keyLast4: null },
    ])
  })
})

describe('a provider in the terminal configuration of Pi', () => {
  const providerOf = async (url: string, provider: Partial<ImportProviderPayload>) => {
    const terminal = await terminalOf('pi')
    await terminal.write(await terminal.add(url, provider))
    return Object.values((await terminal.read()).providers)
  }

  // Pi answers "No API key found" for a provider that names none.
  it.each([
    ['takes no key', LOCAL, { authKind: 'none' }],
    ['takes no key, on another computer', REMOTE, { authKind: 'none' }],
    ['is on this computer and has no key', LOCAL, { authKind: 'bearer' }],
  ] as const)('gets a placeholder when it %s', async (_, url, provider) => {
    expect(await providerOf(url, provider)).toMatchObject([{ baseUrl: url, apiKey: PLACEHOLDER }])
  })

  it('gets its key when it has one, and is refused when it needs one', async () => {
    const authKind = 'x-api-key'
    expect(await providerOf(REMOTE, { authKind, key: KEY })).toMatchObject([{ apiKey: KEY }])
    await expect(providerOf(REMOTE, { authKind })).rejects.toThrow('No API key is stored')
  })
})
