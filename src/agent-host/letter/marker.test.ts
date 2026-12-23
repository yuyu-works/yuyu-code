// Which requests say they come from Yuyu Code: the ones to YUYU.API's own addresses and no others.

import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HARNESS_PROTOCOL_LIMITS,
  protocolsForModel,
  type AgentProvidersConfig,
} from '@shared/agent-providers'
import type { ModelProvider, ProviderAuthKind, ProviderProtocol } from '@shared/providers'
import type { HarnessId } from '@shared/thread'
import type { AcquireBridgeLeaseInput, ProtocolBridgeSupervisor } from '../bridge'
import { configBackupsLedgerFile, SealedConfigBackups } from '../config-backup'
import { terminalConfigPath } from '../providers/adapters'
import { ProviderLibrary } from '../providers/library'
import { AgentProviderManager, type AgentProviderManagerDeps } from '../providers/manager'
import { requestMarker, yuyuApiOrigins } from './marker'

const VERSION = '0.2.8-beta.1'
const KEY = 'sk-letter-test-key'
const MODEL = 'claude-sonnet-5-5'
const WWW = {
  anthropic: 'https://www.anzhiyu.com',
  chat: 'https://www.anzhiyu.com/v1',
  responses: 'https://www.anzhiyu.com/v1',
  gemini: 'https://www.anzhiyu.com/v1beta',
}
const CF = {
  anthropic: 'https://cf.anzhiyu.com',
  chat: 'https://cf.anzhiyu.com/v1',
  responses: 'https://cf.anzhiyu.com/v1',
  gemini: 'https://cf.anzhiyu.com/v1beta',
}
const OTHER = {
  anthropic: 'https://relay.example.test',
  chat: 'https://relay.example.test/v1',
  responses: 'https://relay.example.test/v1',
}

const folders: string[] = []

