import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderProtocol } from '@shared/providers'
import type { HarnessId } from '@shared/thread'
import { ProtocolBridgeSupervisor } from '../bridge'
import { configBackupsLedgerFile, SealedConfigBackups } from '../config-backup'
import { ProviderLibrary } from './library'
import { AgentProviderManager } from './manager'
import { createHostProviderLibraryPort } from './port'
import { createPrivateRun } from './private-run'
import { validateProviderCreate } from './validate'

const ids = [
  'goose',
  'fast-agent',
  'codewhale',
  'deepagents',
  'poolside',
  'dirac',
  'sigit',
  'glm',
  'kilo',
  'junie',
  'mistral-vibe',
  'codebuddy',
  'minion',
  'omp',
  'vtcode',
  'qoder',
  'qoder-cn',
  'crow-cli',
  'dimcode',
  'kimchi',
  'muse',
  'trae',
] as const satisfies readonly HarnessId[]
const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})
const key = 'fake-key-fixture'
const header = 'fake-header-fixture'
const query = 'fake-query-fixture'
const oldHost = 'https://first.example.invalid/v1'
const newHost = 'https://second.example.invalid/v1'

async function fixture(
  agentId: HarnessId,
  {
    url = oldHost,
    withHeader = false,
    shell,
    protocol = ['muse', 'deepagents'].includes(agentId) ? 'responses' : 'chat',
  }: { url?: string; withHeader?: boolean; shell?: string; protocol?: ProviderProtocol } = {},
) {
  const home = await mkdtemp(path.join(tmpdir(), 'session-credentials-'))
  dirs.push(home)
  const cwd = path.join(home, 'project')
  const library = new ProviderLibrary({
    userDataPath: home,
    saveSecretKey: async () => {},
    fetch: async () => {
      throw new Error('Unexpected network')
    },
  })
  await library.load()
  const { id } = await library.create(
    validateProviderCreate({
      name: 'Fixture',
      endpoints: { [protocol]: url },
      authKind: 'bearer',
      apiKey: key,
      headers: withHeader ? { 'X-Private': header } : {},
    }),
  )
  const bridge = new ProtocolBridgeSupervisor({
    resolveHelper: async () => {
      throw Error('Unexpected bridge start')
    },
  })
  const leases = vi.spyOn(bridge, 'acquireLease').mockResolvedValue({
    origin: 'http://127.0.0.1:41234',
    token: 'fake-lease',
    onOriginChange: () => () => {},
    release() {},
  })
  const port = createHostProviderLibraryPort(library)
  const manager = new AgentProviderManager({
    home,
    platform: process.platform === 'win32' ? 'win32' : 'darwin',
    port,
    agents: {
      harnessOf: () => agentId,
      nameOf: () => agentId,
      envOf: () => (shell ? { SHELL: shell } : {}),
      configDirOf: () => null,
      listAgentIds: () => [agentId],
    },
    persistence: { read: () => ({ bindings: [] }), write: async () => {}, readAll: () => ({}) },
    bridge,
    backups: new SealedConfigBackups({
      folder: path.join(home, 'backups'),
      ledger: configBackupsLedgerFile(path.join(home, 'backups.json'), () => {}),
      log: () => {},
      key: () => null,
    }),
  })
  const start = () =>
    manager.prepareSessionLaunch({ agentId, providerId: id, model: 'fixture-model' })
  const snapshot = async () => {
    const { launch, converted } = await start()
    const root = path.join(home, 'runs')
    const run = await createPrivateRun(root, {
      ...launch,
      cwd,
      files: launch.files ?? {},
      args: launch.args ?? [],
    })
    const content: string[] = []
    for (const file of await readdir(root, { recursive: true })) {
      const full = path.join(root, file)
      const info = await stat(full)
      if (process.platform !== 'win32') expect(info.mode & 0o077).toBe(0)
      if (info.isFile()) content.push(await readFile(full, 'utf8'))
    }
    await run.remove()
    expect(await readdir(root)).toEqual([])
    const upstream = JSON.stringify(leases.mock.calls)
    leases.mockClear()
    return {
      converted,
      env: run.env,
      child: JSON.stringify([run, content]),
      upstream,
    }
  }
  return { id, home, library, protocol, start, snapshot, leases }
}

it.each(['muse', 'trae'] as const)(
  '%s keeps URL credentials out of process arguments',
  async (agentId) => {
    const url = oldHost + '?api_key=' + query
    const { start, leases } = await fixture(agentId, { url })
    const { launch, converted } = await start()
    const args = JSON.stringify([launch.argsBefore, launch.args])
    expect(args).not.toContain(key)
    expect(args).not.toContain(query)
    expect(args).toContain('127.0.0.1')
    expect(converted).toBe(true)
    expect(leases).toHaveBeenCalledWith(expect.objectContaining({ upstreamUrl: url }))
  },
)

