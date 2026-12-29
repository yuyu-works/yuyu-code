import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotHostTarget } from '@shared/bots'

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isLinux: false,
  isMod: () => false,
  isWeb: false,
  multiHost: true,
  platform: 'darwin',
  hasCaptionButtons: false,
  TITLE_ROW: 44,
  formatShortcut: (shortcut: string) => shortcut,
}))

import {
  INITIAL_BOT_TARGETS_STATE,
  selectBotTargets,
  selectBotTargetsSnapshot,
} from './bot-targets'
import { useBotsStore } from './bots'
import { useHostsStore } from './hosts'
import {
  botCommandsKey,
  forgetHostBotCommands,
  refreshBotCommandsForSlash,
  useBotCommandsStore,
} from './bot-commands'
import { forgetHostCommandRefs } from './command-refs'
import { prepareBotChat, resetBotPreparedForTests } from '@renderer/features/bots/bot-prepared'

const HOST_B = 'b'.repeat(32)

function target(hostId: string | null, name: string, projectName: string): BotHostTarget {
  return {
    hostId,
    name,
    platform: 'darwin',
    online: true,
    self: hostId === null,
    projects: [{ path: `/work/${projectName}`, name: projectName }],
    agents: [],
    load: null,
  }
}

const LOCAL_TARGETS = [target(null, 'Host A', 'alpha'), target(HOST_B, 'Host B', 'beta')]
const REMOTE_TARGETS = [target(null, 'Host B', 'beta'), target('host-a', 'Host A', 'alpha')]

describe('Bot targets isolation across hosts', () => {
  let localImpl: () => Promise<{ targets: BotHostTarget[] }>
  let remoteImpl: () => Promise<{ targets: BotHostTarget[] }>

  beforeEach(() => {
    localImpl = () => Promise.resolve({ targets: LOCAL_TARGETS })
    remoteImpl = () => Promise.resolve({ targets: REMOTE_TARGETS })
    vi.stubGlobal('window', {
      kettu: {
        agents: {
          request: (method: string) =>
            method === 'bots.listTargets' ? localImpl() : Promise.resolve(undefined),
        },
        hosts: {
          request: (hostId: string, method: string) =>
            hostId === HOST_B && method === 'bots.listTargets'
              ? remoteImpl()
              : Promise.reject(new Error('Unknown host')),
        },
      },
    })
    useHostsStore.setState({
      status: {
        self: { name: 'Host A', platform: 'darwin', version: '0.1.108', model: 'Mac' },
        hosts: [
          {
            id: HOST_B,
            publicKey: 'pk-b',
            name: 'Host B',
            platform: 'darwin',
            version: '0.1.108',
            addresses: [],
            deviceName: 'Host B',
            addedAt: 1,
            lastOnlineAt: 1,
            removed: false,
            connection: { state: 'online', peer: true },
          },
        ],
        plainTextKey: false,
        keyFailed: false,
      },
    })
    useBotsStore.setState({
      targets: [],
      targetsHome: null,
      targetsState: INITIAL_BOT_TARGETS_STATE,
    })
  })

  it('returns empty and clears stale targets when switching to another host whose fetch fails', async () => {
    const first = await useBotsStore.getState().refreshTargets(null)
    expect(first.map((h) => h.projects[0]?.name)).toEqual(['alpha', 'beta'])

    remoteImpl = () => Promise.reject(new Error('Host B unreachable'))
    const second = await useBotsStore.getState().refreshTargets(HOST_B)
    expect(second).toEqual([])
    expect(useBotsStore.getState().targets).toEqual([])
    expect(useBotsStore.getState().targetsHome).toBe(HOST_B)
  })

  it('preserves cached targets on failure only when retrying the same host', async () => {
    await useBotsStore.getState().refreshTargets(null)
    localImpl = () => Promise.reject(new Error('Temporary timeout'))
    const retry = await useBotsStore.getState().refreshTargets(null, { force: true })
    expect(retry.map((h) => h.projects[0]?.name)).toEqual(['alpha', 'beta'])
    expect(useBotsStore.getState().targetsHome).toBeNull()
  })

  it('never leaks targets from a newer host when an older host request rejects late', async () => {
    let rejectRemote!: (err: Error) => void
    remoteImpl = () =>
      new Promise((_, reject) => {
        rejectRemote = reject
      })
    const pendingRemote = useBotsStore.getState().refreshTargets(HOST_B)
    const localResult = await useBotsStore.getState().refreshTargets(null)
    expect(localResult.map((h) => h.projects[0]?.name)).toEqual(['alpha', 'beta'])

    rejectRemote(new Error('Remote timed out'))
    expect(await pendingRemote).toEqual([])
    expect(useBotsStore.getState().targetsHome).toBeNull()
    expect(useBotsStore.getState().targets.map((h) => h.projects[0]?.name)).toEqual([
      'alpha',
      'beta',
    ])
  })

  it('reports empty loading state when reading targets for a non-matching home, and exposes error + recovery', async () => {
    await useBotsStore.getState().refreshTargets(null)

    // Before switching, reading for HOST_B must never expose Host A targets.
    expect(selectBotTargets(useBotsStore.getState(), HOST_B)).toEqual([])
    expect(selectBotTargetsSnapshot(useBotsStore.getState(), HOST_B)).toEqual({
      targets: [],
      loading: true,
      error: null,
    })

    remoteImpl = () => Promise.reject(new Error('Host B offline'))
    await useBotsStore.getState().refreshTargets(HOST_B)
    expect(selectBotTargetsSnapshot(useBotsStore.getState(), HOST_B)).toEqual({
      targets: [],
      loading: false,
      error: 'Host B offline',
    })

    remoteImpl = () => Promise.resolve({ targets: REMOTE_TARGETS })
    await useBotsStore.getState().refreshTargets(HOST_B, { force: true })
    const recovered = selectBotTargetsSnapshot(useBotsStore.getState(), HOST_B)
    expect(recovered.loading).toBe(false)
    expect(recovered.error).toBeNull()
    expect(recovered.targets.map((h) => h.projects[0]?.name)).toEqual(['beta', 'alpha'])
  })
})

