// Where the saved keys of a library MCP server go once its address changed.

import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import en from '@shared/locales/en/host.json'
import zhCN from '@shared/locales/zh-CN/host.json'
import type { MarketServer } from '@shared/marketplace'
import type { McpCheck } from '@shared/mcp-discovery'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { MarketKeys, marketKeysFile } from '../../main/market-keys'
import { answerSettingsCall } from '../../main/settings-call'
import { withConfirmedServer } from '../../main/settings-schema'
import { startTestHost } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
})

/** A remote server that notes the keys it is sent and answers nothing useful. */
async function remote() {
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    seen.push(String(req.headers.authorization ?? ''))
    res.writeHead(503).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(() => new Promise((resolve) => server.close(() => resolve())))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { origin, seen }
}

const ID = 'manual:00000000-0000-4000-8000-000000000001'

const settingsWith = (url: string, changes: Partial<MarketServer> = {}): HostSettings => ({
  locale: 'en',
  agents: { 'fake-agent': { enabled: true } },
  addedAgents: DEFAULT_SETTINGS.addedAgents,
  disabledAgents: DEFAULT_SETTINGS.disabledAgents,
  proxy: DEFAULT_SETTINGS.proxy,
  git: DEFAULT_SETTINGS.git,
  mcp: DEFAULT_SETTINGS.mcp,
  marketplace: {
    ...DEFAULT_SETTINGS.marketplace,
    mcp: [
      {
        id: ID,
        name: 'notes',
        title: 'Notes',
        source: 'manual',
        version: null,
        spec: {
          type: 'http',
          transport: 'streamable-http',
          url,
          headers: [{ name: 'Authorization', input: true, secret: true, required: true }],
        },
        agents: 'all',
        on: true,
        ...changes,
      } satisfies MarketServer,
    ],
  },
  startModes: DEFAULT_SETTINGS.startModes,
  idleSessions: DEFAULT_SETTINGS.idleSessions,
  workflow: DEFAULT_SETTINGS.workflow,
  startedSessions: DEFAULT_SETTINGS.startedSessions,
  usage: { fromComputer: false },
  sessionTitles: true,
  promptSuggestions: true,
  continueAfterLimit: true,
  agentPasswords: false,
  lightModel: { mode: 'small' },
  localizeUpstreamTitles: true,
  sessionTitleConstraints: '',
  thinkingTranslationModel: { mode: 'follow' },
  initialSetupDone: true,
  defaultAgent: null,
  computerUse: DEFAULT_SETTINGS.computerUse,
  downloadService: false,
  botWorkNotifications: false,
})

it('asks before it sends the saved keys of a server to a new address', async () => {
  const [one, two] = [await remote(), await remote()]
  const host = await startTestHost({ settings: settingsWith(`${one.origin}/mcp`) })
  closers.push(() => host.stop())
  const window = host.connect()
  const giveKeys = (...targets: string[]) =>
    host.host.setMarketKeys(
      { [ID]: { Authorization: 'Bearer key-1' } },
      ...(Array.from({ length: 9 }) as undefined[]),
      { [ID]: { Authorization: targets } },
    )
  /** What every client sees of the server, once a check that is going has ended. */
  const shown = async (): Promise<McpCheck | undefined> =>
    (await window.request('market.mcpChecks', undefined))[ID]
  const check = async (): Promise<McpCheck | undefined> => {
    await window.request('market.checkMcp', { serverId: ID })
    return vi.waitFor(async () => {
      const found = await shown()
      if (found?.state === 'checking') throw new Error('still checking')
      return found
    })
  }

  giveKeys(one.origin)
  expect(await check()).toMatchObject({ state: 'error', reason: 'http' })
  expect(one.seen).toEqual(['Bearer key-1'])
  expect(await window.request('market.heldKeys', undefined)).toEqual({})

  const told = window.events.length
  await host.host.updateSettings(settingsWith(`${two.origin}/mcp`))
  expect(window.events.slice(told)).toContainEqual({ type: 'market.keysChanged' })
  await vi.waitFor(async () => {
    expect(await shown()).toMatchObject({ state: 'error', held: true })
  })
  expect(await check()).toMatchObject({ state: 'error', held: true })
  expect(two.seen).toEqual([])
  expect(await window.request('market.keys', undefined)).toEqual({ [ID]: [] })
  expect(await window.request('market.heldKeys', undefined)).toEqual({
    [ID]: {
      names: ['Authorization'],
      now: [two.origin],
      given: [one.origin],
    },
  })
  const [insight] = await window.request('market.mcpInsight', { serverId: ID })
  expect(insight?.state).toMatchObject({ state: 'error', held: true })

  giveKeys(one.origin, two.origin)
  expect(await window.request('market.heldKeys', undefined)).toEqual({})
  await vi.waitFor(async () => {
    expect(await shown()).toMatchObject({ state: 'error', reason: 'http' })
  })
  expect(two.seen).toEqual(['Bearer key-1'])
})

