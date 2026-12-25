import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlashCommand } from '@shared/thread'

const hostAtMock = vi.hoisted(() => vi.fn())

vi.mock('@renderer/lib/host', () => ({
  hostAt: (...args: unknown[]) => hostAtMock(...args),
  host: (...args: unknown[]) => hostAtMock(...args),
  errorCode: () => null,
  errorMessage: (error: Error) => error.message,
}))

import { commandRefKey, loadCommandRef, useCommandRefsStore } from './command-refs'
import { botPreparedHostRestarted } from '../features/bots/bot-prepared'
import { hostRestarted } from '../features/session/new-session/prepared'
import {
  loadBotPreparedCommands,
  refreshBotCommandsForSlash,
  useBotCommandsStore,
} from './bot-commands'

const command = (name: string): SlashCommand => ({
  name,
  description: 'Test command',
  kind: 'command',
})

const entry = (hostId: string, hash: string) =>
  useCommandRefsStore.getState().byKey[commandRefKey(hostId, hash)]

describe('prepared command references', () => {
  beforeEach(() => {
    hostAtMock.mockReset()
    useCommandRefsStore.setState({ byKey: {} })
  })

  it('caches a changed list under the hash the host returned', async () => {
    const hostId = 'host-changed'
    const requestedHash = 'a'.repeat(64)
    const returnedHash = 'b'.repeat(64)
    const commands = [command('ship')]
    hostAtMock.mockResolvedValue({ commands, hash: returnedHash })

    await expect(loadCommandRef(hostId, 'prepared-1', requestedHash)).resolves.toEqual({
      commands,
      hash: returnedHash,
    })
    expect(hostAtMock).toHaveBeenCalledWith(hostId, 'sessions.preparedCommands', {
      sessionId: 'prepared-1',
    })

    expect(entry(hostId, requestedHash)?.loaded ?? false).toBe(false)
    expect(entry(hostId, returnedHash)).toMatchObject({ commands, loaded: true })
    await expect(loadCommandRef(hostId, 'prepared-2', returnedHash)).resolves.toEqual({
      commands,
      hash: returnedHash,
    })
    expect(hostAtMock).toHaveBeenCalledTimes(1)
  })

  it('keeps a cached command hash across both host reconnect callbacks', async () => {
    const hostId = 'host-reconnected'
    const hash = 'f'.repeat(64)
    const commands = [command('deploy')]
    hostAtMock.mockResolvedValue({ commands, hash })

    await loadCommandRef(hostId, 'prepared-1', hash)
    hostRestarted(hostId)
    botPreparedHostRestarted(hostId)
    await loadCommandRef(hostId, 'prepared-2', hash)

    expect(hostAtMock).toHaveBeenCalledTimes(1)
  })

  it('refreshes an already loaded legacy Bot command list when slash is typed', async () => {
    const hostId = 'host-bot-refresh'
    const botId = 'bot-refresh'
    const agentId = 'claude-code'
    const commands = [command('first')]
    hostAtMock.mockResolvedValue({ commands })

    await refreshBotCommandsForSlash(hostId, botId, agentId, 'model-a')
    await refreshBotCommandsForSlash(hostId, botId, agentId, 'model-a')

    expect(hostAtMock).toHaveBeenCalledTimes(2)
  })

  it('stops showing the loading state on failure and can retry the same hash', async () => {
    const hostId = 'host-retry'
    const hash = 'c'.repeat(64)
    const commands = [command('review')]
    hostAtMock
      .mockRejectedValueOnce(new Error('temporary network failure'))
      .mockResolvedValueOnce({ commands, hash })

    await expect(loadCommandRef(hostId, 'prepared-2', hash)).resolves.toBeNull()
    expect(entry(hostId, hash)).toMatchObject({
      loaded: false,
      loading: false,
      error: 'temporary network failure',
    })

    await expect(loadCommandRef(hostId, 'prepared-2', hash, { retry: true })).resolves.toEqual({
      commands,
      hash,
    })
    expect(entry(hostId, hash)).toMatchObject({ commands, loaded: true, loading: false })
    expect(hostAtMock).toHaveBeenCalledTimes(2)
  })

  it('bounds the in-memory cache to 32 lists for each host', async () => {
    const hostId = 'host-bounded'
    hostAtMock.mockImplementation(
      (_hostId: string, _method: string, params: { sessionId: string }) => {
        const index = Number(params.sessionId.slice('prepared-'.length))
        const hash = index.toString(16).padStart(64, '0')
        return Promise.resolve({ commands: [command(hash)], hash })
      },
    )

    for (let index = 0; index < 40; index++) {
      const hash = index.toString(16).padStart(64, '0')
      await loadCommandRef(hostId, `prepared-${index}`, hash)
    }

    const prefix = `${hostId}\0`
    const keys = Object.keys(useCommandRefsStore.getState().byKey).filter((key) =>
      key.startsWith(prefix),
    )
    expect(keys).toHaveLength(32)
    expect(entry(hostId, '0'.repeat(64))?.loaded ?? false).toBe(false)
    expect(entry(hostId, '1b'.padStart(64, '0'))?.loaded).toBe(true)
  })
})

describe('prepared Bot commands', () => {
  const hostId = 'prepared-bot-host'
  const botId = 'bot-1'
  const agentId = 'claude-code'
  const hash = 'd'.repeat(64)
  const commands = [{ name: 'deploy', description: 'Deploy', kind: 'command' as const }]

  beforeEach(() => {
    hostAtMock.mockReset()
    useCommandRefsStore.setState({ byKey: {} })
    useBotCommandsStore.setState({ byKey: {} })
  })

  it('retries a failed hash read without requesting the legacy full list', async () => {
    hostAtMock
      .mockRejectedValueOnce(new Error('temporary network failure'))
      .mockResolvedValueOnce({ commands, hash })

    await loadBotPreparedCommands(hostId, botId, agentId, 'prepared-1', hash)
    expect(useBotCommandsStore.getState().byKey[`${hostId}\0${botId}\0${agentId}`]).toMatchObject({
      loaded: false,
      loading: false,
    })

    await expect(refreshBotCommandsForSlash(hostId, botId, agentId)).resolves.toBeUndefined()
    expect(useBotCommandsStore.getState().byKey[`${hostId}\0${botId}\0${agentId}`]).toMatchObject({
      commands,
      loaded: true,
      loading: false,
    })
    expect(hostAtMock.mock.calls.map(([id, method]) => [id, method])).toEqual([
      [hostId, 'sessions.preparedCommands'],
      [hostId, 'sessions.preparedCommands'],
    ])
  })

  it('drops stale commands when a new prepared hash fails to load', async () => {
    const key = `${hostId}\0${botId}\0${agentId}`
    useBotCommandsStore.setState({
      byKey: { [key]: { commands, loaded: true, loading: false } },
    })
    hostAtMock.mockRejectedValueOnce(new Error('temporary network failure'))

    await loadBotPreparedCommands(hostId, botId, agentId, 'prepared-2', 'e'.repeat(64))
    expect(useBotCommandsStore.getState().byKey[key]).toMatchObject({
      commands: [],
      loaded: false,
      loading: false,
    })
  })
})