it.each(ids)('%s sync holds key and headers across origin change', async (agentId) => {
  const { id, library, protocol, start, snapshot, leases } = await fixture(agentId, {
    withHeader: true,
  })
  const initial = await snapshot()
  const sent = initial.converted ? initial.upstream : initial.child
  expect(sent).toContain('first.example.invalid')
  expect(sent).toContain(key)
  expect(sent).toContain(header)
  if (initial.converted) {
    expect(initial.child).not.toContain(key)
    expect(initial.child).not.toContain(header)
  }
  const p = library.getForHost(id)!
  await library.syncUpsertStructure({
    ...p,
    kind: 'model_provider',
    providerKind: p.kind,
    routeId: p.routeId ?? undefined,
    models: [...p.models],
    headers: {},
    needsCredentials: true,
    endpoints: { [protocol]: newHost },
  })
  expect(library.get(id)?.key).toMatchObject({ held: true, headersHeld: true })
  await expect(start()).rejects.toThrow('its saved key is not used')
  expect(leases).not.toHaveBeenCalled()
  await library.setKey(id, 'replacement-key')
  const next = await snapshot()
  const all = next.child + next.upstream
  expect(all).toContain('second.example.invalid')
  expect(all).toContain('replacement-key')
  expect(all).not.toContain(header)
  expect(all).not.toContain(key)
})

it.each(ids)('%s drops the stored key after selecting none', async (agentId) => {
  const { id, library, snapshot, protocol } = await fixture(agentId)
  await library.update(id, {
    endpoints: { [protocol]: oldHost },
    authKind: 'none',
  })
  const { child, upstream, converted } = await snapshot()
  expect(child + upstream).not.toContain(key)
  if (converted) expect(child).toContain('fake-lease')
})

it.each(ids)('%s never launches with a waiting key', async (agentId) => {
  const { id, library, start, leases } = await fixture(agentId)
  await library.clearKey(id)
  await library.syncHoldKey(id, true)
  expect(library.get(id)?.key).toMatchObject({ set: false, held: true })
  await expect(start()).rejects.toThrow('No API key')
  expect(leases).not.toHaveBeenCalled()
})

it.each(ids)('%s says what its launch reaches the provider with', async (agentId) => {
  const { id, library, protocol, start } = await fixture(agentId, { withHeader: true })
  const isCurrent = async (changed: () => Promise<unknown>) => {
    const { access } = (await start()).launch
    await changed()
    return library.accessOf(id, access!.protocol) === access!.print
  }
  const { models } = library.getForHost(id)!
  expect(await isCurrent(async () => {})).toBe(true)
  expect(await isCurrent(() => library.update(id, { name: 'Renamed', models }))).toBe(true)
  expect(await isCurrent(() => library.setKey(id, 'replacement-key'))).toBe(false)
  expect(await isCurrent(() => library.update(id, { headers: {} }))).toBe(false)
  const endpoints = { [protocol]: `${oldHost}/other` }
  expect(await isCurrent(() => library.update(id, { endpoints }))).toBe(false)
  expect(await isCurrent(() => library.clearKey(id))).toBe(false)
})

it('CodeBuddy keeps the selected model, key and headers in its own run', async () => {
  const { snapshot } = await fixture('codebuddy', { withHeader: true })
  const { child, converted } = await snapshot()
  expect(converted).toBe(false)
  expect(child).toContain(oldHost)
  expect(child).toContain(key)
  expect(child).toContain(header)
})

it('CodeBuddy drops credentials when switching to a new unauthenticated endpoint', async () => {
  const { id, library, snapshot } = await fixture('codebuddy', { withHeader: true })
  await library.update(id, { endpoints: { chat: newHost }, authKind: 'none', headers: {} })
  const { child, upstream } = await snapshot()
  expect(child).toContain(newHost)
  expect(child + upstream).not.toContain(key)
  expect(child + upstream).not.toContain(header)
})

it.each(['/bin/sh', '/bin/bash'])('CodeBuddy disables shell snapshots for %s', async (shell) => {
  const { home, snapshot } = await fixture('codebuddy', { shell, withHeader: true })
  await mkdir(path.join(home, '.codebuddy', 'shell-snapshots'), { recursive: true })
  const { env } = await snapshot()
  expect(env.CODEBUDDY_DISABLE_SHELL_SNAPSHOT).toBe('1')
  expect(await readdir(path.join(home, '.codebuddy', 'shell-snapshots'))).toEqual([])
})

it.each([
  ['v1beta', false],
  ['v1', true],
] as const)(
  'keeps Gemini key authentication on %s when other auth is off',
  async (version, bridged) => {
    const { id, library, snapshot } = await fixture('goose', {
      protocol: 'gemini',
      url: 'https://first.example.invalid/' + version,
    })
    await library.update(id, { authKind: 'none' })
    const { env, converted, upstream } = await snapshot()
    expect(converted).toBe(bridged)
    expect(env.GOOGLE_API_KEY).toBe(bridged ? 'fake-lease' : key)
    if (bridged) expect(upstream).toContain(key)
  },
)