it.each([
  ['en', en.hostError.mcpLoginHeld],
  ['zh-CN', zhCN.hostError.mcpLoginHeld],
] as const)('blocks sign-in with unconfirmed keys in %s before probing', async (locale, reason) => {
  const server = await remote()
  const settings = settingsWith(`${server.origin}/mcp`)
  const { spec } = settings.marketplace.mcp[0]!
  if (spec.type !== 'http') throw new Error('Expected an HTTP server')
  spec.oauth = { flow: 'browser' }
  const host = await startTestHost({ settings: { ...settings, locale } })
  closers.push(() => host.stop())
  const window = host.connect()
  host.host.setMarketKeys(
    { [ID]: { Authorization: 'Bearer key-1' } },
    ...(Array.from({ length: 9 }) as undefined[]),
    { [ID]: { Authorization: ['https://one.example'] } },
  )
  await expect(window.request('market.connect', { serverId: ID })).rejects.toThrow(reason)
  expect(server.seen).toEqual([])
})

it('shows its own window what its user confirms, with the values beside the keys', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kettu-mcp-address-'))
  closers.push(() => rm(dir, { recursive: true, force: true }))
  const run = (...args: string[]): Partial<MarketServer> => ({
    spec: {
      type: 'stdio',
      command: 'notes',
      args,
      env: [
        { name: 'NOTES_KEY', input: true, secret: true, required: true },
        { name: 'NOTES_HOST', input: true, secret: false, required: false },
      ],
    },
  })
  let settings = settingsWith('', run('--one'))
  const keys = await MarketKeys.load({
    file: marketKeysFile(dir),
    cipher: NO_SYSTEM_ENCRYPTION,
    plainTextAllowed: true,
    servers: () => settings.marketplace.mcp,
    changed: () => {},
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  })
  const host = await startTestHost({ settings })
  closers.push(() => host.stop())
  const window = host.connect()
  const phone = host.connect({ id: 'phone', name: 'Phone' })
  const heldFor = async (client: typeof window) => {
    const { values, keyTargets } = keys.contentsForHost()
    const unchanged = Array.from({ length: 9 }) as undefined[]
    host.host.setMarketKeys(values, ...unchanged, keyTargets)
    return (await client.request('market.heldKeys', undefined))[ID]
  }
  const type = (values: Record<string, string>) => keys.set({ serverId: ID, values })
  const confirmShown = async (now: string): Promise<void> => {
    const held = await heldFor(window)
    expect(held).toMatchObject({ names: ['NOTES_KEY'], now: [now] })
    // A device is told that there are others, and none of them.
    expect((await heldFor(phone))?.now).toEqual([now.replace(/^NOTES_HOST=\S+ /, '')])
    await keys.confirm(ID, held!.now, () => {})
    expect(await heldFor(window)).toBeUndefined()
  }

  await type({ NOTES_KEY: 'fixture-key-0001', NOTES_HOST: 'one.example' })
  expect(await heldFor(window)).toBeUndefined()
  settings = settingsWith('', run('--two'))
  keys.prune()
  await keys.flush()
  await host.host.updateSettings(settings)
  await confirmShown('NOTES_HOST=one.example NOTES_KEY=<REDACTED> notes --two')
  await type({ NOTES_HOST: 'two.example' })
  await confirmShown('NOTES_HOST=two.example NOTES_KEY=<REDACTED> notes --two')
})

