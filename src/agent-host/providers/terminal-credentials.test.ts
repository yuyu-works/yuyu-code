// Which credentials an agent's own configuration file holds while a model provider is written to it
// for use in a terminal, and what is left there afterwards (#1287).

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import type { AgentProvidersConfig } from '@shared/agent-providers'
import {
  configBackupsLedgerFile,
  MAX_CONFIG_BACKUPS,
  readTextIfExists,
  SealedConfigBackups,
  type SealedConfigBackupLedger,
} from '../config-backup'
import { observeStorageWrites } from '../storage'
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

function onNextLedgerWrite(ledger: string, run: () => void) {
  const stop = observeStorageWrites(path.dirname(ledger), ({ file }) => {
    if (file !== ledger) return
    stop()
    run()
  })
  onTestFinished(stop)
}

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
  let sealKey = randomBytes(32)
  const warnings: string[] = []
  const log = (level: string, message: string) => {
    if (level === 'warn') warnings.push(message)
  }
  let config: AgentProvidersConfig = { bindings: [] }
  const start = (): AgentProviderManager =>
    new AgentProviderManager({
      home,
      platform: 'darwin',
      port,
      log,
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
        log,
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
    ledger,
    copies,
    port,
    warnings,
    rotateBackupKey: () => {
      sealKey = randomBytes(32)
      manager = start()
    },
    repeatClear: async (id: string) => {
      const saved = config
      await update(id, { enabled: false })
      config = saved
      manager = start()
      await update(id, { enabled: false })
    },
    restart: () => {
      manager = start()
    },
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
      record.agents[agentId] = { backups: record.agents[agentId]!.backups }
      await writeFile(ledger, JSON.stringify(record))
      manager = start()
    },
    write: (id: string) => update(id, { enabled: true }),
    /** Restart with only the ledger change committed. */
    async interruptWrite(id: string) {
      const before = await readFile(file, 'utf8')
      const saved = config
      await update(id, { enabled: true })
      await writeFile(file, before)
      config = saved
      manager = start()
    },
    choose: (id: string, mainModel: string) => update(id, { mainModel }),
    /** Changes the binding more often than copies are kept. */
    async chooseOften(id: string): Promise<void> {
      for (let i = 0; i < MAX_CONFIG_BACKUPS + 5; i++) {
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

    it('clears only the legacy settings without a takeover record', async () => {
      const { terminal, id } = await again()
      await terminal.age()
      await terminal.takeBack(id)
      expect(await terminal.read()).toEqual({ ...REMOVED, apiKeyHelper: '' })
    })
  })

  it.each(['model', 'provider'])('clears a legacy binding after a %s change', async (change) => {
    const own = { apiKeyHelper: OWN.apiKeyHelper, env: { FOO: 'bar' } }
    const terminal = await terminalOf('claude-code', own)
    const a = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    const b = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(a)
    // The previous version left the helper alone and only set the active credential.
    const settings = await terminal.read()
    settings.apiKeyHelper = own.apiKeyHelper
    delete settings.env.ANTHROPIC_API_KEY
    delete settings.env.ANTHROPIC_CUSTOM_HEADERS
    await writeFile(terminal.file, JSON.stringify(settings))
    await terminal.age()

    if (change === 'model') await terminal.choose(a, 'model-b')
    else await terminal.write(b)
    expect((await terminal.read()).apiKeyHelper).toBe('')
    await terminal.takeBack(change === 'model' ? a : b)
    expect(await terminal.read()).toEqual(own)
  })

  it('clears the terminal settings when the backup key has changed', async () => {
    const own = { env: { FOO: 'bar' } }
    const terminal = await terminalOf('claude-code', own)
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    terminal.rotateBackupKey()
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual(own)
    expect(terminal.warnings).toHaveLength(1)
  })

  it('leaves a different symlink target untouched', async () => {
    const terminal = await terminalOf('claude-code')
    const a = terminal.file + '.a'
    const b = terminal.file + '.b'
    const other = { env: { ANTHROPIC_MODEL: 'other' } }
    await writeFile(a, JSON.stringify(OWN))
    await writeFile(b, JSON.stringify(other))
    await symlink(a, terminal.file)
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    await unlink(terminal.file)
    await symlink(b, terminal.file)
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual(other)
  })

  it.each([false, true])('keeps address and helper together (rewrite: %s)', async (rewrite) => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    const current = await terminal.read()
    current.env.ANTHROPIC_BASE_URL = LOCAL
    current.apiKeyHelper = 'another-helper'
    current.env.ANTHROPIC_MODEL = 'edited'
    await writeFile(terminal.file, JSON.stringify(current))
    if (rewrite) await terminal.chooseOften(id)
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({
      theme: 'dark',
      apiKeyHelper: 'another-helper',
      env: { FOO: 'bar', ANTHROPIC_BASE_URL: LOCAL, ANTHROPIC_MODEL: 'edited' },
    })
  })

  it.each([false, true])('keeps the original matching address (rewrite: %s)', async (rewrite) => {
    const env = { ANTHROPIC_BASE_URL: REMOTE }
    const terminal = await terminalOf('claude-code', { env })
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    const current = await terminal.read()
    current.apiKeyHelper = 'another-helper'
    await writeFile(terminal.file, JSON.stringify(current))
    if (rewrite) await terminal.choose(id, 'model-b')
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({ env, apiKeyHelper: 'another-helper' })
  })

  it.each([false, true])('drops a matching token at a new URL (rewrite: %s)', async (rewrite) => {
    const terminal = await terminalOf('claude-code', {
      env: { ANTHROPIC_BASE_URL: LOCAL, ANTHROPIC_AUTH_TOKEN: KEY },
    })
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    const current = await terminal.read()
    current.env.ANTHROPIC_CUSTOM_HEADERS = 'x-user: edited'
    await writeFile(terminal.file, JSON.stringify(current))
    if (rewrite) await terminal.choose(id, 'model-b')
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({ env: { ANTHROPIC_CUSTOM_HEADERS: 'x-user: edited' } })
  })

  it('preserves user settings across short terminal sequences', async () => {
    const steps = ['A', 'B', 'off', 'restore', 'interrupt', 'restart'] as const
    type Step = (typeof steps)[number]
    const own = { ...OWN, env: { ...OWN.env, ANTHROPIC_AUTH_TOKEN: 'sk-test-fixture-555555' } }

    async function run(sequence: Step[]) {
      const terminal = await terminalOf('claude-code', own)
      const original = await terminal.text()
      const a = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
      const b = await terminal.add(LOCAL, { authKind: 'none' })
      const off = async () => {
        const { bindings } = terminal.manager().getConfig('claude-code')
        const active = bindings.find((binding) => binding.terminal?.enabled)
        if (active) await terminal.takeBack(active.providerId)
      }
      const actions = {
        A: () => terminal.write(a),
        B: () => terminal.write(b),
        off,
        restore: () => writeFile(terminal.file, original),
        interrupt: () => terminal.interruptWrite(a),
        restart: terminal.restart,
      }
      for (const step of sequence) await actions[step]()
      await off()
      expect.soft(await terminal.read(), sequence.join(' -> ')).toEqual(own)
    }

    let sequences: Step[][] = [[]]
    for (let length = 1; length <= 2; length++) {
      sequences = sequences.flatMap((prefix) => steps.map((step) => [...prefix, step]))
      for (let i = 0; i < sequences.length; i += 4) {
        await Promise.all(sequences.slice(i, i + 4).map(run))
      }
    }
  })

  it('restores the original file after an interrupted provider switch', async () => {
    const terminal = await terminalOf('claude-code')
    const original = JSON.stringify({ env: { FOO: 'bar' } }, null, 2) + '\n'
    await writeFile(terminal.file, original)
    const a = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    const b = await terminal.add(REMOTE, { authKind: 'bearer', key: 'sk-test-fixture-444444' })
    await terminal.write(a)
    await terminal.interruptWrite(b)
    await terminal.takeBack(a)
    expect(await terminal.text()).toBe(original)
    await terminal.write(a)
    await terminal.takeBack(a)
    expect(await terminal.text()).toBe(original)
  })

  it('restores the original file after retrying an interrupted first takeover', async () => {
    const terminal = await terminalOf('claude-code')
    const env = { ANTHROPIC_BASE_URL: LOCAL, ANTHROPIC_AUTH_TOKEN: KEY }
    const original = JSON.stringify({ env }, null, 2) + '\n'
    await writeFile(terminal.file, original)
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.interruptWrite(id)
    await terminal.write(id)
    await terminal.takeBack(id)
    expect(await terminal.text()).toBe(original)
  })

  it.each([true, false])('never writes before the ledger (existing file: %s)', async (exists) => {
    const terminal = await terminalOf('claude-code', exists ? OWN : undefined)
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    const manager = terminal.manager()
    const config = manager.getConfig('claude-code')
    const before = await readTextIfExists(terminal.file)
    const backups = await manager.listTerminalBackups('claude-code')
    // Block the ledger write after it has been loaded.
    await mkdir(terminal.ledger)
    let during: string | null | undefined
    onNextLedgerWrite(terminal.ledger, () => {
      during = existsSync(terminal.file) ? readFileSync(terminal.file, 'utf8') : null
    })
    await expect(terminal.write(id)).rejects.toThrow('Could not save the terminal config takeover')
    expect(during).toBe(before)
    expect(await readTextIfExists(terminal.file)).toBe(before)
    expect(manager.getConfig('claude-code')).toEqual(config)
    expect(await manager.listTerminalBackups('claude-code')).toEqual(backups)
    if (exists) expect(await readdir(terminal.copies)).toEqual([])

    await rm(terminal.ledger, { recursive: true })
    await terminal.write(id)
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual(exists ? OWN : {})
  })

  it('restores the ledger when the config cannot be replaced', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    const before = await readFile(terminal.ledger, 'utf8')
    const backups = await terminal.manager().listTerminalBackups('claude-code')
    const copies = await readdir(terminal.copies)
    onNextLedgerWrite(terminal.ledger, () => {
      renameSync(terminal.file, terminal.file + '.original')
      mkdirSync(terminal.file)
    })
    await expect(terminal.choose(id, 'model-b')).rejects.toThrow()
    expect(await readFile(terminal.ledger, 'utf8')).toBe(before)
    expect(await terminal.manager().listTerminalBackups('claude-code')).toEqual(backups)
    expect(await readdir(terminal.copies)).toEqual(copies)
  })

  it('restores the whole group after 25 changes and a restart', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    await terminal.chooseOften(id)
    terminal.restart()
    const backups = await terminal.manager().listTerminalBackups('claude-code')
    expect(backups).toHaveLength(MAX_CONFIG_BACKUPS + 1)
    expect(await readFile(terminal.ledger, 'utf8')).not.toMatch(/sk-test-fixture|own-key|own-model/)
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual(OWN)
  })

  it('keeps the settings the user restored from a backup', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    const [first] = await terminal.manager().listTerminalBackups('claude-code')
    await terminal.takeBack(id)
    await writeFile(terminal.file, JSON.stringify({ env: { ANTHROPIC_MODEL: 'later' } }))
    await terminal.write(id)
    await terminal.manager().restoreTerminalBackup('claude-code', first!.id)
    terminal.restart()
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual(OWN)
  })

  it('preserves the original settings when a provider changes id', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    const moved = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    await terminal.manager().handleProviderMoved({ fromId: id, toId: moved })
    expect((await terminal.read()).env.ANTHROPIC_AUTH_TOKEN).toBe(KEY)
    await terminal.takeBack(moved)
    expect(await terminal.read()).toEqual(OWN)
  })

  it('moves references even when the new provider cannot be written', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const moved = await terminal.add(REMOTE, { authKind: 'bearer' })
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    const manager = terminal.manager()
    await manager.setDefaultSelection('claude-code', { kind: 'provider', providerId: id })
    const before = await terminal.text()
    await manager.handleProviderMoved({ fromId: id, toId: moved })
    expect(manager.getConfig('claude-code')).toMatchObject({
      bindings: [{ providerId: moved, terminal: { enabled: true } }],
      defaultSelection: { kind: 'provider', providerId: moved },
    })
    expect(await terminal.text()).toBe(before)
    expect(terminal.warnings).toHaveLength(1)
  })

  it('keeps the current config and switch when the new provider needs a key', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    const next = await terminal.add(REMOTE, { authKind: 'bearer' })
    await terminal.write(id)
    const text = await terminal.text()
    const config = terminal.manager().getConfig('claude-code')
    await expect(terminal.write(next)).rejects.toThrow('No API key')
    expect(await terminal.text()).toBe(text)
    expect(terminal.manager().getConfig('claude-code')).toEqual(config)
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual(OWN)
  })

  it('restores the window fields independently of an edited model', async () => {
    const env = {
      ...OWN.env,
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: '128000',
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '64000',
    }
    const terminal = await terminalOf('claude-code', { ...OWN, env })
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    const settings = await terminal.read()
    settings.env.ANTHROPIC_MODEL = 'edited'
    settings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '32000'
    await writeFile(terminal.file, JSON.stringify(settings))
    await terminal.choose(id, 'model-b')
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({
      ...OWN,
      env: { ...env, ANTHROPIC_MODEL: 'edited', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '32000' },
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

  it('retains the takeover even without the rotating copies', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    await terminal.forget('copies')
    await terminal.choose(id, 'model-b')
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual(OWN)
  })

  it('clears a legacy config even when the backup ledger is missing', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(REMOTE, { authKind: 'bearer', key: KEY })
    await terminal.write(id)
    await terminal.forget('record')
    await terminal.takeBack(id)
    expect(await terminal.read()).toEqual({ theme: 'dark', apiKeyHelper: '', env: { FOO: 'bar' } })
  })

  it('leaves restored settings alone if a clear is repeated after a restart', async () => {
    const terminal = await terminalOf('claude-code', OWN)
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    await terminal.write(id)
    await terminal.repeatClear(id)
    expect(await terminal.read()).toEqual(OWN)
  })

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

  it('keeps the previous entry if a replacement address is invalid', async () => {
    const terminal = await terminalOf('pi')
    const id = await terminal.add(LOCAL, { authKind: 'none' })
    const next = await terminal.add(REMOTE, { authKind: 'none' })
    await terminal.write(id)
    const text = await terminal.text()
    const config = terminal.manager().getConfig('pi')
    const get = terminal.port.getProvider.bind(terminal.port)
    terminal.port.getProvider = async (providerId) => {
      const entry = await get(providerId)
      if (!entry || providerId !== next) return entry
      return { ...entry, endpoints: { anthropic: 'invalid' } }
    }
    await expect(terminal.write(next)).rejects.toThrow()
    expect(await terminal.text()).toBe(text)
    expect(terminal.manager().getConfig('pi')).toEqual(config)
  })

  it('gets its key when it has one, and is refused when it needs one', async () => {
    const authKind = 'x-api-key'
    expect(await providerOf(REMOTE, { authKind, key: KEY })).toMatchObject([{ apiKey: KEY }])
    await expect(providerOf(REMOTE, { authKind })).rejects.toThrow('No API key is stored')
  })
})
