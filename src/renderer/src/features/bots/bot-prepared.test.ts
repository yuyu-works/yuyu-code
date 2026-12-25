import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { SlashCommand } from '@shared/thread'

const hostAtMock = vi.hoisted(() => vi.fn())

vi.mock('@renderer/lib/host', () => ({
  hostAt: (...args: unknown[]) => hostAtMock(...args),
  errorCode: () => null,
  errorMessage: (error: Error) => error.message,
}))

import { prepareBotChat, receiveBotPrepared, useBotPreparedStore } from './bot-prepared'
import { botCommandsKey, loadBotCommands, useBotCommandsStore } from '@renderer/stores/bot-commands'
import type { BotPrepareTarget } from './bot-prepared'

const hostId = 'bot-host'
const botId = 'bot-1'
const agentId = 'claude-code'
const commands: SlashCommand[] = [{ name: 'deploy', description: 'Deploy', kind: 'command' }]
const target: BotPrepareTarget = {
  hostId,
  botId,
  chatId: null,
  agentId,
  model: null,
  effort: null,
  mode: null,
  level: 'commands',
}

function emptyPreparedSummary(): SessionSummary {
  return {
    id: 'prepared-1',
    agentId,
    projectPath: '/project',
    scratch: false,
    title: null,
    status: 'ready',
    attention: 'none',
    permissionCount: 0,
    createdAt: 1,
    updatedAt: 1,
    parentId: null,
    origin: 'bot_main',
    routine: null,
    bot: { botId, role: 'main' },
    description: null,
    missing: false,
    branch: null,
    pr: null,
    cache: null,
    model: null,
    pinnedAt: null,
    archivedAt: null,
    acpSessionId: null,
    prepared: { config: [], commands: [], notices: [], openedAt: 1 },
  }
}

describe('Bot prepared command lists', () => {
  beforeEach(() => {
    hostAtMock.mockReset()
    useBotCommandsStore.setState({ byKey: {} })
    useBotPreparedStore.setState({ prepared: null })
  })

  it('lists commands when prepareChat returns an empty list', async () => {
    hostAtMock.mockImplementation((_hostId: string, method: string) => {
      if (method === 'bots.prepareChat')
        return Promise.resolve({ preparedId: 'prepared-1', commands: [] })
      if (method === 'bots.listCommands') return Promise.resolve({ commands })
      throw new Error(`Unexpected method ${method}`)
    })

    await prepareBotChat(target)
    await vi.waitFor(() => {
      expect(
        useBotCommandsStore.getState().byKey[botCommandsKey(hostId, botId, agentId)],
      ).toMatchObject({
        commands,
        loaded: true,
      })
    })
    expect(hostAtMock.mock.calls.map(([, method]) => method)).toContain('bots.listCommands')
  })

  it('keeps loaded commands when an empty prepared summary arrives', async () => {
    let resolveList!: (value: { commands: SlashCommand[] }) => void
    hostAtMock.mockImplementation((_hostId: string, method: string) => {
      if (method === 'bots.listCommands') {
        return new Promise<{ commands: SlashCommand[] }>((resolve) => {
          resolveList = resolve
        })
      }
      throw new Error(`Unexpected method ${method}`)
    })
    useBotCommandsStore.setState({
      byKey: {
        [botCommandsKey(hostId, botId, agentId)]: { commands, loaded: true, loading: false },
      },
    })

    receiveBotPrepared(emptyPreparedSummary(), hostId)
    expect(
      useBotCommandsStore.getState().byKey[botCommandsKey(hostId, botId, agentId)],
    ).toMatchObject({
      commands,
      loaded: true,
      loading: true,
    })
    expect(hostAtMock).toHaveBeenCalledWith(hostId, 'bots.listCommands', {
      botId,
      agentId,
      model: null,
    })

    resolveList({ commands })
    await loadBotCommands(hostId, botId, agentId)
  })

  it('keeps a list request in flight when an empty prepared summary arrives', async () => {
    let resolveList!: (value: { commands: SlashCommand[] }) => void
    hostAtMock.mockImplementation((_hostId: string, method: string) => {
      if (method === 'bots.prepareChat') return Promise.resolve({ preparedId: 'prepared-1' })
      if (method === 'bots.listCommands') {
        return new Promise<{ commands: SlashCommand[] }>((resolve) => {
          resolveList = resolve
        })
      }
      throw new Error(`Unexpected method ${method}`)
    })

    await prepareBotChat(target)
    expect(hostAtMock).toHaveBeenCalledWith(hostId, 'bots.listCommands', {
      botId,
      agentId,
      model: null,
    })
    receiveBotPrepared(emptyPreparedSummary(), hostId)
    resolveList({ commands })
    await loadBotCommands(hostId, botId, agentId)

    expect(
      useBotCommandsStore.getState().byKey[botCommandsKey(hostId, botId, agentId)],
    ).toMatchObject({
      commands,
      loaded: true,
      loading: false,
    })
    expect(
      hostAtMock.mock.calls.filter(([, method]) => method === 'bots.listCommands'),
    ).toHaveLength(1)
  })
})