it('lets a connected desktop review plugin variables on a host without a window', async () => {
  const id = 'plugin:p0123456789ab:notes'
  const settings = settingsWith('', {
    id,
    source: 'plugin',
    spec: {
      type: 'http',
      transport: 'sse',
      url: 'https://notes.example.com/mcp',
      headers: [{ name: 'Team', value: '${TEAM}' }],
    },
  })
  const host = await startTestHost({ settings })
  closers.push(() => host.stop())
  const desktop = host.connect({ id: 'pc', name: 'Desktop', browser: true })
  const phone = host.connect({ id: 'mobile', name: 'Phone' })
  const review = (await desktop.request('market.heldKeys', undefined))[id]!
  expect(review).toMatchObject({ confirmOnHost: true, names: ['${TEAM}'] })
  const params = { serverId: id, now: review.now }
  expect((await phone.request('market.heldKeys', undefined))[id]?.confirmOnHost).toBeUndefined()
  await expect(phone.request('market.confirmPluginKeys', params)).rejects.toThrow()
  await desktop.request('market.confirmPluginKeys', params)
  const call = { kind: 'confirmPluginKeys', ...params }
  expect(host.sent).toContainEqual(expect.objectContaining({ type: 'host:settings-call', call }))

  let file = { ...DEFAULT_SETTINGS, marketplace: settings.marketplace }
  const keys = await MarketKeys.load({
    file: marketKeysFile(host.dir),
    cipher: NO_SYSTEM_ENCRYPTION,
    plainTextAllowed: true,
    servers: () => file.marketplace.mcp,
    changed: () => {},
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  })
  const owner = {
    desktop: false,
    settings: {
      get: () => file,
      update: vi.fn(),
      confirmMcpKeys: (serverId: string, target: string) =>
        (file = withConfirmedServer(file, serverId, target)),
    },
    marketKeys: keys,
    facts: () => ({}),
  }
  expect(await answerSettingsCall(call, { ...owner, desktop: true })).toHaveProperty('error')
  expect(
    await answerSettingsCall({ ...call, now: ['https://other.example.com'] }, owner),
  ).toHaveProperty('error')
  expect(file.marketplace.mcp[0]!.keyTargets).toBeUndefined()
  expect(await answerSettingsCall(call, owner)).toHaveProperty('result')
  await host.host.updateSettings({ ...settings, marketplace: file.marketplace })
  expect(await desktop.request('market.heldKeys', undefined)).toEqual({})
  await keys.flush()

  const app = await startTestHost({ settings, isDesktopApp: true })
  closers.push(() => app.stop())
  const other = app.connect({ id: 'other', name: 'Desktop', browser: true })
  expect((await other.request('market.heldKeys', undefined))[id]?.confirmOnHost).toBeUndefined()
  await expect(other.request('market.confirmPluginKeys', params)).rejects.toThrow()
})

it('says from its start that a server waits for its own keys', async () => {
  const two = await remote()
  const spec: MarketServer['spec'] = {
    type: 'http',
    transport: 'streamable-http',
    url: `${two.origin}/mcp`,
    headers: [{ name: 'X-Notes-Key', value: 'fixture-key-0001' }],
  }
  const keyTargets = { 'X-Notes-Key': ['https://one.example'] }
  const host = await startTestHost({
    settings: settingsWith(spec.url, { spec, keyTargets }),
  })
  closers.push(() => host.stop())
  const window = host.connect()

  const held = { state: 'error', reason: 'missing-variable', detail: 'X-Notes-Key', held: true }
  expect(await window.request('market.mcpChecks', undefined)).toEqual({ [ID]: held })
  await host.host.updateSettings(settingsWith(spec.url, { spec, keyTargets, on: false }))
  expect(await window.request('market.mcpChecks', undefined)).toEqual({})
  expect(two.seen).toEqual([])
})

it('reserves the app name for MCP previews and additions from a phone', async () => {
  const host = await startTestHost()
  closers.push(() => host.stop())
  const phone = host.connect({ id: 'phone', name: 'Phone' })
  const [row] = await phone.request('market.previewMcp', {
    text: JSON.stringify({ mcpServers: { yuyu: { command: 'example' } } }),
  })
  expect(row?.nameConflict).toBe(true)
  await expect(
    phone.request('market.addMcp', {
      choices: [{ id: row!.id, name: 'yuyu-code', agents: [] }],
    }),
  ).rejects.toThrow(/available name/)
})