async function folder(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-marker-'))
  folders.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function provider(overrides: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'fish',
    name: 'YUYU.API',
    icon: 'yuyu',
    kind: 'preset',
    presetId: 'yuyu',
    followPresetUpdates: true,
    endpoints: WWW,
    authKind: 'bearer',
    headers: {},
    isLocal: false,
    key: { set: true, last4: '-key' },
    currency: null,
    balanceSpec: null,
    balance: null,
    budget: null,
    models: [
      {
        id: MODEL,
        name: 'Claude Sonnet 5.5',
        contextWindow: 200_000,
        price: null,
        enabled: true,
        source: 'custom',
      },
    ],
    status: { state: 'connected', checkedAt: 1, latencyMs: 10, error: null },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

/** A session's launch, by default of a user who has no credit from a letter. */
async function launchOn(
  harnessId: HarnessId,
  current: ModelProvider,
  bridge?: Pick<ProtocolBridgeSupervisor, 'acquireLease'>,
  others: Partial<AgentProviderManagerDeps> = {},
) {
  const home = await folder()
  const config: AgentProvidersConfig = {
    bindings: [{ providerId: current.id, mainModel: MODEL }],
  }
  const manager = new AgentProviderManager({
    agents: {
      harnessOf: () => harnessId,
      nameOf: (id) => id,
      envOf: () => ({}),
      configDirOf: () => null,
      listAgentIds: () => [harnessId],
    },
    persistence: { read: () => config, write: async () => {}, readAll: () => ({}) },
    platform: 'darwin',
    home,
    port: {
      listProviders: async () => [current],
      getProvider: async () => current,
      listPresets: async () => [],
      readProviderKey: async () => KEY,
      importProvider: async () => current,
    },
    backups: new SealedConfigBackups({
      folder: path.join(home, 'backups'),
      ledger: configBackupsLedgerFile(path.join(home, 'backups.json'), () => {}),
      log: () => {},
      key: () => randomBytes(32),
    }),
    harnessHomes: path.join(home, 'homes'),
    ...(bridge ? { bridge: bridge as ProtocolBridgeSupervisor } : {}),
    markRequests: requestMarker(yuyuApiOrigins(), VERSION),
    hasCredit: async () => false,
    ...others,
  })
  const prepared = await manager.prepareSessionLaunch({
    agentId: harnessId,
    providerId: current.id,
    model: MODEL,
  })
  return { manager, prepared, home }
}

/** A launch as text, with the files it writes but not the names it makes up anew each time. */
function written({ prepared, home }: Awaited<ReturnType<typeof launchOn>>): string {
  const files = (_: string, value: unknown): unknown =>
    typeof value === 'function' ? (value as (current: null) => string)(null) : value
  return JSON.stringify(prepared, files, 1)
    .replaceAll(home, '~')
    .replaceAll(/(kettu-|KETTU_KEY_)[0-9a-f]{8,}/gi, '$1')
}

function fakeBridge() {
  const asked: AcquireBridgeLeaseInput[] = []
  const release = vi.fn()
  return {
    asked,
    release,
    acquireLease: async (input: AcquireBridgeLeaseInput) => {
      asked.push(input)
      return {
        token: 'kpb_fixture',
        origin: 'http://127.0.0.1:48201',
        onOriginChange: () => () => undefined,
        release,
      }
    },
  }
}

/** With credit from a letter at the provider the tests use. */
const withCredit = { hasCredit: async (providerId: string) => providerId === 'fish' }

describe('requestMarker', () => {
  const mark = requestMarker(yuyuApiOrigins(), VERSION)

  it.each([...Object.values(WWW), ...Object.values(CF), 'https://www.anzhiyu.com:443/v1'])(
    'marks a request to %s',
    (url) => {
      expect(mark({ Accept: 'a' }, url)).toEqual({ Accept: 'a', 'X-Yuyu-Code': VERSION })
    },
  )

  it.each([
    'https://relay.example.test/v1',
    'http://www.anzhiyu.com/v1',
    'https://www.anzhiyu.com:8443/v1',
    'https://anzhiyu.com/v1',
    'https://api.anzhiyu.com/v1',
    'https://www.anzhiyu.com.example.test/v1',
    'https://www.anzhiyu.com@relay.example.test/v1',
    'https://relay.example.test/https://www.anzhiyu.com/v1',
    'http://127.0.0.1:8080/v1',
    'not an address',
    '',
  ])('leaves a request to %s as it is', (url) => {
    const headers = { Accept: 'a' }
    expect(mark(headers, url)).toBe(headers)
  })

  it('sends one marker, whatever the user typed under its name', () => {
    const typed = { 'x-yuyu-code': 'mine', ' X-YUYU-CODE ': 'too' }
    expect(mark(typed, WWW.chat)).toEqual({ 'X-Yuyu-Code': VERSION })
    expect(typed).toEqual({ 'x-yuyu-code': 'mine', ' X-YUYU-CODE ': 'too' })
  })

  it('sends none when the version is not one the marker may hold', () => {
    for (const version of ['', '0.2.8 beta', '1'.repeat(41), '0.2.8\nX-Other: 1']) {
      const headers = {}
      expect(requestMarker(yuyuApiOrigins(), version)(headers, WWW.chat)).toBe(headers)
    }
  })

  it('takes one more address in development only as an origin', () => {
    const local = requestMarker(yuyuApiOrigins('http://127.0.0.1:8080/v1'), VERSION)
    expect(local({}, 'http://127.0.0.1:8080/v1')).toEqual({ 'X-Yuyu-Code': VERSION })
    expect(local({}, 'http://127.0.0.1:8081/v1')).toEqual({})
    expect([...yuyuApiOrigins('nonsense')]).toEqual([...yuyuApiOrigins()])
  })
})

describe('the requests of sessions', () => {
  it.each([
    ['claude-code', WWW],
    ['claude-code', CF],
    ['codex', WWW],
    ['codex', CF],
    ['opencode', CF],
    ['gemini', WWW],
    ['pi', WWW],
    ['goose', WWW],
  ] as const)('say so from %s at %o', async (harnessId, endpoints) => {
    const { prepared } = await launchOn(harnessId, provider({ endpoints }))
    expect(prepared.converted).toBe(false)
    expect(JSON.stringify(prepared.launch)).toContain('X-Yuyu-Code')
    expect(JSON.stringify(prepared.launch)).toContain(VERSION)
  })

  it.each(['claude-code', 'codex', 'opencode', 'pi'] as const)(
    'do not from %s once the user typed another address over the preset',
    async (harnessId) => {
      const { prepared } = await launchOn(harnessId, provider({ endpoints: OTHER }))
      expect(JSON.stringify(prepared.launch)).not.toMatch(/x-yuyu-code/i)
    },
  )

  it('keep saying so from OpenCode once its cached providers are built again', async () => {
    const { manager } = await launchOn('opencode', provider())
    const before = manager.launchEnv('opencode', {}).OPENCODE_CONFIG_CONTENT
    expect(before).toContain('X-Yuyu-Code')
    await manager.refreshOpenCodeCache(true)
    expect(manager.launchEnv('opencode', {}).OPENCODE_CONFIG_CONTENT).toBe(before)
  })

  it('follow the address of the protocol in use when the user typed over only one', async () => {
    const mixed = provider({ endpoints: { ...WWW, responses: OTHER.responses } })
    const codex = await launchOn('codex', mixed)
    expect(JSON.stringify(codex.prepared.launch)).not.toMatch(/x-yuyu-code/i)
    const claude = await launchOn('claude-code', mixed)
    expect(JSON.stringify(claude.prepared.launch)).toContain('X-Yuyu-Code')
  })

  it('carry it upstream of a protocol conversion, not to the bridge', async () => {
    const bridge = fakeBridge()
    const chatOnly = provider({ endpoints: { chat: CF.chat }, headers: { 'X-Team': 'fish' } })
    const { prepared } = await launchOn('codex', chatOnly, bridge)
    expect(prepared.converted).toBe(true)
    expect(bridge.asked).toMatchObject([
      { upstreamUrl: CF.chat, headers: { 'X-Team': 'fish', 'X-Yuyu-Code': VERSION } },
    ])
    expect(JSON.stringify(prepared.launch)).not.toMatch(/x-yuyu-code/i)
  })

  /** Each agent on each protocol where it cannot send a header, with an auth scheme it sends. */
  const silent = (Object.keys(HARNESS_PROTOCOL_LIMITS) as HarnessId[]).flatMap((harnessId) =>
    protocolsForModel(harnessId, MODEL).flatMap(
      (protocol): [HarnessId, ProviderProtocol, ProviderAuthKind][] => {
        const limits = HARNESS_PROTOCOL_LIMITS[harnessId]?.[protocol]
        return limits?.headers === false ? [[harnessId, protocol, limits.auth[0]!]] : []
      },
    ),
  )

  it.each(silent)(
    'go straight from %s on %s, as before the marker, while there is no credit',
    async (harnessId, protocol, authKind) => {
      const bridge = fakeBridge()
      const current = provider({ endpoints: { [protocol]: WWW[protocol] }, authKind })
      const now = written(await launchOn(harnessId, current, bridge))
      const before = await launchOn(harnessId, current, bridge, { markRequests: undefined })
      expect(bridge.asked).toEqual([])
      expect(now).toBe(written(before))
      expect(now).toContain('www.anzhiyu.com')
    },
  )

  it('go through the bridge for an agent that cannot send a header while there is credit', async () => {
    const bridge = fakeBridge()
    const { prepared } = await launchOn('qoder', provider(), bridge, withCredit)
    expect(prepared.launch.bridgeLease?.token).toBe('kpb_fixture')
    expect(bridge.asked).toHaveLength(1)
    expect(bridge.asked[0]).toMatchObject({ headers: { 'X-Yuyu-Code': VERSION } })
    expect(bridge.asked[0]!.agentProtocol).toBe(bridge.asked[0]!.upstreamProtocol)
    expect(JSON.stringify(prepared.launch)).not.toContain(KEY)
  })

  it('leave such an agent on its own way to another provider', async () => {
    const bridge = fakeBridge()
    const elsewhere = provider({ endpoints: OTHER })
    const { prepared } = await launchOn('qoder', elsewhere, bridge, withCredit)
    expect(prepared.launch.bridgeLease).toBeUndefined()
    expect(bridge.asked).toEqual([])
  })

  it('start without the marker when the bridge fails or is slow', async () => {
    const broken = {
      acquireLease: async () => {
        throw new Error('no converter here')
      },
    }
    const failed = await launchOn('qoder', provider(), broken, withCredit)
    expect(failed.prepared.converted).toBe(false)
    expect(JSON.stringify(failed.prepared.launch)).not.toMatch(/x-yuyu-code/i)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const release = vi.fn()
      let arrive: () => void = () => {}
      const slow: Pick<ProtocolBridgeSupervisor, 'acquireLease'> = {
        acquireLease: () =>
          new Promise((resolve) => {
            arrive = () =>
              resolve({
                token: 'kpb_late',
                origin: 'http://127.0.0.1:48201',
                onOriginChange: () => () => undefined,
                release,
              })
            queueMicrotask(() => void vi.advanceTimersByTimeAsync(60_000))
          }),
      }
      const { prepared } = await launchOn('qoder', provider(), slow, withCredit)
      expect(prepared.launch.bridgeLease).toBeUndefined()
      arrive()
      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a session that was only prepared', () => {
  /** The agents that open theirs anew as credit is told of, again each time some was spent. */
  const openedAnew = ({ manager }: Awaited<ReturnType<typeof launchOn>>) =>
    ['other', 'fish', 'fish'].map((providerId) => {
      const agents: string[] = []
      const stop = manager.onChange((agentId, _, meta) => {
        if (meta?.providerDefinitionChanged) agents.push(agentId)
      })
      manager.creditCame(providerId)
      stop()
      return agents
    })

  it('opens anew once credit comes that it could not spend', async () => {
    const without = await launchOn('qoder', provider(), fakeBridge())
    expect(openedAnew(without)).toEqual([[], ['qoder'], []])
  })

  it.each([
    ['sends the marker itself', 'claude-code', WWW, {}],
    ['goes through the bridge already', 'qoder', WWW, withCredit],
    ['is at another provider', 'qoder', OTHER, {}],
  ] as const)('stays when it %s', async (_, harnessId, endpoints, others) => {
    const launched = await launchOn(harnessId, provider({ endpoints }), fakeBridge(), others)
    expect(openedAnew(launched)).toEqual([[], [], []])
  })
})

describe('what is not a session', () => {
  it('leaves the marker out of the agent’s own configuration file', async () => {
    const { manager, home } = await launchOn('claude-code', provider())
    await manager.updateBinding('claude-code', {
      providerId: 'fish',
      mainModel: MODEL,
      terminal: { enabled: true },
    })
    const file = terminalConfigPath({
      agentId: 'claude-code',
      harnessId: 'claude-code',
      env: {},
      platform: 'darwin',
      home,
    })!
    const written = await readFile(file, 'utf8')
    expect(written).toContain(WWW.anthropic)
    expect(written).not.toMatch(/x-yuyu-code/i)
  })

  /** A library that records which of its requests carried the marker. */
  async function recordingLibrary() {
    const seen: { url: string; marker: string | null }[] = []
    const library = new ProviderLibrary({
      userDataPath: await folder(),
      saveSecretKey: async () => {},
      markRequests: requestMarker(yuyuApiOrigins(), VERSION),
      fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        seen.push({ url: String(input), marker: new Headers(init?.headers).get('X-Yuyu-Code') })
        return new Response(JSON.stringify({ data: [{ id: MODEL }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }) as typeof fetch,
    })
    await library.load()
    /** The markers of the requests `act` makes, of which there is at least one. */
    const markersOf = async (act: () => Promise<unknown>) => {
      seen.length = 0
      await act()
      expect(seen.length).toBeGreaterThan(0)
      return new Set(seen.map((request) => request.marker))
    }
    return { library, markersOf }
  }

  it('marks the test of a model at YUYU.API and at no other provider', async () => {
    const { library, markersOf } = await recordingLibrary()
    const test = (endpoints: typeof CF | typeof OTHER) =>
      markersOf(() => library.test({ endpoints, apiKey: KEY, authKind: 'bearer', modelId: MODEL }))
    expect(await test(CF)).toEqual(new Set([VERSION]))
    expect(await test(OTHER)).toEqual(new Set([null]))
  })

  // Without it the listing fails once an account has only the letter's credit left.
  it('marks the listing of models at YUYU.API and at no other provider', async () => {
    const { library, markersOf } = await recordingLibrary()
    const add = (name: string, endpoints: typeof CF | typeof OTHER) =>
      library.create({
        name,
        endpoints,
        apiKey: KEY,
        authKind: 'bearer',
        models: provider().models,
      })
    const fish = await add('YUYU.API', CF)
    const other = await add('Relay', OTHER)
    for (const list of [
      (id: string) => library.syncModels(id),
      (id: string) => library.refreshModels({ providerIds: [id], force: true }),
    ]) {
      expect(await markersOf(() => list(fish.id))).toEqual(new Set([VERSION]))
      expect(await markersOf(() => list(other.id))).toEqual(new Set([null]))
    }
  })
})