describe('Bot prepared slash command fallback', () => {
  const HASH = 'b'.repeat(64)

  beforeEach(() => {
    resetBotPreparedForTests()
    forgetHostBotCommands(HOST_B)
    forgetHostCommandRefs(HOST_B)
  })

  it('falls back to bots.listCommands on slash after prepared command fetch fails or prepareChat loses commandsHash', async () => {
    let preparedCommandsCalls = 0
    let listCommandsCalls = 0
    let failListCommands = false
    let prepareReply: () => Promise<{ preparedId: string; commandsHash?: string }> = async () => ({
      preparedId: 'prep-1',
      commandsHash: HASH,
    })

    vi.stubGlobal('window', {
      kettu: {
        agents: {
          request: () => Promise.resolve(undefined),
        },
        hosts: {
          request: (_hostId: string, method: string) => {
            if (method === 'bots.prepareChat') return prepareReply()
            if (method === 'sessions.preparedCommands') {
              preparedCommandsCalls += 1
              return Promise.reject(new Error('prepared commands timeout'))
            }
            if (method === 'bots.listCommands') {
              listCommandsCalls += 1
              if (failListCommands) return Promise.reject(new Error('temporary list error'))
              return Promise.resolve({
                commands: [{ name: 'fallback', description: 'Fallback command' }],
              })
            }
            return Promise.resolve(undefined)
          },
        },
      },
    })

    const target = {
      hostId: HOST_B,
      botId: 'bot-1',
      chatId: null,
      agentId: 'codex' as const,
      model: null,
      effort: null,
      mode: null,
      level: 'read' as const,
    }
    const key = botCommandsKey(HOST_B, 'bot-1', 'codex')

    // 1. Initial prepareChat returns commandsHash, but sessions.preparedCommands fails.
    await prepareBotChat(target)
    await vi.waitFor(() => {
      expect(preparedCommandsCalls).toBe(1)
      expect(useBotCommandsStore.getState().byKey[key]?.loading).toBe(false)
    })
    expect(useBotCommandsStore.getState().byKey[key]?.commands).toEqual([])

    // Typing / retries preparedCommands, fails again, and must fall back to bots.listCommands.
    await refreshBotCommandsForSlash(HOST_B, 'bot-1', 'codex', null)
    expect(listCommandsCalls).toBe(1)
    expect(useBotCommandsStore.getState().byKey[key]?.commands).toEqual([
      { name: 'fallback', description: 'Fallback command' },
    ])

    // 2. Re-prepare with hash that fails, then a follow-up prepareChat returns without commandsHash
    // while initial listCommands fails; typing / must not retry the stale prepared ref.
    forgetHostBotCommands(HOST_B)
    forgetHostCommandRefs(HOST_B)
    preparedCommandsCalls = 0
    listCommandsCalls = 0
    await prepareBotChat(target, true)
    await vi.waitFor(() => expect(preparedCommandsCalls).toBe(1))

    prepareReply = async () => ({ preparedId: 'prep-2' })
    failListCommands = true
    await prepareBotChat({ ...target, model: 'gpt-5' })
    await vi.waitFor(() => {
      expect(listCommandsCalls).toBe(1)
      expect(useBotCommandsStore.getState().byKey[key]?.loading).toBe(false)
    })

    failListCommands = false
    const callsBeforeSlash = preparedCommandsCalls
    await refreshBotCommandsForSlash(HOST_B, 'bot-1', 'codex', 'gpt-5')
    expect(preparedCommandsCalls).toBe(callsBeforeSlash)
    expect(listCommandsCalls).toBe(2)
    expect(useBotCommandsStore.getState().byKey[key]?.commands).toEqual([
      { name: 'fallback', description: 'Fallback command' },
    ])
  })

  it('recovers on slash after both prepared retry and listCommands fail', async () => {
    let preparedCommandsCalls = 0
    let listCommandsCalls = 0
    let failListCommands = true

    vi.stubGlobal('window', {
      kettu: {
        agents: {
          request: () => Promise.resolve(undefined),
        },
        hosts: {
          request: (_hostId: string, method: string) => {
            if (method === 'bots.prepareChat') {
              return Promise.resolve({ preparedId: 'prep-1', commandsHash: HASH })
            }
            if (method === 'sessions.preparedCommands') {
              preparedCommandsCalls += 1
              return Promise.reject(new Error('prepared commands offline'))
            }
            if (method === 'bots.listCommands') {
              listCommandsCalls += 1
              if (failListCommands) return Promise.reject(new Error('list commands offline'))
              return Promise.resolve({
                commands: [{ name: 'recovered', description: 'Recovered command' }],
              })
            }
            return Promise.resolve(undefined)
          },
        },
      },
    })

    const target = {
      hostId: HOST_B,
      botId: 'bot-1',
      chatId: null,
      agentId: 'codex' as const,
      model: null,
      effort: null,
      mode: null,
      level: 'read' as const,
    }
    const key = botCommandsKey(HOST_B, 'bot-1', 'codex')

    await prepareBotChat(target)
    await vi.waitFor(() => {
      expect(preparedCommandsCalls).toBe(1)
      expect(useBotCommandsStore.getState().byKey[key]).toEqual({
        commands: [],
        loaded: false,
        loading: false,
      })
    })

    // First slash: preparedCommands retry fails, fallback bots.listCommands also fails.
    await refreshBotCommandsForSlash(HOST_B, 'bot-1', 'codex', null)
    expect(preparedCommandsCalls).toBe(2)
    expect(listCommandsCalls).toBe(1)
    expect(useBotCommandsStore.getState().byKey[key]).toEqual({
      commands: [],
      loaded: false,
      loading: false,
    })

    // Network recovers: typing / again goes straight to bots.listCommands and loads commands.
    failListCommands = false
    await refreshBotCommandsForSlash(HOST_B, 'bot-1', 'codex', null)
    expect(preparedCommandsCalls).toBe(2)
    expect(listCommandsCalls).toBe(2)
    expect(useBotCommandsStore.getState().byKey[key]).toEqual({
      commands: [{ name: 'recovered', description: 'Recovered command' }],
      loaded: true,
      loading: false,
    })
  })
})
